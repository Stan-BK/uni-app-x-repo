import {
  WITHDRAW_FEE_MIN_CENTS,
  WITHDRAW_MAX_CENTS,
  WITHDRAW_MIN_CENTS,
  withdrawFeeCents,
  withdrawPayoutCents,
} from "@activity/shared";
import { describe, expect, it } from "vitest";

describe("withdraw fee constants", () => {
  it("uses 1 yuan as minimum withdrawal and 0.1 yuan as minimum fee", () => {
    expect(WITHDRAW_MIN_CENTS).toBe(100);
    expect(WITHDRAW_FEE_MIN_CENTS).toBe(10);
    expect(WITHDRAW_MAX_CENTS).toBe(20000);
  });
});

describe("withdrawFeeCents", () => {
  it.each([
    [100, 10], // 1.00 元，按比例 0.6 分，取最低 0.1 元
    [1000, 10], // 10.00 元，按比例 6 分，取最低
    [1583, 10], // 按比例 9.498 → 9，取最低
    [1667, 10], // 按比例 10.002 → 10
    [1668, 10], // 按比例 10.008 → 10
    [10000, 60], // 100.00 元 → 0.60 元
    [100250, 602], // 半数向上：601.5 → 602
    [20000, 120], // 200.00 元 → 1.20 元
  ])("amount %i cents → fee %i cents", (amount, fee) => {
    expect(withdrawFeeCents(amount)).toBe(fee);
  });
});

describe("withdrawPayoutCents", () => {
  it("is amount minus fee", () => {
    expect(withdrawPayoutCents(10000)).toBe(9940);
    expect(withdrawPayoutCents(100)).toBe(90);
    expect(withdrawPayoutCents(20000)).toBe(19880);
  });

  it("always leaves at least the WeChat transfer floor (10 cents) for valid amounts", () => {
    for (const amount of [100, 101, 1583, 1584, 10000, 20000]) {
      expect(withdrawPayoutCents(amount)).toBeGreaterThanOrEqual(10);
    }
  });
});
