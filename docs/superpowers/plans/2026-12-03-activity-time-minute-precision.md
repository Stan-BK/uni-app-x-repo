# 活动时间精确到分 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 活动的开始、结束、报名截止在选择和写入时精确到分，秒和毫秒归零。

**Architecture:** 小程序三个时间选择器隐藏秒，提交前把本地时间归到该分钟起点。接口在 `ActivitiesService.mapDto` 对请求里出现的这三个字段再做一次 `setUTCSeconds(0, 0)`。没出现的字段不写。发布校验、报名判断、签到和展示沿用库里的完整时间。

**Tech Stack:** NestJS + Vitest（`apps/api`），uni-app Vue 3（`apps/mp`）。`apps/mp` 没有测试脚本，用检索核对。

**依据：** [设计规格](../specs/2026-12-03-activity-time-minute-precision-design.md)。

## Global Constraints

- 只处理 `startAt`、`endAt`、`registrationDeadlineAt`。
- 截断是去掉秒和毫秒，不进位。`18:30:45` 变成该分钟的 `18:30:00`。
- 请求里没带的字段保持原值。不写迁移。
- 草稿保存只截断，不新增校验。发布仍用现有文案比较已经写入的值。
- `withDefaultDeadline`、报名截止判断、活动结束判断、签到窗口、订阅消息、详情展示、管理后台都不改。
- 命令均在仓库根目录执行。实现时如果当前目录是 worktree，就在该 worktree 根目录执行，不要改主检出里的另一份文件。

---

## 文件结构

| 文件 | 动作 | 职责 |
| --- | --- | --- |
| `apps/api/src/activities/activities.service.ts` | 改 | 写入前把三个时间截到整分 |
| `apps/api/src/activities/activities.service.spec.ts` | 改 | 覆盖创建、更新、省略字段、同一分钟发布失败 |
| `docs/adr/0005-activity-lifecycle-and-model.md` | 改 | 修订说明指向本规格 |
| `apps/mp/src/pages/organizer/create.vue` | 改 | 选择器隐藏秒；提交和表单校验归零；回填秒显示为 00 |
| `docs/superpowers/specs/2026-12-03-activity-time-minute-precision-design.md` | 改 | 实现后把状态改为 Implemented |

---

### Task 1: 接口写入时截到整分

**Files:**
- Modify: `apps/api/src/activities/activities.service.spec.ts`（插在 `publish stores endAt when registration deadline is null` 测试之后）
- Modify: `apps/api/src/activities/activities.service.ts`（`mapDto` 里三个 `new Date(...)`）
- Test: `apps/api/src/activities/activities.service.spec.ts`

**Interfaces:**
- Consumes: `UpsertActivityDto.startAt`、`endAt`、`registrationDeadlineAt`，类型仍是可选 ISO 字符串。
- Produces: `mapDto` 写出的 `Date` 秒和毫秒为 0。不新增导出函数。

- [ ] **Step 1: Write the failing tests**

在 `publish stores endAt when registration deadline is null` 测试之后插入：

```ts
  it("create stores activity times at the start of the minute", async () => {
    prisma.user.findUnique.mockResolvedValue({ canPublish: true });
    prisma.activity.create.mockResolvedValue({ id: "act-1" });

    await service.create("user-1", {
      title: "徒步",
      startAt: "2026-12-03T10:30:45.123Z",
      endAt: "2026-12-03T12:15:59.999Z",
      registrationDeadlineAt: "2026-12-03T11:00:30.500Z",
    });

    expect(prisma.activity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        startAt: new Date("2026-12-03T10:30:00.000Z"),
        endAt: new Date("2026-12-03T12:15:00.000Z"),
        registrationDeadlineAt: new Date("2026-12-03T11:00:00.000Z"),
      }),
    });
  });

  it("update stores activity times at the start of the minute", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      id: "act-1",
      ownerUserId: "user-1",
      lifecycle: ActivityLifecycle.draft,
    });
    prisma.activity.update.mockResolvedValue({ id: "act-1" });

    await service.update("user-1", "act-1", {
      startAt: "2026-12-03T10:30:45.123Z",
      endAt: "2026-12-03T12:15:59.999Z",
      registrationDeadlineAt: "2026-12-03T11:00:30.500Z",
    });

    expect(prisma.activity.update).toHaveBeenCalledWith({
      where: { id: "act-1" },
      data: expect.objectContaining({
        startAt: new Date("2026-12-03T10:30:00.000Z"),
        endAt: new Date("2026-12-03T12:15:00.000Z"),
        registrationDeadlineAt: new Date("2026-12-03T11:00:00.000Z"),
      }),
    });
  });

  it("update leaves activity times unchanged when omitted", async () => {
    prisma.activity.findFirst.mockResolvedValue({
      id: "act-1",
      ownerUserId: "user-1",
      lifecycle: ActivityLifecycle.draft,
      startAt: new Date("2026-12-03T10:30:45.000Z"),
      endAt: new Date("2026-12-03T12:15:59.000Z"),
      registrationDeadlineAt: new Date("2026-12-03T11:00:30.000Z"),
    });
    prisma.activity.update.mockResolvedValue({ id: "act-1" });

    await service.update("user-1", "act-1", { title: "改标题" });

    const data = prisma.activity.update.mock.calls[0][0].data;
    expect(data.title).toBe("改标题");
    expect(data).not.toHaveProperty("startAt");
    expect(data).not.toHaveProperty("endAt");
    expect(data).not.toHaveProperty("registrationDeadlineAt");
  });

  it("publish rejects when start and end fall in the same minute", async () => {
    prisma.user.findUnique.mockResolvedValue({ canPublish: true });
    prisma.activity.update.mockResolvedValue({ id: "act-1" });
    prisma.activity.findFirst.mockImplementation(async () => {
      const written = prisma.activity.update.mock.calls.at(-1)?.[0]?.data;
      if (!written) {
        return {
          id: "act-1",
          ownerUserId: "user-1",
          lifecycle: ActivityLifecycle.draft,
        };
      }
      return {
        ...publishableDraft,
        ...written,
        lifecycle: ActivityLifecycle.draft,
      };
    });

    await expect(
      service.update("user-1", "act-1", {
        startAt: "2026-11-02T10:30:10.000Z",
        endAt: "2026-11-02T10:30:50.000Z",
        publish: true,
      }),
    ).rejects.toThrow("结束时间必须晚于开始时间");

    const written = prisma.activity.update.mock.calls[0][0].data;
    expect(written.startAt).toEqual(new Date("2026-11-02T10:30:00.000Z"));
    expect(written.endAt).toEqual(new Date("2026-11-02T10:30:00.000Z"));
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @activity/api exec vitest run src/activities/activities.service.spec.ts -t "start of the minute|unchanged when omitted|same minute"`

Expected: FAIL。创建和更新仍保存带秒的 `Date`；同一分钟的开始和结束在截断前仍是结束晚于开始，发布不会抛出「结束时间必须晚于开始时间」。省略字段的那条可以通过。

- [ ] **Step 3: Truncate in mapDto**

在 `apps/api/src/activities/activities.service.ts` 的 `ActivitiesService` 类之前增加：

```ts
function truncateToMinute(value: string): Date {
  const date = new Date(value);
  date.setUTCSeconds(0, 0);
  return date;
}
```

把 `mapDto` 里这三个字段从 `new Date(...)` 改为 `truncateToMinute(...)`：

```ts
      ...(dto.startAt !== undefined
        ? { startAt: truncateToMinute(dto.startAt) }
        : {}),
      ...(dto.endAt !== undefined
        ? { endAt: truncateToMinute(dto.endAt) }
        : {}),
      ...(dto.registrationDeadlineAt !== undefined
        ? {
            registrationDeadlineAt: truncateToMinute(
              dto.registrationDeadlineAt,
            ),
          }
        : {}),
```

不要改 `assertPublishable` 和 `withDefaultDeadline`。

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm --filter @activity/api exec vitest run src/activities/activities.service.spec.ts`

Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/activities/activities.service.ts apps/api/src/activities/activities.service.spec.ts
git commit -m "$(cat <<'EOF'
fix: 活动开始、结束和报名截止写入时截到整分

选择器只展示到分，入库仍保留秒会让实际截止和展示不一致。
EOF
)"
```

---

### Task 2: ADR-0005 记下写入精度

**Files:**
- Modify: `docs/adr/0005-activity-lifecycle-and-model.md:5`

**Interfaces:**
- Consumes: 无。
- Produces: 修订说明指向 `2026-12-03-activity-time-minute-precision-design.md`。字段类型不改。

- [ ] **Step 1: Append the revision sentence**

`修订` 那一段现在以报名截止规格链接和句号结尾。在句号后追加：

```md
2026-12-03 创建/更新写入 `startAt`、`endAt`、`registrationDeadlineAt` 时秒和毫秒归零，见 [活动时间精确到分](../superpowers/specs/2026-12-03-activity-time-minute-precision-design.md)。
```

字段基线仍是原来的 `DateTime` 字段，不改枚举、默认值或比较约束。

- [ ] **Step 2: Commit**

```bash
git add docs/adr/0005-activity-lifecycle-and-model.md
git commit -m "$(cat <<'EOF'
docs: 记录活动时间写入时精确到分

ADR-0005 需要标明这三个时间入库时秒和毫秒归零。
EOF
)"
```

---

### Task 3: 小程序选择器隐藏秒

**Files:**
- Modify: `apps/mp/src/pages/organizer/create.vue:103-127,405-486`
- Modify: `docs/superpowers/specs/2026-12-03-activity-time-minute-precision-design.md`（状态行）

**Interfaces:**
- Consumes: `uni-datetime-picker` 的 `hide-second`。返回值可能是 `YYYY-MM-DD HH:mm` 或 `YYYY-MM-DD HH:mm:ss`。
- Produces: `toIsoOrEmpty` 返回的 ISO 秒和毫秒为 0。表单校验比较归零后的时间。回填字符串秒固定为 `00`。

- [ ] **Step 1: Confirm the pickers still show seconds**

Run: `rg -n "uni-datetime-picker|formatLocalDateTime|parseLocalDateTime" apps/mp/src/pages/organizer/create.vue`

Expected: 三个 `uni-datetime-picker` 都没有 `hide-second`。`formatLocalDateTime` 仍拼上 `getSeconds()`。

- [ ] **Step 2: Hide seconds and zero them before compare or submit**

三个选择器都加上 `hide-second`。开始时间改为：

```vue
        <uni-forms-item name="startAt" label="开始时间" required>
          <uni-datetime-picker
            v-model="form.startAt"
            type="datetime"
            return-type="string"
            hide-second
            :clear-icon="true"
          />
        </uni-forms-item>
```

结束时间和报名截止时间的选择器同样加上 `hide-second`，其余属性不动。

把时间辅助函数换成：

```ts
function parseLocalDateTime(value: string): Date | null {
  const t = value.trim();
  if (!t) return null;
  // uni-datetime-picker string: "YYYY-MM-DD HH:mm:ss", "YYYY-MM-DD HH:mm", or "YYYY-MM-DD"
  const normalized = t.includes("T") ? t : t.replace(/-/g, "/");
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
}

function atLocalMinute(value: string): Date | null {
  const d = parseLocalDateTime(value);
  if (!d) return null;
  d.setSeconds(0, 0);
  return d;
}

function toIsoOrEmpty(value: string): string | undefined {
  if (!value?.trim()) return undefined;
  const d = atLocalMinute(value);
  if (!d) throw new Error(`时间格式无效：${value}`);
  return d.toISOString();
}

function formatLocalDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:00`;
}
```

结束时间校验改为用归零后的时间比较：

```ts
          const end = atLocalMinute(value || "");
          const start = atLocalMinute(data.startAt || "");
          if (end && start && end <= start) {
            callback("结束时间必须晚于开始时间");
            return;
          }
```

报名截止校验同样改成 `atLocalMinute`：

```ts
          const deadline = atLocalMinute(value);
          const end = atLocalMinute(data.endAt || "");
          if (deadline && end && deadline > end) {
            callback("报名截止不能晚于结束时间");
            return;
          }
```

空截止时间仍先 `callback()` 并返回，这段保持在比较之前。`buildBody` 继续调用 `toIsoOrEmpty`，不要改字段组合。

设计规格状态行改为：

```md
- **状态：** Implemented
```

并在日期行后增加：

```md
- **实现计划：** [docs/superpowers/plans/2026-12-03-activity-time-minute-precision.md](../plans/2026-12-03-activity-time-minute-precision.md)
```

- [ ] **Step 3: Confirm the picker and formatter**

Run: `rg -n "hide-second|getSeconds|atLocalMinute" apps/mp/src/pages/organizer/create.vue`

Expected: `hide-second` 三处，`atLocalMinute` 出现在 `toIsoOrEmpty` 和两处校验里。无 `getSeconds()`。

`apps/mp` 没有测试脚本。不要为这个页面新增测试运行器。

- [ ] **Step 4: Commit**

```bash
git add apps/mp/src/pages/organizer/create.vue docs/superpowers/specs/2026-12-03-activity-time-minute-precision-design.md
git commit -m "$(cat <<'EOF'
feat: 活动时间选择精确到分

开始、结束和报名截止不再选择秒，提交前把秒和毫秒归零。
EOF
)"
```
