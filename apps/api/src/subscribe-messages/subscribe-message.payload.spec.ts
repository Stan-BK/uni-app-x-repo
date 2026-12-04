import { SubscribeMessageKind } from "@activity/shared";
import { describe, expect, it } from "vitest";
import { buildSubscribeData, subscribePage } from "./subscribe-message.payload";

const now = new Date("2030-06-01T12:00:00.000Z");

describe("buildSubscribeData", () => {
  it("maps registration_confirmed to thing2 / date4 / thing5 without status", () => {
    const data = buildSubscribeData({
      kind: SubscribeMessageKind.RegistrationConfirmed,
      title: "一二三四五六七八九十abcdefghijk",
      startAt: new Date("2030-06-01T04:05:00.000Z"),
      place: "",
      now,
    });
    expect(Object.keys(data).sort()).toEqual(["date4", "thing2", "thing5"]);
    expect(data.thing2.value).toHaveLength(20);
    expect(data.date4.value).toContain("年");
    expect(data.thing5.value).toBe("地点待定");
  });

  it("maps activity_starting to thing4 / thing6 / character_string17 without status", () => {
    const data = buildSubscribeData({
      kind: SubscribeMessageKind.ActivityStarting,
      title: "夜跑",
      startAt: new Date("2030-06-01T12:45:00.000Z"),
      place: "滨江",
      now,
    });
    expect(Object.keys(data).sort()).toEqual(["character_string17", "thing4", "thing6"]);
    expect(data.thing4.value).toBe("夜跑");
    expect(data.thing6.value).toBe("滨江");
    expect(data.character_string17.value).toBe("45min");
  });

  it("uses 时间待定 for a missing start time in registration_confirmed", () => {
    const data = buildSubscribeData({
      kind: SubscribeMessageKind.RegistrationConfirmed,
      title: "夜跑",
      startAt: null,
      place: "滨江",
      now,
    });
    expect(data.date4.value).toBe("时间待定");
  });

  it("maps activity_cancelled to thing1 / date2 / thing3", () => {
    const data = buildSubscribeData({
      kind: SubscribeMessageKind.ActivityCancelled,
      title: "一二三四五六七八九十abcdefghijk",
      startAt: new Date("2030-06-01T04:05:00.000Z"),
      place: "",
      now,
    });
    expect(Object.keys(data).sort()).toEqual(["date2", "thing1", "thing3"]);
    expect(data.thing1.value).toHaveLength(20);
    expect(data.date2.value).toContain("年");
    expect(data.thing3.value).toBe("地点待定");
  });

  it("uses 时间待定 when activity_cancelled has no startAt", () => {
    const data = buildSubscribeData({
      kind: SubscribeMessageKind.ActivityCancelled,
      title: "   ",
      startAt: null,
      place: "  滨江公园滨江公园滨江公园滨江公园滨江公园123  ",
      now,
    });
    expect(data.thing1.value).toBe("活动");
    expect(data.date2.value).toBe("时间待定");
    expect(data.thing3.value).toHaveLength(20);
  });
});

describe("subscribePage", () => {
  it("opens 我的报名 for activity_cancelled and the detail page otherwise", () => {
    expect(subscribePage(SubscribeMessageKind.ActivityCancelled, "act/1")).toBe(
      "pages/mine/registrations",
    );
    expect(subscribePage(SubscribeMessageKind.RegistrationConfirmed, "act/1")).toBe(
      "pages/activity/detail?id=act%2F1",
    );
  });
});
