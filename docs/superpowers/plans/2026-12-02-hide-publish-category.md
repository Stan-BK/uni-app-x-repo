# 暂时隐藏发布时的分类选项 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 创建活动时不再展示分类选择，保存和发布仍固定提交「观赛」。

**Architecture:** 只改小程序创建页。去掉分类表单项、选项和前端必填校验，`buildBody` 写死 `category: "观赛"`。服务端发布校验、分类枚举、组织者详情展示都不动。

**Tech Stack:** uni-app Vue 3（`apps/mp`）。`apps/mp` 没有测试脚本，用检索核对。

**依据：** [设计规格](../specs/2026-12-02-hide-publish-category-design.md)。

## Global Constraints

- 创建页去掉「分类」表单项和「请选择分类」校验。
- 保存草稿和发布都固定提交 `观赛`。
- 页面内写死 `"观赛"`，不从 `packages/shared` 引入 `ActivityCategory`。
- 服务端发布仍要求分类非空且在可选列表中，不改接口、枚举、数据库和 ADR。
- 组织者活动详情仍显示分类。
- 再次保存已有活动时也提交 `观赛`。
- 命令均在仓库根目录执行。实现时如果当前目录是 worktree，就在该 worktree 根目录执行，不要改主检出里的另一份文件。

---

## 文件结构

| 文件 | 动作 | 职责 |
| --- | --- | --- |
| `apps/mp/src/pages/organizer/create.vue` | 改 | 去掉分类选择；提交固定分类 |
| `docs/superpowers/specs/2026-12-02-hide-publish-category-design.md` | 改 | 实现后把状态改为 Implemented |

---

### Task 1: 创建页去掉分类选择

**Files:**
- Modify: `apps/mp/src/pages/organizer/create.vue:73-80,316,329,449-451,561,584`
- Modify: `docs/superpowers/specs/2026-12-02-hide-publish-category-design.md`（状态行）

**Interfaces:**
- Consumes: 现有 `buildBody(): UpsertBody`，其中 `category: string` 仍必填。
- Produces: `buildBody().category` 恒为 `"观赛"`。不新增导出。

- [ ] **Step 1: Confirm the category control is still present**

Run: `rg -n "请选择分类|categoryOptions|form.category" apps/mp/src/pages/organizer/create.vue`

Expected: 命中表单项 placeholder「请选择分类」、`categoryOptions`、`v-model="form.category"`、`form.category.trim()` 和 `form.category =`。

- [ ] **Step 2: Remove the control and submit a fixed category**

删除标题和地点之间的分类表单项：

```vue
        <uni-forms-item name="category" label="分类" required>
          <uni-data-select
            v-model="form.category"
            :localdata="categoryOptions"
            placeholder="请选择分类"
            :clear="true"
          />
        </uni-forms-item>
```

删除：

```ts
/** 与 packages/shared ActivityCategory 同步；页面内写死避免 vendor 增量缓存旧枚举 */
const categoryOptions = [{ text: "观赛", value: "观赛" }];
```

从 `form` 删除 `category: ""`。

从 `rules` 删除：

```ts
  category: {
    rules: [{ required: true, errorMessage: "请选择分类" }],
  },
```

`buildBody` 改为：

```ts
    category: "观赛",
```

不要从 `@activity/shared` 导入。注释不必加回 `categoryOptions` 那段说明。

`fillForm` 删除：

```ts
  form.category = a.category ?? "";
```

`FIELD_LABELS` 里的 `category: "分类"` 保留。服务端若仍返回缺分类，页面还能把字段名翻成「分类」。

把设计规格状态行改为：

```md
- **状态：** Implemented
```

- [ ] **Step 3: Confirm the control is gone and the fixed value remains**

Run: `rg -n "请选择分类|categoryOptions|form.category" apps/mp/src/pages/organizer/create.vue`

Expected: 无匹配。

Run: `rg -n "category: \"观赛\"|category: \"分类\"" apps/mp/src/pages/organizer/create.vue`

Expected: `buildBody` 一处 `"观赛"`，`FIELD_LABELS` 一处 `"分类"`。

- [ ] **Step 4: Commit**

```bash
git add apps/mp/src/pages/organizer/create.vue docs/superpowers/specs/2026-12-02-hide-publish-category-design.md
git commit -m "$(cat <<'EOF'
feat: 发布活动时暂时不展示分类

创建页不再要求选择分类，保存时固定提交观赛。

EOF
)"
```
