import 'server-only';

import { format, max } from 'date-fns';
import { createSign } from 'node:crypto';

import { env } from '@/lib/env';
import { Institution } from '@/lib/types/integrations.types';

// https://enablebanking.com/docs/api/reference/
const API_URL = 'https://api.enablebanking.com';

interface Amount {
  amount: string;
  currency: string;
}

interface Account {
  uid: string;
  identification_hash: string;
  account_id?: { iban?: string };
  name?: string;
  details?: string;
  product?: string;
  currency: string;
}

interface Transaction {
  entry_reference?: string;
  transaction_id?: string;
  transaction_amount: Amount;
  credit_debit_indicator: 'CRDT' | 'DBIT';
  status: string;
  booking_date?: string;
  value_date?: string;
  transaction_date?: string;
  creditor?: { name?: string };
  debtor?: { name?: string };
  remittance_information?: string[];
  bank_transaction_code?: { code?: string };
}

// Revolut's codes. Other banks send their own codes, which fall back to 'other'.
const TRANSACTION_TYPES: Record<string, string> = {
  CARD_PAYMENT: 'card_payment',
  REV_PAYMENT: 'card_payment',
  CARD_REFUND: 'refund',
  REV_PAYMENT_REFUND: 'refund',
  TRANSFER: 'transfer',
  EXCHANGE: 'exchange',
  TOPUP: 'topup',
  ATM: 'atm',
  FEE: 'fee',
  CHARGE: 'fee',
  REWARD: 'reward',
  CASHBACK: 'reward',
};

export class EnableBankingError extends Error {
  constructor(
    message: string,
    public code?: string,
  ) {
    super(message);
    this.name = 'EnableBankingError';
  }
}

function createJwt() {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = `${encode({ typ: 'JWT', alg: 'RS256', kid: env.ENABLE_BANKING_APP_ID })}.${encode(
    {
      iss: 'enablebanking.com',
      aud: 'api.enablebanking.com',
      iat: now,
      exp: now + 3600,
    },
  )}`;
  const signature = createSign('RSA-SHA256')
    .update(payload)
    .sign(env.ENABLE_BANKING_PRIVATE_KEY, 'base64url');

  return `${payload}.${signature}`;
}

async function request<T>(method: string, path: string, body?: object): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers: { Authorization: `Bearer ${createJwt()}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  // Error responses from proxies and empty DELETE responses aren't JSON
  const data = (await response.json().catch(() => ({}))) as T & {
    message?: string;
    error?: string;
  };

  if (!response.ok) {
    throw new EnableBankingError(
      `Enable Banking ${method} ${path.split('?')[0]} failed: ${data.message ?? response.statusText}`,
      data.error,
    );
  }

  return data;
}

export async function getInstitutions(): Promise<Institution[]> {
  const { aspsps } = await request<{
    aspsps: { name: string; country: string; logo: string; maximum_consent_validity: number }[];
  }>('GET', '/aspsps?psu_type=personal&service=AIS');

  return aspsps.map((aspsp) => ({
    name: aspsp.name,
    country: aspsp.country,
    logoUrl: aspsp.logo,
    maxConsentSeconds: aspsp.maximum_consent_validity,
  }));
}

/**
 * Starts the authorization at the bank.
 *
 * @returns The URL of the bank's page, which redirects to `redirectUrl` with a `code` and the `state`.
 */
export async function startAuthorization(params: {
  institution: { name: string; country: string };
  validUntil: Date;
  state: string;
  redirectUrl: string;
}) {
  const { url } = await request<{ url: string }>('POST', '/auth', {
    access: { valid_until: params.validUntil.toISOString() },
    aspsp: params.institution,
    state: params.state,
    redirect_url: params.redirectUrl,
    psu_type: 'personal',
  });

  return url;
}

export async function createSession(code: string) {
  const session = await request<{
    session_id: string;
    accounts: Account[];
    aspsp: { name: string; country: string };
    access: { valid_until: string };
  }>('POST', '/sessions', { code });

  return {
    id: session.session_id,
    expiresAt: new Date(session.access.valid_until),
    institution: { name: session.aspsp.name, country: session.aspsp.country },
    accounts: session.accounts.map((account) => ({
      externalId: account.uid,
      identificationHash: account.identification_hash,
      name: account.details || account.product || account.name || '',
      iban: account.account_id?.iban ?? null,
      currency: account.currency.toLowerCase(),
    })),
  };
}

export async function deleteSession(sessionId: string) {
  await request('DELETE', `/sessions/${sessionId}`);
}

// Expected (XPCD) and available (ITAV/CLAV) balances already include pending transactions
const INCLUDES_PENDING_BALANCE_TYPES = new Set(['XPCD', 'ITAV', 'CLAV']);

/**
 * Returns the balance of the account and whether it already reflects pending transactions.
 * Prefers booked balances (`ITBD`/`CLBD`), falling back to expected/available (`XPCD`/`ITAV`/`CLAV`).
 */
export async function getBalance(accountId: string) {
  const { balances } = await request<{
    balances: { balance_amount: Amount; balance_type: string }[];
  }>('GET', `/accounts/${accountId}/balances`);
  const balance = ['ITBD', 'CLBD', 'XPCD', 'ITAV', 'CLAV']
    .map((type) => balances.find((item) => item.balance_type === type))
    .find(Boolean);

  if (!balance) {
    throw new EnableBankingError(`No balance returned for account ${accountId}`);
  }

  return {
    amount: Number(balance.balance_amount.amount),
    includesPending: INCLUDES_PENDING_BALANCE_TYPES.has(balance.balance_type),
  };
}

/**
 * Returns the booked and pending transactions of the account since `dateFrom`, following all result
 * pages.
 */
export async function getTransactions(accountId: string, dateFrom: Date) {
  const transactions: Transaction[] = [];
  let continuationKey: string | undefined;
  let pages = 0;

  do {
    if (++pages > 100) {
      throw new EnableBankingError(
        `Enable Banking pagination exceeded 100 pages for account ${accountId}.`,
      );
    }
    const params = new URLSearchParams({
      date_from: format(dateFrom, 'yyyy-MM-dd'),
      ...(continuationKey && { continuation_key: continuationKey }),
    });
    const page = await request<{ transactions: Transaction[]; continuation_key?: string }>(
      'GET',
      `/accounts/${accountId}/transactions?${params}`,
    );

    // Other statuses, like cancelled or rejected, don't change the balance
    transactions.push(
      ...page.transactions.filter((transaction) => ['BOOK', 'PDNG'].includes(transaction.status)),
    );
    continuationKey = page.continuation_key;
  } while (continuationKey);

  const occurrences = new Map<string, number>();

  return transactions.map((transaction) => {
    const isDebit = transaction.credit_debit_indicator === 'DBIT';
    // The docs don't say whether amounts are signed, so the sign comes from the indicator
    const amount = Math.abs(Number(transaction.transaction_amount.amount));
    const date =
      transaction.booking_date ?? transaction.value_date ?? transaction.transaction_date!;
    const counterpartyName =
      (isDebit ? transaction.creditor?.name : transaction.debtor?.name) ?? '';
    // Revolut repeats the counterparty in the remittance information, like "To Zsófia P" for
    // "Zsófia Papp", so only the payment's own text is kept
    const normalize = (text: string) =>
      text
        .normalize('NFD')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
    const description = (transaction.remittance_information ?? [])
      .filter((line) => {
        const text = normalize(line.replace(/^(to|from|payment from) /i, ''));
        return !text || !normalize(counterpartyName).startsWith(text);
      })
      .join(' ')
      .trim();

    // Without a bank reference, the transaction's content identifies it. Identical transactions
    // share a date, so their order in the response is the same on every sync.
    const content = [date, isDebit ? -amount : amount, counterpartyName, description].join('|');
    const occurrence = occurrences.get(content) ?? 0;
    occurrences.set(content, occurrence + 1);

    return {
      externalRef:
        transaction.entry_reference ??
        transaction.transaction_id ??
        `derived:${content}|${occurrence}`,
      amount: isDebit ? -amount : amount,
      date: new Date(date),
      // Revolut books a card payment on the day of the purchase and settles it days later. Other
      // banks can send a value date before the booking date.
      completedDate: max([new Date(date), new Date(transaction.value_date ?? date)]),
      type: TRANSACTION_TYPES[transaction.bank_transaction_code?.code ?? ''] ?? 'other',
      isPending: transaction.status === 'PDNG',
      description,
      counterpartyName,
      // Most fields are null, so they're dropped to halve the size
      bankData: JSON.parse(JSON.stringify(transaction, (_, value) => value ?? undefined)),
    };
  });
}
