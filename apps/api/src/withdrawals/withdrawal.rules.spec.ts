import { WithdrawalErrorCode } from "@activity/shared";
import { WithdrawalStatus } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  isNotFoundAfterCreate,
  isTerminalWithdrawalStatus,
  mapWechatTransferState,
  newOutBillNo,
  validateWithdrawAmount,
} from "./withdrawal.rules";

describe("validateWithdrawAmount", () => {
  it("rejects zero and negative amounts", () => {
    expect(validateWithdrawAmount(0)).toBe(WithdrawalErrorCode.AmountTooSmall);
    expect(validateWithdrawAmount(-1)).toBe(
      WithdrawalErrorCode.AmountTooSmall,
    );
  });

  it("accepts 1 cent (no business minimum)", () => {
    expect(validateWithdrawAmount(1)).toBeNull();
  });

  it("accepts 1 yuan", () => {
    expect(validateWithdrawAmount(100)).toBeNull();
  });

  it("accepts 1999.99 yuan", () => {
    expect(validateWithdrawAmount(199999)).toBeNull();
  });

  it.each([Number.NaN, 1000.5, Infinity, -Infinity, 2 ** 53])(
    "rejects non-safe-integer amount %s",
    (value) => {
      expect(validateWithdrawAmount(value)).toBe(
        WithdrawalErrorCode.AmountTooSmall,
      );
    },
  );

  it("rejects 2000 yuan (real-name collection not in scope)", () => {
    expect(validateWithdrawAmount(200000)).toBe(
      WithdrawalErrorCode.AmountTooLarge,
    );
  });
});

describe("mapWechatTransferState", () => {
  it.each([
    ["ACCEPTED", "transferring"],
    ["WAIT_USER_CONFIRM", "transferring"],
    ["PROCESSING", "transferring"],
    ["TRANSFERING", "transferring"],
    ["CANCELING", "transferring"],
    ["SUCCESS", "succeeded"],
    ["FAIL", "failed"],
    ["CANCELLED", "failed"],
  ])("maps %s to %s", (state, expected) => {
    expect(mapWechatTransferState(state)).toBe(expected);
  });

  it("treats unknown states as still in flight", () => {
    expect(mapWechatTransferState("SOMETHING_NEW")).toBe("transferring");
  });
});

describe("isTerminalWithdrawalStatus", () => {
  it("treats succeeded and failed as terminal", () => {
    expect(isTerminalWithdrawalStatus(WithdrawalStatus.succeeded)).toBe(true);
    expect(isTerminalWithdrawalStatus(WithdrawalStatus.failed)).toBe(true);
  });

  it("treats creating and transferring as non-terminal", () => {
    expect(isTerminalWithdrawalStatus(WithdrawalStatus.creating)).toBe(false);
    expect(isTerminalWithdrawalStatus(WithdrawalStatus.transferring)).toBe(
      false,
    );
  });
});

describe("isNotFoundAfterCreate", () => {
  const createdAt = new Date("2030-07-01T00:00:00.000Z");

  it("waits within one hour", () => {
    expect(
      isNotFoundAfterCreate(createdAt, new Date("2030-07-01T00:59:00.000Z")),
    ).toBe(false);
  });

  it("gives up after one hour", () => {
    expect(
      isNotFoundAfterCreate(createdAt, new Date("2030-07-01T01:00:00.000Z")),
    ).toBe(true);
  });
});

describe("newOutBillNo", () => {
  it("produces alphanumeric identifiers within 32 chars", () => {
    const no = newOutBillNo();
    expect(no).toMatch(/^[A-Za-z0-9]{1,32}$/);
    expect(no).not.toBe(newOutBillNo());
  });
});
