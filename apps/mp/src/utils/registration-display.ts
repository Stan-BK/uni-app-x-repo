/** 主办方看到的参与者主标题：资料昵称，否则「用户」。 */
export type RegistrationDisplayPerson = {
  nickname?: string | null;
};

export function displayRegistrationName(
  person: RegistrationDisplayPerson,
): string {
  const nickname = person.nickname?.trim() ?? "";
  return nickname || "用户";
}
