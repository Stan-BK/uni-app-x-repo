import { WithdrawalErrorCode } from "@activity/shared";
import { WithdrawalStatus } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  isCancellableWithdrawal,
  isDefinitiveWechatRejection,
  isNotFoundAfterCreate,
  isTerminalWithdrawalStatus,
  mapWechatTransferState,
  newOutBillNo,
  validateWithdrawAmount,
} from "./withdrawal.rules";

describe("isCancellableWithdrawal (ADR-0024)", () => {
  it("allows cancel only while transferring and waiting for user confirmation", () => {
    expect(
      isCancellableWithdrawal({
        status: WithdrawalStatus.transferring,
        wechatState: "WAIT_USER_CONFIRM",
      }),
    ).toBe(true);
  });

  it.each([
    ["creating", null],
    ["transferring", "ACCEPTED"],
    ["transferring", "PROCESSING"],
    ["transferring", "TRANSFERING"],
    ["transferring", "CANCELING"],
    ["transferring", null],
    ["succeeded", "SUCCESS"],
    ["failed", "CANCELLED"],
  ])("rejects status %s with wechat state %s", (status, wechatState) => {
    expect(
      isCancellableWithdrawal({
        status: status as WithdrawalStatus,
        wechatState,
      }),
    ).toBe(false);
  });
});

describe("isDefinitiveWechatRejection", () => {
  it.each([400, 401, 403, 404, 429])("treats HTTP %s as rejection", (status) => {
    expect(
      isDefinitiveWechatRejection(
        Object.assign(new Error("x"), { wechatHttpStatus: status }),
      ),
    ).toBe(true);
  });

  it.each([408, 500, 502, 503])(
    "treats HTTP %s as ambiguous (not a rejection)",
    (status) => {
      expect(
        isDefinitiveWechatRejection(
          Object.assign(new Error("x"), { wechatHttpStatus: status }),
        ),
      ).toBe(false);
    },
  );

  it("treats network errors and errors without status as ambiguous", () => {
    expect(isDefinitiveWechatRejection(new Error("fetch failed"))).toBe(false);
    expect(isDefinitiveWechatRejection(new Error("WECHAT_HTTP_500"))).toBe(false);
    expect(isDefinitiveWechatRejection(undefined)).toBe(false);
    expect(isDefinitiveWechatRejection(null)).toBe(false);
  });
});

describe("validateWithdrawAmount", () => {
  it("rejects zero and negative amounts", () => {
    expect(validateWithdrawAmount(0)).toBe(WithdrawalErrorCode.AmountTooSmall);
    expect(validateWithdrawAmount(-1)).toBe(
      WithdrawalErrorCode.AmountTooSmall,
    );
  });

  it("rejects 1 cent", () => {
    expect(validateWithdrawAmount(1)).toBe(WithdrawalErrorCode.AmountTooSmall);
  });

  it("rejects 9 cents", () => {
    expect(validateWithdrawAmount(9)).toBe(WithdrawalErrorCode.AmountTooSmall);
  });

  it("rejects 0.1 yuan (below the 1 yuan minimum, ADR-0023)", () => {
    expect(validateWithdrawAmount(10)).toBe(WithdrawalErrorCode.AmountTooSmall);
  });

  it("rejects 99 cents", () => {
    expect(validateWithdrawAmount(99)).toBe(WithdrawalErrorCode.AmountTooSmall);
  });

  it("accepts 1 yuan (minimum)", () => {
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
