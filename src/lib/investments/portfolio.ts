import { InvestmentEntry, Portfolio, Position } from '@/lib/types/investments.types';
import { groupBy } from '@/lib/utils/group-by';

const TOTAL_BY_TYPE = {
  deposit: 'netContributions',
  withdrawal: 'netContributions',
  dividend: 'dividends',
  interest: 'interest',
  withholding_tax: 'taxes',
  broker_fee: 'fees',
} satisfies Record<string, Exclude<keyof Portfolio, 'positions'>>;

/**
 * Removes shares at their average cost and returns the cost removed. Shares beyond those held, like
 * a sell synced before its buy, remove no cost and leave a negative quantity.
 */
function removeShares(position: Position, quantity: number) {
  const held = Math.max(position.quantity, 0);
  // held / held is exactly 1, so a full sell leaves no cost behind
  const cost = held && position.costBasis * (Math.min(quantity, held) / held);
  position.quantity -= quantity;
  position.costBasis -= cost;
  return cost;
}

/**
 * Folds broker transactions into positions and totals. Totals add up amounts as they are, so pass
 * the entries of one currency.
 */
export function reducePortfolio(entries: InvestmentEntry[]): Portfolio {
  const positions = new Map<string, Position>();
  const portfolio: Portfolio = {
    positions: [],
    netContributions: 0,
    dividends: 0,
    interest: 0,
    taxes: 0,
    fees: 0,
  };

  const getPosition = (subaccountId: string, securityId: string) => {
    const key = `${subaccountId}:${securityId}`;
    let position = positions.get(key);
    if (!position) {
      position = {
        subaccountId,
        securityId,
        quantity: 0,
        costBasis: 0,
        realizedGain: 0,
      };
      positions.set(key, position);
    }
    return position;
  };

  const sorted = entries.toSorted(
    (a, b) => a.startedDate.getTime() - b.startedDate.getTime() || a.sequence - b.sequence,
  );
  const actions = groupBy(
    sorted.flatMap((entry) => ('trade' in entry && entry.actionId ? entry : [])),
    (entry) => entry.actionId!,
  );

  for (const entry of sorted) {
    if (!('trade' in entry)) {
      portfolio[TOTAL_BY_TYPE[entry.type]] += entry.amount;
      continue;
    }

    const legs = entry.actionId ? actions[entry.actionId] : [];
    // A split in one row, even a reverse one, only changes the quantity
    if (legs.length > 1 || (legs.length && entry.type !== 'split')) {
      if (entry !== legs[0]) {
        continue;
      }
      // The shares coming in, like those of a new ISIN, take the cost of the shares going out
      const incoming = legs.filter((leg) => leg.trade.quantity > 0);
      let cost = 0;
      for (const leg of legs.filter((leg) => leg.trade.quantity < 0)) {
        const position = getPosition(leg.subaccountId, leg.trade.securityId);
        const removed = removeShares(position, -leg.trade.quantity);
        cost += removed;
        // Without shares coming in, like in a cash merger or a delisting, the shares are sold
        if (!incoming.length) {
          position.realizedGain += leg.amount - removed;
        }
      }
      for (const leg of incoming) {
        const position = getPosition(leg.subaccountId, leg.trade.securityId);
        position.quantity += leg.trade.quantity;
        position.costBasis += cost / incoming.length;
      }
      continue;
    }

    const { securityId, quantity, price } = entry.trade;
    const position = getPosition(entry.subaccountId, securityId);

    switch (entry.type) {
      case 'buy':
        position.quantity += quantity;
        position.costBasis -= entry.amount;
        break;
      case 'sell':
        position.realizedGain += entry.amount - removeShares(position, -quantity);
        break;
      case 'split':
        position.quantity += quantity;
        break;
      case 'security_transfer':
        if (quantity > 0) {
          position.quantity += quantity;
          position.costBasis += quantity * price;
        } else {
          removeShares(position, -quantity);
        }
        break;
    }
  }

  portfolio.positions = [...positions.values()];
  return portfolio;
}
