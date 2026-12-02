import { ActivityLifecycle } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityClosingScanner } from "./activity-closing.scanner";

describe("ActivityClosingScanner", () => {
  const prisma = { activity: { findMany: vi.fn() } };
  const activitiesService = { finishClosing: vi.fn() };
  let scanner: ActivityClosingScanner;

  beforeEach(() => {
    vi.clearAllMocks();
    scanner = new ActivityClosingScanner(
      prisma as never,
      activitiesService as never,
    );
  });

  it("finishes every closing activity", async () => {
    prisma.activity.findMany.mockResolvedValue([{ id: "a1" }, { id: "a2" }]);
    activitiesService.finishClosing.mockResolvedValue({});

    await scanner.scan();

    expect(prisma.activity.findMany).toHaveBeenCalledWith({
      where: { lifecycle: ActivityLifecycle.closing },
      select: { id: true },
    });
    expect(activitiesService.finishClosing).toHaveBeenCalledWith("a1");
    expect(activitiesService.finishClosing).toHaveBeenCalledWith("a2");
  });

  it("continues with the remaining activities when one throws", async () => {
    prisma.activity.findMany.mockResolvedValue([{ id: "a1" }, { id: "a2" }]);
    activitiesService.finishClosing
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({});

    await expect(scanner.scan()).resolves.toBeUndefined();

    expect(activitiesService.finishClosing).toHaveBeenCalledTimes(2);
  });

  it("skips a scan while the previous one is still running", async () => {
    prisma.activity.findMany.mockResolvedValue([{ id: "a1" }]);
    let release: () => void = () => undefined;
    activitiesService.finishClosing.mockReturnValue(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );

    const first = scanner.scan();
    await scanner.scan();
    release();
    await first;

    expect(prisma.activity.findMany).toHaveBeenCalledTimes(1);
    expect(activitiesService.finishClosing).toHaveBeenCalledTimes(1);
  });
});
