import { describe, it, expect } from 'vitest';
import { computeReconnectDelayMs } from '../../src/roon/pairing.js';

describe('computeReconnectDelayMs', () => {
  it('doubles each attempt starting from the base delay', () => {
    expect(computeReconnectDelayMs(0)).toBe(2_000);
    expect(computeReconnectDelayMs(1)).toBe(4_000);
    expect(computeReconnectDelayMs(2)).toBe(8_000);
    expect(computeReconnectDelayMs(3)).toBe(16_000);
  });

  it('caps at the maximum delay instead of growing unbounded', () => {
    expect(computeReconnectDelayMs(4)).toBe(30_000); // would be 32_000 uncapped
    expect(computeReconnectDelayMs(10)).toBe(30_000);
    expect(computeReconnectDelayMs(100)).toBe(30_000);
  });
});
