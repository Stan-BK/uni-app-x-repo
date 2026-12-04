export const SubscribeMessageKind = {
  RegistrationConfirmed: "registration_confirmed",
  ActivityStarting: "activity_starting",
  ActivityCancelled: "activity_cancelled",
} as const;
export type SubscribeMessageKind =
  (typeof SubscribeMessageKind)[keyof typeof SubscribeMessageKind];

export const SubscribeMessageJobStatus = {
  Pending: "pending",
  Sent: "sent",
  Skipped: "skipped",
  Cancelled: "cancelled",
} as const;
export type SubscribeMessageJobStatus =
  (typeof SubscribeMessageJobStatus)[keyof typeof SubscribeMessageJobStatus];

export function registrationSubscribeTmplIds(env: {
  registrationConfirmed?: string | null;
  activityStarting?: string | null;
  activityCancelled?: string | null;
}): string[] {
  return [
    env.registrationConfirmed,
    env.activityStarting,
    env.activityCancelled,
  ]
    .map((id) => (typeof id === "string" ? id.trim() : ""))
    .filter((id) => id.length > 0);
}
