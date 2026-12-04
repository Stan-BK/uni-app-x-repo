# Architecture Decision Records

本目录记录影响架构、数据一致性、权限与跨端行为的决策。

## 流程

1. 从 [0000-template.md](./0000-template.md) 复制新建 `NNNN-slug.md`  
2. 状态先 `Proposed`，评审后改为 `Accepted`  
3. 实现完成后改为 `Implemented`，并补充 Consequences  
4. 在 [roadmap.md](../roadmap.md) 对应阶段勾选  

## 索引

| ADR | 标题 | 状态 |
| --- | --- | --- |
| [0001](./0001-monorepo-and-tech-stack.md) | Monorepo 与全栈技术基线 | Accepted |
| [0002](./0002-doc-driven-ai-workflow.md) | 文档与 ADR 驱动的 AI 开发流程 | Accepted |
| [0003](./0003-identity-and-organizer.md) | 多端身份与 Organizer 模型 | Superseded（发布权见 0011） |
| [0004](./0004-admin-rbac.md) | 管理后台 RBAC | Implemented |
| [0005](./0005-activity-lifecycle-and-model.md) | 活动生命周期与数据模型 | Implemented |
| [0006](./0006-activity-discovery-and-public-visibility.md) | 活动发现与公开展示规则 | Implemented |
| [0007](./0007-registration-idempotency-and-capacity.md) | 报名幂等与名额并发 | Implemented |
| [0008](./0008-operational-governance-audit-logs.md) | 运营治理（发布权冻结、下架与审计） | Implemented |
| [0009](./0009-e2e-acceptance-and-observability.md) | 联调、验收与观测基线 | Implemented |
| [0010](./0010-backend-ops-stack.md) | 后端基础设施与阶段升级选型 | Accepted |
| [0011](./0011-default-publish-permission.md) | 用户默认可发布（取消 Organizer） | Implemented |
| [0012](./0012-user-profile-display.md) | 用户展示资料（昵称 / 头像）可自助更新 | Implemented |
| [0013](./0013-registration-contact-prefill.md) | 报名联系人资料与表单预填 | Implemented |
| [0014](./0014-paid-registration-and-settlement.md) | 收费报名支付与结算入账 | Implemented |
| [0015](./0015-subscribe-message.md) | 报名成功与活动开始订阅消息 | Implemented |
| [0016](./0016-community-feed.md) | 社区动态（Feed / 互动 / 站内通知） | Implemented |
| [0017](./0017-activity-check-in.md) | 活动签到（确认到场） | Implemented |
| [0018](./0018-caddy-automatic-https.md) | 单机 Caddy 自动 HTTPS，证书可导出 | Implemented |
| [0019](./0019-activity-closing-state.md) | 活动关单中间态（退款中 `closing`） | Implemented |
| [0020](./0020-publisher-withdrawal.md) | 发布者提现（微信商家转账） | Implemented |
| [0021](./0021-drop-registration-name.md) | 报名不再收集姓名 | Implemented |
| [0022](./0022-weixin-phone-number.md) | 微信获取手机号 | Implemented |
| [0023](./0023-withdrawal-fee-and-settlement-fee-removal.md) | 取消结算抽成，提现按千分之六收取手续费 | Implemented |
| [0024](./0024-withdrawal-user-cancel-confirm.md) | 发布者撤销待确认收款的提现 | Implemented |

状态说明：`Proposed` → `Accepted` → `Implemented`；废弃用 `Superseded` / `Rejected`。
