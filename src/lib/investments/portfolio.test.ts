import { describe, expect, it } from 'vitest';

import { InvestmentEntry } from '@/lib/types/investments.types';

import { reducePortfolio } from './portfolio';

let sequence = 0;

function trade(
  type: 'buy' | 'sell' | 'split' | 'security_transfer',
  amount: number,
  quantity: number,
  price: number,
  date = '2026-01-01',
  securityId = 'vwce',
): InvestmentEntry {
  return {
    type,
    amount,
    subaccountId: 'eur',
    startedDate: new Date(date),
    sequence: ++sequence,
    trade: { securityId, quantity, price },
  };
}

function cash(
  type: 'deposit' | 'withdrawal' | 'dividend' | 'interest' | 'withholding_tax' | 'broker_fee',
  amount: number,
): InvestmentEntry {
  return {
    type,
    amount,
    subaccountId: 'eur',
    startedDate: new Date('2026-01-01'),
    sequence: ++sequence,
  };
}

const noTotals = { netContributions: 0, dividends: 0, interest: 0, taxes: 0, fees: 0 };

function position(quantity: number, costBasis: number, realizedGain: number, securityId = 'vwce') {
  return { subaccountId: 'eur', securityId, quantity, costBasis, realizedGain };
}

/** A row of the corporate action `ca1` */
function leg(
  type: 'split' | 'security_transfer',
  securityId: string,
  quantity: number,
  amount = 0,
): InvestmentEntry {
  return {
    type,
    amount,
    subaccountId: 'eur',
    startedDate: new Date('2026-02-01'),
    sequence: ++sequence,
    trade: { securityId, quantity, price: 0 },
    actionId: 'ca1',
  };
}

describe('reducePortfolio', () => {
  it('adds a buy at its cash cost', () => {
    // 10 shares for 500
    expect(reducePortfolio([trade('buy', -500, 10, 50)])).toEqual({
      positions: [position(10, 500, 0)],
      ...noTotals,
    });
  });

  it('sells part of a position at its average cost', () => {
    // 20 shares for 1200 cost 60 each. Selling 5 for 400 removes 5 * 60 = 300 of cost and gains
    // 400 - 300 = 100, leaving 15 shares for 900.
    const entries = [
      trade('buy', -500, 10, 50),
      trade('buy', -700, 10, 70),
      trade('sell', 400, -5, 80),
    ];
    expect(reducePortfolio(entries)).toEqual({
      positions: [position(15, 900, 100)],
      ...noTotals,
    });
  });

  it('starts a new cost pool after a full sell', () => {
    // Selling all 10 shares for 600 gains 600 - 500 = 100. The 5 shares bought again for 400 cost
    // 80 each, unmixed with the old 50.
    const entries = [
      trade('buy', -500, 10, 50),
      trade('sell', 600, -10, 60),
      trade('buy', -400, 5, 80),
    ];
    expect(reducePortfolio(entries)).toEqual({
      positions: [position(5, 400, 100)],
      ...noTotals,
    });
  });

  it('gains the whole sale and goes negative when selling shares it has no buy for', () => {
    // A sell synced before its buy holds no cost, so the 600 all counts as gain
    expect(reducePortfolio([trade('sell', 600, -10, 60)])).toEqual({
      positions: [position(-10, 0, 600)],
      ...noTotals,
    });
  });

  it('removes only the cost of the shares held when selling more', () => {
    // Selling 8 of 5 shares for 480 removes all 250 of cost and gains 230
    const entries = [trade('buy', -250, 5, 50), trade('sell', 480, -8, 60)];
    expect(reducePortfolio(entries)).toEqual({
      positions: [position(-3, 0, 230)],
      ...noTotals,
    });
  });

  it('moves out shares it has no cost for without a NaN', () => {
    expect(reducePortfolio([trade('security_transfer', 0, -4, 0)])).toEqual({
      positions: [position(-4, 0, 0)],
      ...noTotals,
    });
  });

  it('doubles the quantity on a 2-for-1 split and keeps the cost', () => {
    // 10 shares for 1000 become 20 shares for 1000, 50 each. Selling 4 for 240 removes 4 * 50 =
    // 200 of cost and gains 40.
    const entries = [
      trade('buy', -1000, 10, 100),
      trade('split', 0, 10, 0),
      trade('sell', 240, -4, 60),
    ];
    expect(reducePortfolio(entries)).toEqual({
      positions: [position(16, 800, 40)],
      ...noTotals,
    });
  });

  it('moves shares in at their transfer price and out at their average cost', () => {
    // 10 shares come in at 30, a cost of 300. 4 leave with 4 * 30 = 120 of cost, without a gain.
    const entries = [trade('security_transfer', 0, 10, 30), trade('security_transfer', 0, -4, 0)];
    expect(reducePortfolio(entries)).toEqual({
      positions: [position(6, 180, 0)],
      ...noTotals,
    });
  });

  it('moves the cost to the new ISIN on an ISIN change', () => {
    const entries = [
      trade('buy', -1000, 10, 100),
      leg('security_transfer', 'vwce', -10),
      leg('security_transfer', 'vwce-new', 10),
    ];
    expect(reducePortfolio(entries)).toEqual({
      positions: [position(0, 0, 0), position(10, 1000, 0, 'vwce-new')],
      ...noTotals,
    });
  });

  it('moves the cost to the new ISIN on a reverse split', () => {
    // 100 shares for 1000 become 10 new ones for 1000. Selling 5 for 600 removes 500 of cost.
    const entries = [
      trade('buy', -1000, 100, 10),
      leg('split', 'vwce', -100),
      leg('split', 'vwce-new', 10),
      trade('sell', 600, -5, 120, '2026-03-01', 'vwce-new'),
    ];
    expect(reducePortfolio(entries)).toEqual({
      positions: [position(0, 0, 0), position(5, 500, 100, 'vwce-new')],
      ...noTotals,
    });
  });

  it('keeps the cost on a forward split and on a reverse split of the same security', () => {
    // A 2-for-1 split in one row, then a 1-for-4 reverse split as the old shares out and the new in
    const forward = [trade('buy', -1000, 10, 100), leg('split', 'vwce', 10)];
    expect(reducePortfolio(forward)).toEqual({
      positions: [position(20, 1000, 0)],
      ...noTotals,
    });
    const reverse = [
      ...forward,
      { ...leg('split', 'vwce', -20), actionId: 'ca2' },
      { ...leg('split', 'vwce', 5), actionId: 'ca2' },
    ];
    expect(reducePortfolio(reverse)).toEqual({
      positions: [position(5, 1000, 0)],
      ...noTotals,
    });
    // A reverse split in one row isn't a sale
    const oneRow = [trade('buy', -1000, 10, 100), leg('split', 'vwce', -5)];
    expect(reducePortfolio(oneRow)).toEqual({
      positions: [position(5, 1000, 0)],
      ...noTotals,
    });
  });

  it('splits the cost evenly between the securities coming in', () => {
    const entries = [
      trade('buy', -1000, 10, 100),
      leg('security_transfer', 'vwce', -10),
      leg('security_transfer', 'iwda', 5),
      leg('security_transfer', 'eimi', 20),
    ];
    expect(reducePortfolio(entries)).toEqual({
      positions: [position(0, 0, 0), position(5, 500, 0, 'iwda'), position(20, 500, 0, 'eimi')],
      ...noTotals,
    });
  });

  it('sells the shares for the cash of a cash merger', () => {
    // 10 shares that cost 1000 leave for 1200 of cash
    const entries = [trade('buy', -1000, 10, 100), leg('security_transfer', 'vwce', -10, 1200)];
    expect(reducePortfolio(entries)).toEqual({
      positions: [position(0, 0, 200)],
      ...noTotals,
    });
  });

  it('loses the cost of delisted shares', () => {
    const entries = [trade('buy', -1000, 10, 100), leg('security_transfer', 'vwce', -10)];
    expect(reducePortfolio(entries)).toEqual({
      positions: [position(0, 0, -1000)],
      ...noTotals,
    });
  });

  it('counts a dividend and its withholding tax apart', () => {
    expect(reducePortfolio([cash('dividend', 100), cash('withholding_tax', -15)])).toEqual({
      positions: [],
      ...noTotals,
      dividends: 100,
      taxes: -15,
    });
  });

  it('counts broker fees and interest', () => {
    expect(
      reducePortfolio([cash('broker_fee', -2.5), cash('broker_fee', -1), cash('interest', 3)]),
    ).toEqual({ positions: [], ...noTotals, fees: -3.5, interest: 3 });
  });

  it('nets withdrawals against deposits', () => {
    // 1000 in, 300 out
    expect(reducePortfolio([cash('deposit', 1000), cash('withdrawal', -300)])).toEqual({
      positions: [],
      ...noTotals,
      netContributions: 700,
    });
  });

  it('applies entries by date, then by sequence', () => {
    // The rebuy of January 10 has the lowest sequence but runs last. The January 5 buy runs before
    // the January 5 sell by sequence, so the sell empties the pool and gains 600 - 500 = 100.
    const rebuy = trade('buy', -400, 5, 80, '2026-01-10');
    const buy = trade('buy', -500, 10, 50, '2026-01-05');
    const sell = trade('sell', 600, -10, 60, '2026-01-05');
    expect(reducePortfolio([sell, rebuy, buy])).toEqual({
      positions: [position(5, 400, 100)],
      ...noTotals,
    });
  });
});
