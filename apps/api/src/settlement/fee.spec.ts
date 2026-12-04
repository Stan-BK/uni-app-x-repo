import { describe, expect, it } from "vitest";
import { settlementAmounts } from "./fee";

describe("settlementAmounts (ADR-0023: no platform fee)", () => {
  it("net equals collected amount", () => {
    expect(settlementAmounts(1001, 0)).toEqual({
      collectedCents: 1001,
      feeCents: 0,
      netCents: 1001,
    });
  });

  it("subtracts successful refunds only", () => {
    expect(settlementAmounts(2000, 500)).toEqual({
      collectedCents: 1500,
      feeCents: 0,
      netCents: 1500,
    });
  });

  it("returns zero net when everything was refunded", () => {
    expect(settlementAmounts(500, 500)).toEqual({
      collectedCents: 0,
      feeCents: 0,
      netCents: 0,
    });
  });
});
