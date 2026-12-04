import { registrationSubscribeTmplIds } from "@activity/shared";

function configuredTmplIds(): string[] {
  return registrationSubscribeTmplIds({
    registrationConfirmed: import.meta.env.VITE_WEIXIN_SUBSCRIBE_TMPL_REGISTRATION_CONFIRMED,
    activityStarting: import.meta.env.VITE_WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_STARTING,
    activityCancelled: import.meta.env.VITE_WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_CANCELLED,
  });
}

export async function requestRegistrationSubscribe(): Promise<void> {
  const tmplIds = configuredTmplIds();
  if (tmplIds.length === 0) {
    return;
  }
  // #ifdef MP-WEIXIN
  await new Promise<void>((resolve) => {
    uni.requestSubscribeMessage({
      tmplIds,
      complete: () => resolve(),
    });
  });
  // #endif
}
