import { describe, expect, it } from 'vitest';

import { xirr } from './xirr';

describe('xirr', () => {
  it('returns 10% for 1000 invested and 1100 back a year later', () => {
    const flows = [
      { date: new Date('2025-01-01'), amount: -1000 },
      { date: new Date('2026-01-01'), amount: 1100 },
    ];
    expect(xirr(flows)).toBeCloseTo(0.1, 8);
  });

  it('returns 10% for two yearly investments of 1000 worth 2310 after two years', () => {
    // 1000 * 1.1^2 + 1000 * 1.1 = 1210 + 1100 = 2310
    const flows = [
      { date: new Date('2025-01-01'), amount: -1000 },
      { date: new Date('2026-01-01'), amount: -1000 },
      { date: new Date('2027-01-01'), amount: 2310 },
    ];
    expect(xirr(flows)).toBeCloseTo(0.1, 8);
  });

  it('returns -50% for 1000 invested and 500 back a year later', () => {
    const flows = [
      { date: new Date('2025-01-01'), amount: -1000 },
      { date: new Date('2026-01-01'), amount: 500 },
    ];
    expect(xirr(flows)).toBeCloseTo(-0.5, 8);
  });

  it('returns -10% for a 10% loss over 30 days, without annualizing it', () => {
    const flows = [
      { date: new Date('2025-01-01'), amount: -1000 },
      { date: new Date('2025-01-31'), amount: 900 },
    ];
    expect(xirr(flows)).toBeCloseTo(-0.1, 8);
  });

  it('returns 3.7% for 1000 invested and 1037 back a day later', () => {
    // Annualized, this is about 574,440, where the bisection's tolerance used to never be met
    const flows = [
      { date: new Date('2026-01-01'), amount: -1000 },
      { date: new Date('2026-01-02'), amount: 1037 },
    ];
    expect(xirr(flows)).toBeCloseTo(0.037, 8);
  });

  it('weighs the flows of a short period by how long they were invested', () => {
    // 1000 for the whole 30 days and 1000 for the last 15 grow to 2150: 1000 * (1 + r) +
    // 1000 * (1 + r) ^ 0.5 = 2150
    const flows = [
      { date: new Date('2025-01-01'), amount: -1000 },
      { date: new Date('2025-01-16'), amount: -1000 },
      { date: new Date('2025-01-31'), amount: 2150 },
    ];
    const rate = xirr(flows)!;
    expect(1000 * (1 + rate) + 1000 * Math.sqrt(1 + rate)).toBeCloseTo(2150, 6);
  });

  it('ends the search for a very large annual rate', () => {
    // Newton's method fails here, and the bisection used to never end near the root
    const flows = [
      { date: new Date('2025-01-01'), amount: -1 },
      { date: new Date('2025-01-02'), amount: -1 },
      { date: new Date('2026-01-01'), amount: 1_200_000 },
    ];
    expect(xirr(flows)).toBeCloseTo(610_948, 0);
  });

  it('returns null when all flows are on one day', () => {
    const flows = [
      { date: new Date('2026-01-01'), amount: -1000 },
      { date: new Date('2026-01-01'), amount: 1010 },
    ];
    expect(xirr(flows)).toBeNull();
  });

  it('returns null when no money was invested', () => {
    const flows = [
      { date: new Date('2025-01-01'), amount: 1000 },
      { date: new Date('2026-01-01'), amount: 1100 },
    ];
    expect(xirr(flows)).toBeNull();
  });
});
