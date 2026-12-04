import {
  SubscribeMessageKind,
  registrationSubscribeTmplIds,
} from "@activity/shared";
import { describe, expect, it } from "vitest";

describe("registrationSubscribeTmplIds", () => {
  it("keeps cancel last after trim", () => {
    expect(
      registrationSubscribeTmplIds({
        registrationConfirmed: " confirmed ",
        activityStarting: "starting",
        activityCancelled: " cancelled ",
      }),
    ).toEqual(["confirmed", "starting", "cancelled"]);
  });

  it("omits a blank cancel template and keeps the original two", () => {
    expect(
      registrationSubscribeTmplIds({
        registrationConfirmed: "confirmed",
        activityStarting: "starting",
        activityCancelled: "  ",
      }),
    ).toEqual(["confirmed", "starting"]);
  });

  it("returns empty when every template id is missing", () => {
    expect(
      registrationSubscribeTmplIds({
        registrationConfirmed: undefined,
        activityStarting: "",
        activityCancelled: null,
      }),
    ).toEqual([]);
  });
});

describe("SubscribeMessageKind.ActivityCancelled", () => {
  it("is the wire value activity_cancelled", () => {
    expect(SubscribeMessageKind.ActivityCancelled).toBe("activity_cancelled");
  });
});
