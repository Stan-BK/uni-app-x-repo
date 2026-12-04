import { SubscribeMessageKind } from "@activity/shared";

export type SubscribeKind = (typeof SubscribeMessageKind)[keyof typeof SubscribeMessageKind];

/** 两个模板各自的关键词名。换模板或在微信后台改字段名时须同步修改，并核对字段类型。 */
export const SUBSCRIBE_TEMPLATE_KEYWORDS = {
  [SubscribeMessageKind.RegistrationConfirmed]: {
    title: "thing2",
    startAt: "date4",
    place: "thing5",
  },
  [SubscribeMessageKind.ActivityStarting]: {
    title: "thing4",
    place: "thing6",
    remaining: "character_string17",
  },
  [SubscribeMessageKind.ActivityCancelled]: {
    title: "thing1",
    startAt: "date2",
    place: "thing3",
  },
} as const;

const TITLE_MAX = 20;
const PLACE_MAX = 20;

export type SubscribeDataFields = Record<string, { value: string }>;

function clip(value: string, max: number): string {
  return Array.from(value).slice(0, max).join("");
}

function formatStartAt(startAt: Date | null): string {
  if (!startAt) {
    return "时间待定";
  }
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(startAt);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${pick("year")}年${pick("month")}月${pick("day")}日 ${pick("hour")}:${pick("minute")}`;
}

/** character_string 类型只接受数字、字母与符号，故用英文单位。 */
function formatRemaining(startAt: Date | null, now: Date): string {
  if (!startAt) {
    return "TBD";
  }
  const minutes = Math.ceil((startAt.getTime() - now.getTime()) / 60_000);
  return minutes > 0 ? `${minutes}min` : "0min";
}

export function buildSubscribeData(input: {
  kind: SubscribeKind;
  title: string;
  startAt: Date | null;
  place: string | null;
  now: Date;
}): SubscribeDataFields {
  const title = clip(input.title.trim() || "活动", TITLE_MAX);
  const place = clip(input.place?.trim() ? input.place.trim() : "地点待定", PLACE_MAX);

  if (input.kind === SubscribeMessageKind.RegistrationConfirmed) {
    const keys = SUBSCRIBE_TEMPLATE_KEYWORDS[SubscribeMessageKind.RegistrationConfirmed];
    return {
      [keys.title]: { value: title },
      [keys.startAt]: { value: formatStartAt(input.startAt) },
      [keys.place]: { value: place },
    };
  }

  if (input.kind === SubscribeMessageKind.ActivityCancelled) {
    const keys = SUBSCRIBE_TEMPLATE_KEYWORDS[SubscribeMessageKind.ActivityCancelled];
    return {
      [keys.title]: { value: title },
      [keys.startAt]: { value: formatStartAt(input.startAt) },
      [keys.place]: { value: place },
    };
  }

  const keys = SUBSCRIBE_TEMPLATE_KEYWORDS[SubscribeMessageKind.ActivityStarting];
  return {
    [keys.title]: { value: title },
    [keys.place]: { value: place },
    [keys.remaining]: { value: formatRemaining(input.startAt, input.now) },
  };
}

export function subscribePage(kind: SubscribeKind, activityId: string): string {
  if (kind === SubscribeMessageKind.ActivityCancelled) {
    return "pages/mine/registrations";
  }
  return `pages/activity/detail?id=${encodeURIComponent(activityId)}`;
}
