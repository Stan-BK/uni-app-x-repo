import { ActivityDisplayStatus } from "@activity/shared";
import { ActivityLifecycle, FeeType } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  computeDisplayStatus,
  toPublicDto,
} from "./public-activity.mapper";

const start = new Date("2026-01-01T00:00:00.000Z");
const end = new Date("2026-12-31T00:00:00.000Z");
const now = new Date("2026-06-01T00:00:00.000Z");

describe("computeDisplayStatus registration deadline", () => {
  it("stays open when deadline is null and now is between start and end", () => {
    expect(
      computeDisplayStatus(start, end, 0, 10, now, null),
    ).toBe(ActivityDisplayStatus.Open);
  });

  it("stays closed when a stored deadline is already past", () => {
    expect(
      computeDisplayStatus(
        start,
        end,
        0,
        10,
        now,
        new Date("2026-02-01T00:00:00.000Z"),
      ),
    ).toBe(ActivityDisplayStatus.Closed);
  });
});

describe("toPublicDto registration deadline", () => {
  const row = {
    id: "a1",
    title: "徒步",
    coverUrl: "https://x/c.jpg",
    category: "观赛",
    description: null,
    rules: "须知",
    startAt: start,
    endAt: end,
    registrationDeadlineAt: null,
    allowUserCancel: true,
    refundable: false,
    place: "滨江",
    placeLat: null,
    placeLng: null,
    capacity: 10,
    feeType: FeeType.free,
    feeCents: 0,
    feeNote: null,
    lifecycle: ActivityLifecycle.published,
    publishedAt: new Date("2026-01-01T00:00:00.000Z"),
    owner: { nickname: "探索社" },
  };

  it("shows endAt when registration deadline is null", () => {
    const dto = toPublicDto(row, {
      includeRules: false,
      confirmedCount: 0,
      now,
    });
    expect(dto.registrationDeadlineAt).toBe(end.toISOString());
    expect(dto.displayStatus).toBe(ActivityDisplayStatus.Open);
  });

  it("keeps a stored registration deadline", () => {
    const stored = new Date("2026-03-01T00:00:00.000Z");
    const dto = toPublicDto(
      { ...row, registrationDeadlineAt: stored },
      { includeRules: false, confirmedCount: 0, now },
    );
    expect(dto.registrationDeadlineAt).toBe(stored.toISOString());
  });
});
