import { describe, expect, it } from 'vitest';
import { formatPercent, formatSignedUsdcBalance, formatVTokenAmount, isUsdcLoss } from '@/lib/format';

// The all-time PnL chip on the portfolio page. What matters is that a loss
// reads as a loss at a glance: the sign sits outside the `$`, and a gain is
// marked explicitly rather than left bare.
describe('formatSignedUsdcBalance', () => {
  it('marks a gain with an explicit plus', () => {
    expect(formatSignedUsdcBalance(7.36)).toBe('+$7.36');
  });

  it("puts a loss's sign outside the dollar mark", () => {
    expect(formatSignedUsdcBalance(-7.36)).toBe('-$7.36');
  });

  it('treats no change as a gain, not a loss', () => {
    expect(formatSignedUsdcBalance(0)).toBe('+$0.00');
  });

  it('drops the minus from a sub-cent loss that displays as zero', () => {
    expect(formatSignedUsdcBalance(-0.004)).toBe('+$0.00');
    expect(formatSignedUsdcBalance(-0.0000001)).toBe('+$0.00');
    expect(formatSignedUsdcBalance(-0.01)).toBe('-$0.01');
  });

  it('groups thousands and floors to cents, like a balance', () => {
    expect(formatSignedUsdcBalance(12345.997)).toBe('+$12,345.99');
    expect(formatSignedUsdcBalance(-12345.997)).toBe('-$12,345.99');
  });
});

// Tones styled next to a formatted change must agree with its sign.
describe('isUsdcLoss', () => {
  it('is a loss only when it shows as one to the cent', () => {
    expect(isUsdcLoss(-7.36)).toBe(true);
    expect(isUsdcLoss(-0.01)).toBe(true);
    expect(isUsdcLoss(-0.004)).toBe(false);
    expect(isUsdcLoss(0)).toBe(false);
    expect(isUsdcLoss(7.36)).toBe(false);
  });
});

describe('formatPercent', () => {
  it('never prints -0.00% for a move that rounds to zero', () => {
    expect(formatPercent(-0.001, { sign: true })).toBe('0.00%');
    expect(formatPercent(-0.001)).toBe('0.00%');
    expect(formatPercent(0.001, { sign: true })).toBe('0.00%');
  });

  it('keeps the sign of a move that survives rounding', () => {
    expect(formatPercent(-2.3, { sign: true })).toBe('-2.30%');
    expect(formatPercent(14.5, { sign: true })).toBe('+14.50%');
    expect(formatPercent(8.234, { decimals: 1 })).toBe('8.2%');
  });
});

// Every EPIC amount — balance, estimate, receipt — shares one precision so
// the deposit form never mixes 2- and 4-decimal figures.
describe('formatVTokenAmount', () => {
  it('always shows three decimals', () => {
    expect(formatVTokenAmount(1000)).toBe('1,000.000');
    expect(formatVTokenAmount(0)).toBe('0.000');
  });

  it('rounds down so a holding or estimate is never overstated', () => {
    expect(formatVTokenAmount(926.8767377)).toBe('926.876');
    expect(formatVTokenAmount(1.0009999)).toBe('1.000');
  });

  it('is not thrown a thousandth low by float noise', () => {
    // 1.001 * 1000 is 1000.9999999999999 in binary floating point.
    expect(formatVTokenAmount(1.001)).toBe('1.001');
  });
});
