# ADR-0010: 后端基础设施与阶段升级选型

- **状态：** Accepted
- **日期：** 2026-10-18
- **修订：** 2026-10-24 入金（微信 JSAPI 收费报名、结束前退款）与活动结算入账随产品 **P1-3** 开放，见 [ADR-0014](./0014-paid-registration-and-settlement.md)；**发布者提现**仍不在本切片。P1-3 **仍不要求 Redis/MQ**，支付回调与名额幂等靠 Postgres。
- **修订：** 2026-11-05 单机发版可以改为云效 Flow 构建 API 镜像并推送 **ACR（cn-shenzhen，个人版即可）**，ECS 只 pull 后启动。未设置 `API_IMAGE` 时仍在 ECS 上 `up --build`。不引入 Redis / MQ / 多副本。
- **修订：** 2026-11-30 单机公网 TLS 由同一 Compose 内的 **Caddy** 终结，见 [ADR-0018](./0018-caddy-automatic-https.md)。未设置 `CADDY_DOMAIN` 时仍只提供 HTTP。不引入 Redis / MQ / 多副本，不接 CDN 上传 API。
- **修订：** 2026-11-30 同一 Compose 把 Postgres `5432` 只发布到宿主机回环 `127.0.0.1`；Nginx 只读挂载管理后台静态目录并提供 `/admin/`（默认 `/opt/activity/admin-dist`）。不构建 Admin 镜像，不把 `5432` 绑到公网。
- **决策人：** 产品方确认（聊天选型）
- **关联：** [docs/backend-ops-roadmap.md](../backend-ops-roadmap.md)、ADR-0001、`docs/roadmap.md`、PRD 摘要

## 背景

仓库已具备 NestJS + Prisma + PostgreSQL 与活动报名产品路线。需把「稳定运营」评估中的云资源、中间件与演进路径固化为可执行基线，避免各阶段临时选栈。

业务以**活动筹建发布**为主；报名后续可能收费，但产品首期明确免费闭环。

## 决策

1. **起步按 MVP**；架构路径为 **轻量托管 → 生产增强**（先单体可运维，再多副本与中间件）。  
2. **运行时：** Node.js + **NestJS**，代码在 **`apps/api`**（monorepo，不另建 `server/`）。  
3. **云厂商默认阿里云。**  
4. **部署：** 先 **Docker + Caddy + Nginx 单机**；稳定运营升 **容器服务 ≥2 副本跨 AZ**。Caddy 发布 80/443 并在配置了域名后自动签发 TLS（[ADR-0018](./0018-caddy-automatic-https.md)）；Nginx 仍反代 API、负责维护窗，并只读挂载管理后台静态目录提供 `/admin/`（默认 `/opt/activity/admin-dist`，可用 `ADMIN_DIST_DIR` 覆盖）。不构建 Admin 镜像。单机阶段镜像可以在 ECS 上构建，也可以由云效 Flow 构建后推到 ACR 个人版公网 `crpi-zpeirnr1a18s4043.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api`，同地域 ECS 从 VPC 域名 `crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api` 拉取再启动。未配置镜像引用时保持在服务器上构建。  
5. **数据：** **PostgreSQL 单主**（已用 Prisma）；需要时再主从 + PITR。Compose 把 `5432` 发布为 `127.0.0.1:5432:5432`，仅供宿主机或 SSH 隧道；应用容器仍通过服务名 `postgres` 访问。  
6. **MVP 不上 Redis、不上 MQ**；会话用 JWT/DB；异步用进程内。支付/对账阶段再评估引入。  
7. **对象存储：** 阿里云 **OSS + CDN**（业务闭环阶段接入）。  
8. **平台：** **先微信**；抖音 / 小红书按阶段开通（与现有预留一致）。  
9. **能力路线含**用户会话、业务 API、配置下发、OSS、支付订单、订阅消息、异步任务；**P0 仍禁收款**；**P1-3（ADR-0014）** 开放报名侧微信收款、结束前退款与结算入账；提现与 ADR-0014 外收款仍禁止。  
10. **节奏：** 地基 → 业务闭环 → 有交易再上 → 稳定化；细则见 `docs/backend-ops-roadmap.md`。

## 备选方案

| 方案 | 结论 |
| --- | --- |
| Go / Java 重写 API | 否；已选 Nest，与前端同语言 |
| Serverless 纯函数为主 | 否；MVP 用 Docker 单体，函数仅可作后续补充 |
| 腾讯云为主 | 否；确认阿里云 |
| MySQL | 否；确认 PostgreSQL |
| 首期直接上支付 | 否；与 PRD/ADR-0001 冲突，放到阶段 C |
| 独立后端仓 / `server/` | 否；沿用 `apps/api` |

## 后果

- 正面：基础设施与产品 P0/P1/P2 解耦清晰；可按阶段采购云资源。  
- 负面 / 跟进：P1-3 支付以 ADR-0014 为准；Redis/MQ 触发条件在 P2/规模需要时在阶段 C 评审。  
- 文档：`docs/backend-ops-roadmap.md` 为执行手册；`docs/技术栈.md` 同步运维结论行。

## 实现备注

- 涉及目录：`deploy/`（compose / Caddy / Nginx / `.env.example` / `ctl.sh`）、`apps/api/Dockerfile`、手册 `docs/deploy-docker.md`、云效清单 `docs/yunxiao-acr.md`。OSS / 业务 CDN / Sentry 仍属阶段 B 后续切片。**2026-11-30：服务端直传 OSS 已开闸**（`OSS_*` 五项齐配后新上传走 OSS，缺一仍落盘 `uploads/`；见 [设计](../superpowers/specs/2026-11-30-oss-server-upload-design.md)、[计划](../superpowers/plans/2026-11-30-oss-server-upload.md)）；业务 CDN 仍后置。TLS 证书可从 Caddy 数据卷导出，供尚未选定的 CDN 使用（ADR-0018）。**2026-12-03：容器日志改存宿主机 journald，保留 30 天**（见 [设计](../superpowers/specs/2026-12-03-container-log-retention-design.md)、`docs/deploy-docker.md` 第 16 节）。  
- 验收要点：阶段切换时核对 `backend-ops-roadmap.md` §3 表格；未开放阶段不得合并可收款代码。空机器按手册 `compose up` 后 `GET /api/health` 为 200。未设置 `API_IMAGE` 时 `./deploy/ctl.sh release` 仍是 `up -d --build`；设置后为 pull，且 `up` 不带 `--build`。
