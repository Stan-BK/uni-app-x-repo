# 去掉报名姓名 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 小程序报名不再采集姓名，接口允许省略 `name`，主办方名单和签到结果只显示昵称。

**Architecture:** `Registration.name` 保持非空字符串。请求省略或空白时服务端写入 `""`；非空时仍限制最长 32。主办名单的 `nickname` 只取用户昵称，空则 `"用户"`，不再退回报名快照。签到结果用同一规则的 `nickname` 替换 `name`。小程序去掉姓名表单和预填，展示只读 `nickname`。不迁移数据库，不改 Admin，不改公开参与者预览。

**Tech Stack:** NestJS + class-validator + Vitest（`apps/api`）；uni-app Vue 3（`apps/mp`，无测试脚本，用检索和 `vue-tsc`）。

**依据：** [ADR-0021](../../adr/0021-drop-registration-name.md)、[设计规格](../specs/2026-12-03-drop-registration-name-design.md)。

## Global Constraints

- 只改 `apps/api` 报名创建、主办名单、签到结果，以及 `apps/mp` 报名、资料、续付和主办展示。
- 不改 Prisma schema，不写迁移。`User.realName` 列和 `PATCH /me` 保留。
- 不改 `apps/admin`，不改 `apps/api/src/public-activities`。
- 已有「传入姓名仍写入快照」的测试保持通过。新增用例覆盖省略姓名。
- 命令在当前 worktree 根目录执行：`/Users/kkk/Repositories/uni-app-x-repo/.worktrees/mp-remove-activity-name`。
- 提交说明用中文，说明为什么。

---

## 文件结构

| 文件 | 动作 | 职责 |
| --- | --- | --- |
| `apps/api/src/registrations/dto/create-registration.dto.ts` | 改 | `name` 可选，最长 32 |
| `apps/api/src/registrations/dto/create-registration.dto.spec.ts` | 新建 | DTO 校验 |
| `apps/api/src/registrations/registrations.service.ts` | 改 | 空白姓名存 `""`；名单昵称不再退回 `name` |
| `apps/api/src/registrations/registrations.service.spec.ts` | 改 | 省略姓名、取消后重报、无昵称名单 |
| `apps/api/src/registrations/check-in.service.ts` | 改 | 签到结果返回 `nickname` |
| `apps/api/src/registrations/check-in.service.spec.ts` | 改 | 断言昵称，并覆盖空昵称 |
| `apps/mp/src/api/registrations.ts` | 改 | 创建入参去掉 `name`；签到类型改为 `nickname` |
| `apps/mp/src/utils/registration-payment.ts` | 改 | 续付入参去掉 `name` |
| `apps/mp/src/utils/contact-prefill.ts` | 改 | 只比较手机号 |
| `apps/mp/src/utils/registration-display.ts` | 改 | 主标题只用昵称 |
| `apps/mp/src/pages/register/index.vue` | 改 | 去掉姓名表单和预填 |
| `apps/mp/src/pages/mine/profile.vue` | 改 | 去掉报名姓名 |
| `apps/mp/src/pages/activity/detail.vue` | 改 | 续付不传姓名 |
| `apps/mp/src/pages/mine/registrations.vue` | 改 | 续付不传姓名 |
| `apps/mp/src/pages/organizer/registrations.vue` | 改 | 去掉微信次行 |
| `apps/mp/src/pages/organizer/check-in.vue` | 改 | 文案改用 `nickname` |
| `apps/mp/src/pages/organizer/detail.vue` | 改 | 继续用更新后的主标题函数 |
| `apps/mp/src/mocks/activities.ts` | 改 | 未使用的 mock 入参去掉 `name` |
| `docs/adr/0021-drop-registration-name.md` | 改 | 实现后改为 Implemented |
| `docs/superpowers/specs/2026-12-03-drop-registration-name-design.md` | 改 | 实现后改为 Implemented |

---

### Task 1: 创建报名允许省略姓名

**Files:**
- Create: `apps/api/src/registrations/dto/create-registration.dto.spec.ts`
- Modify: `apps/api/src/registrations/dto/create-registration.dto.ts`
- Modify: `apps/api/src/registrations/registrations.service.ts:38-95`
- Test: `apps/api/src/registrations/registrations.service.spec.ts`（免费报名用例加在 `create confirms when capacity available` 之后；续付用例加在 `paid registration create` 里）

**Interfaces:**
- Consumes: `REAL_NAME_MAX_LENGTH`（32）、`PHONE_PATTERN`。
- Produces: `CreateRegistrationInput.name` 改为可选。`create()` 把缺省、空串、纯空白存成 `""`。非空且超过 32 抛 `BadRequestException("姓名最长 32 个字符")`。

- [ ] **Step 1: Write the failing DTO test**

新建 `apps/api/src/registrations/dto/create-registration.dto.spec.ts`：

```ts
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { CreateRegistrationDto } from "./create-registration.dto";

async function errorsOf(payload: unknown) {
  const errors = await validate(plainToInstance(CreateRegistrationDto, payload));
  return errors.map((e) => e.property).sort();
}

describe("CreateRegistrationDto", () => {
  it("accepts activityId and phone without name", async () => {
    expect(
      await errorsOf({ activityId: "act1", phone: "13800138000" }),
    ).toEqual([]);
  });

  it("accepts a blank name", async () => {
    expect(
      await errorsOf({ activityId: "act1", phone: "13800138000", name: "  " }),
    ).toEqual([]);
  });

  it("rejects a name longer than 32", async () => {
    expect(
      await errorsOf({
        activityId: "act1",
        phone: "13800138000",
        name: "名".repeat(33),
      }),
    ).toEqual(["name"]);
  });

  it("still requires a mainland phone", async () => {
    expect(await errorsOf({ activityId: "act1", phone: "123" })).toEqual([
      "phone",
    ]);
  });
});
```

- [ ] **Step 2: Run the DTO test to verify it fails**

Run: `pnpm --filter @activity/api exec vitest run src/registrations/dto/create-registration.dto.spec.ts`

Expected: FAIL。省略 `name` 或空白 `name` 的用例报 `name` 校验错误。

- [ ] **Step 3: Make the DTO accept a missing name**

`apps/api/src/registrations/dto/create-registration.dto.ts` 改为：

```ts
import { IsOptional, IsString, Matches, MaxLength } from "class-validator";
import { PHONE_PATTERN, REAL_NAME_MAX_LENGTH } from "@activity/shared";

export class CreateRegistrationDto {
  @IsString()
  activityId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(REAL_NAME_MAX_LENGTH)
  name?: string;

  @IsString()
  @Matches(PHONE_PATTERN)
  phone!: string;
}
```

- [ ] **Step 4: Run the DTO test to verify it passes**

Run: `pnpm --filter @activity/api exec vitest run src/registrations/dto/create-registration.dto.spec.ts`

Expected: PASS，4 tests。

- [ ] **Step 5: Write the failing service tests**

在 `create confirms when capacity available` 后面追加两个测试。复用同一文件里的 `publishedFree`、`tx` 和 `service`。

```ts
  it("create stores an empty name when name is omitted", async () => {
    tx.$queryRaw.mockResolvedValue([publishedFree]);
    tx.registration.findUnique.mockResolvedValue(null);
    tx.registration.count.mockResolvedValue(0);
    tx.registration.create.mockResolvedValue({
      id: "r1",
      activityId: "act1",
      userId: "u1",
      name: "",
      phone: "13800138000",
      status: RegistrationStatus.confirmed,
      cancelledAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await service.create("u1", {
      activityId: "act1",
      phone: "13800138000",
    });

    expect(tx.registration.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        activityId: "act1",
        userId: "u1",
        name: "",
        phone: "13800138000",
        status: RegistrationStatus.confirmed,
      }),
    });
  });

  it("create rejects a name longer than 32", async () => {
    await expect(
      service.create("u1", {
        activityId: "act1",
        name: "名".repeat(33),
        phone: "13800138000",
      }),
    ).rejects.toThrow("姓名最长 32 个字符");
    expect(tx.registration.create).not.toHaveBeenCalled();
  });

  it("create clears the stored name when reactivating without a name", async () => {
    const existing = {
      id: "r1",
      activityId: "act1",
      userId: "u1",
      name: "旧名",
      phone: "13700137000",
      status: RegistrationStatus.cancelled,
      cancelledAt: new Date("2026-01-01"),
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    tx.$queryRaw.mockResolvedValue([publishedFree]);
    tx.registration.findUnique.mockResolvedValue(existing);
    tx.registration.count.mockResolvedValue(0);
    tx.registration.update.mockResolvedValue({
      ...existing,
      name: "",
      phone: "13800138000",
      status: RegistrationStatus.confirmed,
      cancelledAt: null,
    });

    await service.create("u1", {
      activityId: "act1",
      phone: "13800138000",
    });

    expect(tx.registration.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "r1" },
        data: expect.objectContaining({
          status: RegistrationStatus.confirmed,
          name: "",
          phone: "13800138000",
          cancelledAt: null,
        }),
      }),
    );
  });
```

在 `describe("paid registration create")` 里、`reuses unexpired pending_payment` 之后追加：

```ts
    it("reuses unexpired pending_payment when the retry omits name", async () => {
      const existing = {
        id: "r-pending",
        activityId: "act1",
        userId: "u1",
        name: "张三",
        phone: "13800138000",
        status: RegistrationStatus.pending_payment,
        cancelledAt: null,
        createdAt: fixedNow,
        updatedAt: fixedNow,
      };
      prisma.registration.findUnique.mockResolvedValue(existing);
      prisma.paymentOrder.findFirst.mockResolvedValue({
        id: "po-old",
        expireAt: new Date(fixedNow.getTime() + 60_000),
        status: "pending",
      });
      tx.$queryRaw.mockResolvedValue([publishedPaid]);
      tx.registration.findUnique.mockResolvedValue(existing);
      tx.paymentOrder.findFirst.mockResolvedValue({
        id: "po-old",
        expireAt: new Date(fixedNow.getTime() + 60_000),
        status: "pending",
      });

      const dto = await service.create("u1", {
        activityId: "act1",
        phone: "13800138000",
      });

      expect(dto.id).toBe("r-pending");
      expect(tx.registration.update).not.toHaveBeenCalled();
    });
```

把 `CreateRegistrationInput` 先改成 `name?: string`，否则新测试无法通过类型检查。校验逻辑先不动，让「省略姓名」在运行时失败。

- [ ] **Step 6: Run the new service tests to verify they fail**

Run: `pnpm --filter @activity/api exec vitest run src/registrations/registrations.service.spec.ts -t "empty name|longer than 32|clears the stored name|retry omits name"`

Expected: FAIL。省略姓名、取消后重报、待支付续付都报「姓名长度须为 1～32」。超长姓名的文案仍是旧的「1～32」，与「姓名最长 32 个字符」不一致。

- [ ] **Step 7: Store a blank name and cap only the maximum**

`registrations.service.ts` 的入参和校验改为：

```ts
export type CreateRegistrationInput = {
  activityId: string;
  name?: string;
  phone: string;
};
```

```ts
    const name = input.name?.trim() ?? "";
    if (name.length > REAL_NAME_MAX_LENGTH) {
      throw new BadRequestException("姓名最长 32 个字符");
    }
```

免费报名、收费报名、取消后重报已经把这个 `name` 写进 `data.name`，不要另加分支。传入 `"张三"` 的旧测试继续写 `"张三"`。

- [ ] **Step 8: Run the registration service tests**

Run: `pnpm --filter @activity/api exec vitest run src/registrations/registrations.service.spec.ts`

Expected: PASS。

- [ ] **Step 9: Commit**

```bash
git add apps/api/src/registrations/dto/create-registration.dto.ts apps/api/src/registrations/dto/create-registration.dto.spec.ts apps/api/src/registrations/registrations.service.ts apps/api/src/registrations/registrations.service.spec.ts
git commit -m "$(cat <<'EOF'
feat: 报名姓名改为可选

小程序不再提交姓名，省略时快照写空字符串。

EOF
)"
```

---

### Task 2: 主办名单的昵称不再退回报名姓名

**Files:**
- Modify: `apps/api/src/registrations/registrations.service.ts:559-571`
- Test: `apps/api/src/registrations/registrations.service.spec.ts`（加在 `listForOwner success when owner` 之后）

**Interfaces:**
- Consumes: `row.user.nickname`、`row.name`。
- Produces: `nickname` 为 trim 后的用户昵称；空白或 `null` 时为 `"用户"`。响应里的 `name` 仍是报名快照。

- [ ] **Step 1: Write the failing test**

```ts
  it("listForOwner uses 用户 when the profile nickname is blank", async () => {
    prisma.activity.findUnique.mockResolvedValue({
      id: "act1",
      ownerUserId: "u1",
    });
    prisma.registration.findMany.mockResolvedValue([
      {
        id: "r1",
        activityId: "act1",
        userId: "u2",
        name: "张三",
        phone: "13800138000",
        status: RegistrationStatus.confirmed,
        cancelledAt: null,
        createdAt: new Date("2026-10-01T00:00:00.000Z"),
        updatedAt: new Date("2026-10-01T00:00:00.000Z"),
        user: { nickname: "   ", avatarUrl: null },
      },
    ]);
    prisma.registration.count.mockResolvedValue(1);

    const res = await service.listForOwner("u1", "act1", {});

    expect(res.items[0]).toMatchObject({
      name: "张三",
      nickname: "用户",
    });
  });
```

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm --filter @activity/api exec vitest run src/registrations/registrations.service.spec.ts -t "profile nickname is blank"`

Expected: FAIL。当前实现得到 `nickname: "张三"`。

- [ ] **Step 3: Stop falling back to the registration name**

把名单映射里的这一行：

```ts
        nickname: row.user.nickname?.trim() || row.name || "用户",
```

改为：

```ts
        nickname: row.user.nickname?.trim() || "用户",
```

- [ ] **Step 4: Run the owner list tests**

Run: `pnpm --filter @activity/api exec vitest run src/registrations/registrations.service.spec.ts -t "listForOwner"`

Expected: PASS。已有昵称「阿三」的用例仍返回「阿三」。

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/registrations/registrations.service.ts apps/api/src/registrations/registrations.service.spec.ts
git commit -m "$(cat <<'EOF'
fix: 主办名单只显示用户昵称

没有昵称时显示「用户」，不再把报名姓名填进昵称字段。

EOF
)"
```

---

### Task 3: 签到结果返回昵称

**Files:**
- Modify: `apps/api/src/registrations/check-in.service.ts:24-30,182-209`
- Test: `apps/api/src/registrations/check-in.service.spec.ts:45-61,210-216,362-368`

**Interfaces:**
- Consumes: `registration.user.nickname`。
- Produces: `CheckInResult` 为 `{ registrationId, nickname, phone, checkedInAt, alreadyCheckedIn }`。`nickname` 规则与名单相同。

- [ ] **Step 1: Update the success assertions so they fail**

`regRow` 增加用户：

```ts
    user: { nickname: "阿茶" },
```

两处成功断言从 `name: "张三"` 改为 `nickname: "阿茶"`：

```ts
      expect(first).toMatchObject({
        registrationId: REG_ID,
        nickname: "阿茶",
        phone: "13800000000",
        alreadyCheckedIn: false,
      });
```

```ts
      expect(res).toMatchObject({
        registrationId: REG_ID,
        nickname: "阿茶",
        phone: "13800000000",
        alreadyCheckedIn: false,
      });
```

在 `checkInManual` 的成功用例后追加：

```ts
    it("没有昵称时签到结果为用户", async () => {
      prisma.activity.findUnique.mockResolvedValue(activityRow());
      prisma.registration.findUnique.mockResolvedValue(
        regRow({ user: { nickname: null }, name: "张三" }),
      );
      prisma.registration.updateMany.mockResolvedValue({ count: 1 });

      const res = await service.checkInManual(OWNER, ACTIVITY_ID, REG_ID);

      expect(res.nickname).toBe("用户");
    });
```

- [ ] **Step 2: Run the check-in tests to verify they fail**

Run: `pnpm --filter @activity/api exec vitest run src/registrations/check-in.service.spec.ts`

Expected: FAIL。结果对象没有 `nickname`，仍有 `name`。

- [ ] **Step 3: Load the user and return nickname**

类型改为：

```ts
export type CheckInResult = {
  registrationId: string;
  nickname: string;
  phone: string;
  checkedInAt: string;
  alreadyCheckedIn: boolean;
};
```

查询改为：

```ts
    const reg = await this.prisma.registration.findUnique({
      where: { id: registrationId },
      include: { user: { select: { nickname: true } } },
    });
```

`toResult` 改为：

```ts
    const toResult = (
      row: {
        id: string;
        phone: string;
        user: { nickname: string | null };
      },
      checkedInAt: Date,
      alreadyCheckedIn: boolean,
    ): CheckInResult => ({
      registrationId: row.id,
      nickname: row.user.nickname?.trim() || "用户",
      phone: row.phone,
      checkedInAt: checkedInAt.toISOString(),
      alreadyCheckedIn,
    });
```

- [ ] **Step 4: Run the check-in tests**

Run: `pnpm --filter @activity/api exec vitest run src/registrations/check-in.service.spec.ts`

Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/registrations/check-in.service.ts apps/api/src/registrations/check-in.service.spec.ts
git commit -m "$(cat <<'EOF'
fix: 签到结果改为返回昵称

现场确认到场时显示资料昵称，没有昵称时显示「用户」。

EOF
)"
```

---

### Task 4: 小程序报名和续付不再提交姓名

**Files:**
- Modify: `apps/mp/src/api/registrations.ts:66-74,135-141`
- Modify: `apps/mp/src/utils/registration-payment.ts:61-70`
- Modify: `apps/mp/src/utils/contact-prefill.ts`
- Modify: `apps/mp/src/pages/register/index.vue`
- Modify: `apps/mp/src/pages/activity/detail.vue:536-540`
- Modify: `apps/mp/src/pages/mine/registrations.vue:258-262`
- Modify: `apps/mp/src/mocks/activities.ts:191-208`

**Interfaces:**
- Consumes: `createRegistration({ activityId, phone })`、`CheckInResult.nickname`。
- Produces: 报名页只校验手机号。预填差异只看手机号。续付调用不再带 `name`。

- [ ] **Step 1: Confirm the name field is still submitted**

Run: `rg -n "name: name.value|realName|请填写姓名|请输入真实姓名" apps/mp/src/pages/register/index.vue apps/mp/src/utils/contact-prefill.ts apps/mp/src/utils/registration-payment.ts apps/mp/src/api/registrations.ts`

Expected: 命中报名输入框、校验、`createRegistration` 的 `name`、预填比较和续付入参。

- [ ] **Step 2: Remove name from the client contract**

`createRegistration` 入参改为：

```ts
export function createRegistration(body: {
  activityId: string;
  phone: string;
}) {
```

`CheckInResult` 改为：

```ts
export type CheckInResult = {
  registrationId: string;
  nickname: string;
  phone: string;
  checkedInAt: string;
  alreadyCheckedIn: boolean;
};
```

`Registration.name` 先保留。名单响应仍会带历史快照，展示任务再停止读取。

`payExistingRegistration` 改为：

```ts
export async function payExistingRegistration(input: {
  activityId: string;
  phone: string;
}): Promise<PayExistingRegistrationOutcome> {
  const result = await createRegistration({
    activityId: input.activityId,
    phone: input.phone,
  });
```

`contact-prefill.ts` 整文件改为：

```ts
export function contactDiffersFromPrefill(
  saved: { phone?: string | null } | null | undefined,
  submitted: { phone: string },
): boolean {
  return (saved?.phone ?? "").trim() !== submitted.phone.trim();
}
```

`mocks/activities.ts` 的 `Registration` 接口删除 `name: string`。三份本地记录 `reg-001`、`reg-002`、`reg-003` 各删除 `name: '陈晓',`。`submitRegistration` 改为：

```ts
export function submitRegistration(input: {
  activityId: string
  phone: string
}): Registration {
```

记录对象删除 `name: input.name.trim(),`。

- [ ] **Step 3: Remove the registration form field**

删除报名页「姓名」整块：

```vue
        <view class="field">
          <text class="label">姓名</text>
          <input
            v-model="name"
            class="input"
            type="text"
            maxlength="32"
            placeholder="请输入真实姓名"
            placeholder-class="placeholder"
          />
        </view>
```

删除 `const name = ref("")`。

`validate` 只保留手机号：

```ts
function validate(): string | null {
  const p = phone.value.trim();
  if (!PHONE_PATTERN.test(p)) return "请填写 11 位手机号";
  return null;
}
```

`applyPrefill` 删除姓名这一行，只预填手机号：

```ts
  if (!phone.value.trim() && user.me?.phone) phone.value = user.me.phone;
```

`afterRegistrationSuccess` 的参数改为 `{ phone: string }`。弹窗文案改为：

```ts
      content: "是否将本次填写的手机号保存为下次预填？",
```

确认后只更新手机号：

```ts
        await user.updateProfile({
          phone: submitted.phone,
        });
```

`onSubmit` 里的 `submitted` 改为：

```ts
  const submitted = {
    phone: phone.value.trim(),
  };
```

详情续付改为：

```ts
    const outcome = await payExistingRegistration({
      activityId: a.id,
      phone: reg.phone,
    });
```

我的报名续付改为：

```ts
    const outcome = await payExistingRegistration({
      activityId: item.activityId,
      phone: item.phone,
    });
```

- [ ] **Step 4: Confirm the form no longer mentions a registration name**

Run: `rg -n "请填写姓名|请输入真实姓名|realName|name: submitted.name|name: name.value|name: reg.name|name: item.name" apps/mp/src/pages/register/index.vue apps/mp/src/pages/activity/detail.vue apps/mp/src/pages/mine/registrations.vue apps/mp/src/utils/contact-prefill.ts apps/mp/src/utils/registration-payment.ts apps/mp/src/api/registrations.ts`

Expected: 无匹配。`Registration.name` 类型字段还可以留在 `api/registrations.ts`。

- [ ] **Step 5: Commit**

```bash
git add apps/mp/src/api/registrations.ts apps/mp/src/utils/registration-payment.ts apps/mp/src/utils/contact-prefill.ts apps/mp/src/pages/register/index.vue apps/mp/src/pages/activity/detail.vue apps/mp/src/pages/mine/registrations.vue apps/mp/src/mocks/activities.ts
git commit -m "$(cat <<'EOF'
feat: 小程序报名不再填写姓名

报名和续付只提交手机号，预填确认也不再保存姓名。

EOF
)"
```

---

### Task 5: 个人资料去掉报名姓名

**Files:**
- Modify: `apps/mp/src/pages/mine/profile.vue:68-83,133,164,201-219`

**Interfaces:**
- Consumes: `user.updateProfile({ nickname, phone })`。
- Produces: 资料页只编辑昵称和手机号。`stores/user.ts` 与 `api/me.ts` 的 `realName` 不删，避免和仍返回该字段的 `GET /me` 不一致。

- [ ] **Step 1: Remove the profile row and its handlers**

删除「报名姓名」的 `view.row` 整块（label「报名姓名」、`draftRealName` 输入框）。

删除 `const draftRealName = ref("")`、`syncFromStore` 里的 `draftRealName.value = ...`、`onRealNameInput` 和 `onRealNameCommit`。

昵称下方的 hint「用于活动主办与个人页展示」保留。手机号 hint 改为：

```vue
      <text class="hint">用于下次报名预填。活动主办看到的是当次报名手机号。</text>
```

- [ ] **Step 2: Confirm the page no longer edits realName**

Run: `rg -n "报名姓名|draftRealName|realName" apps/mp/src/pages/mine/profile.vue`

Expected: 无匹配。

- [ ] **Step 3: Commit**

```bash
git add apps/mp/src/pages/mine/profile.vue
git commit -m "$(cat <<'EOF'
feat: 个人资料不再编辑报名姓名

资料页只保留昵称和手机号。

EOF
)"
```

---

### Task 6: 主办方界面只显示昵称

**Files:**
- Modify: `apps/mp/src/utils/registration-display.ts`
- Modify: `apps/mp/src/pages/organizer/registrations.vue:29,54-81`
- Modify: `apps/mp/src/pages/organizer/check-in.vue:45-48,77-80,124-163,277,301`
- Modify: `apps/mp/src/pages/organizer/detail.vue`（继续调用 `displayRegistrationName`，确认没有直接读 `person.name`）

**Interfaces:**
- Consumes: `Registration.nickname`、`CheckInResult.nickname`。
- Produces: `displayRegistrationName` 只返回 trim 后的昵称，否则 `"用户"`。删除 `registrationWeixinSubtitle`。

- [ ] **Step 1: Replace the display helper**

`registration-display.ts` 整文件改为：

```ts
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
```

- [ ] **Step 2: Remove the WeChat subtitle and the check-in name**

`organizer/registrations.vue` 删除：

```vue
            <text v-if="weixinLine(item)" class="meta">{{ weixinLine(item) }}</text>
```

脚本里删除 `registrationWeixinSubtitle` 的导入、`weixinLine`。`personName` 仍调用 `displayRegistrationName`。

`organizer/check-in.vue` 同样删除微信次行、`registrationWeixinSubtitle` 和 `weixinLine`。

扫码结果改为：

```vue
          <text class="last-name">{{ lastResult.nickname }}</text>
```

成功提示改为：

```ts
      title: `${res.nickname} ${res.alreadyCheckedIn ? "已签到" : "签到成功"}`,
```

手动签到的两处 `` `${res.name} `` 改为 `` `${res.nickname} ``。`personName(item)` 仍用于名单，它会走到新的 `displayRegistrationName`。

`organizer/detail.vue` 不需要改调用。跑下面的检索确认它没有直接显示 `person.name`。

- [ ] **Step 3: Confirm organizer screens no longer prefer the snapshot name**

Run: `rg -n "registrationWeixinSubtitle|weixinLine|微信：|res.name|lastResult.name|person.name" apps/mp/src/utils/registration-display.ts apps/mp/src/pages/organizer`

Expected: 无匹配。

- [ ] **Step 4: Type-check the mini program and re-run the API tests**

Run: `pnpm --filter @activity/mp type-check`

Expected: exit 0。

Run: `pnpm --filter @activity/api exec vitest run src/registrations/dto/create-registration.dto.spec.ts src/registrations/registrations.service.spec.ts src/registrations/check-in.service.spec.ts`

Expected: PASS。

- [ ] **Step 5: Mark the decision and spec implemented**

`docs/adr/0021-drop-registration-name.md` 状态改为 `Implemented`，并在关联行下补上：

```md
- **实现计划：** [去掉报名姓名](../superpowers/plans/2026-12-03-drop-registration-name.md)
```

`docs/adr/README.md` 中 0021 的状态列改为 `Implemented`。

设计规格状态改为：

```md
- **状态：** Implemented
- **实现计划：** [docs/superpowers/plans/2026-12-03-drop-registration-name.md](../plans/2026-12-03-drop-registration-name.md)
```

- [ ] **Step 6: Commit**

```bash
git add apps/mp/src/utils/registration-display.ts apps/mp/src/pages/organizer/registrations.vue apps/mp/src/pages/organizer/check-in.vue apps/mp/src/pages/organizer/detail.vue docs/adr/0021-drop-registration-name.md docs/adr/README.md docs/superpowers/specs/2026-12-03-drop-registration-name-design.md
git commit -m "$(cat <<'EOF'
fix: 主办方只按昵称识别参与者

名单、头像条和签到结果不再展示报名姓名。

EOF
)"
```

`detail.vue` 若没有差异，不要把它加进提交。
