import { ActivityLifecycle, type Activity } from "@prisma/client";

/** ADR-0005：published 且 now >= endAt 视为已结束（读时计算，库里不写 ended）。 */
export function isActivityTimeEnded(
  activity: Pick<Activity, "lifecycle" | "endAt">,
  now = new Date(),
): boolean {
  if (activity.lifecycle === ActivityLifecycle.ended) return true;
  if (activity.lifecycle !== ActivityLifecycle.published) return false;
  if (!activity.endAt) return false;
  return now >= activity.endAt;
}
