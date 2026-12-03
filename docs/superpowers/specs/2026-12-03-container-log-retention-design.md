# 容器日志保留（宿主机 journald）

- **日期：** 2026-12-03
- **状态：** Draft（待用户审阅）
- **关联：** [ADR-0010](../../adr/0010-backend-ops-stack.md)（阶段 A 观测：结构化日志）、[backend-ops-roadmap.md](../../backend-ops-roadmap.md) §3 阶段 A/B
- **范围：** 只改 `deploy/docker-compose.yml`、`docs/deploy-docker.md`，不改应用代码，不改数据卷。

## 1. 问题

`deploy/docker-compose.yml` 中 `api`、`nginx`、`caddy`、`postgres` 使用 Docker 默认 `json-file` 日志驱动，无轮转配置。日志文件位于容器目录内，以下操作会丢失日志：

- `./deploy/ctl.sh down` / `docker compose down`（删除容器）
- `./deploy/ctl.sh release`、`up --build`，或镜像/配置变化导致的容器重建

服务器重启与 `docker restart` 不丢日志。业务要求是日志在容器删除、重建后仍可查询。

## 2. 已确认决策

| 项 | 结论 |
| --- | --- |
| 存储位置 | 宿主机 systemd-journald（Docker `journald` 日志驱动） |
| 保留时长 | 30 天（`MaxRetentionSec=30day`） |
| 应用改动 | 无。API 仍只写 stdout/stderr |
| 放弃的方案 | 日志文件 + sidecar 轮转（多一个组件）；阿里云 SLS（需先更新 ADR-0010，且有费用） |

## 3. 设计

### 3.1 Compose

在 `docker-compose.yml` 顶部定义 YAML 锚点，四个服务统一引用：

```yaml
x-logging: &default-logging
  driver: journald
  options:
    tag: "{{.Name}}"

services:
  postgres:
    logging: *default-logging
  api:
    logging: *default-logging
  nginx:
    logging: *default-logging
  caddy:
    logging: *default-logging
```

`tag` 让 `journalctl` 可按容器名过滤，例如 `journalctl CONTAINER_NAME=<容器名>`（用 `docker ps --format '{{.Names}}'` 查看实际名称）。

### 3.2 宿主机

journald 持久化依赖 `/var/log/journal` 目录存在。部署前检查：

```bash
sudo mkdir -p /var/log/journal
sudo systemd-tmpfiles --create --prefix /var/log/journal
```

在 `/etc/systemd/journald.conf.d/activity.conf`（drop-in，不改主配置文件）设置：

```ini
[Journal]
Storage=persistent
MaxRetentionSec=30day
```

然后 `sudo systemctl restart systemd-journald`。`MaxRetentionSec` 作用于所有 journald 日志，不只是容器日志，这是可接受的。

### 3.3 生效方式

已有容器仍用 `json-file`。修改后需要重建四个容器，`docker compose up -d` 会对配置变化的服务执行重建。重建后，旧容器里的 `json-file` 历史日志随旧容器删除而消失，这是一次性代价。之后的日志由 journald 保留。

重建会造成短暂中断，应放在维护窗口内执行（`./deploy/ctl.sh maintenance on`，完成后 `off`）。Postgres 数据卷不变。

### 3.4 查看方式

- `docker compose -f deploy/docker-compose.yml --env-file deploy/.env logs -f api` 仍可用（Docker 对 journald 驱动支持读取）。
- `journalctl -u docker` 不包含容器日志，容器日志需用 `CONTAINER_NAME` 或 `-t` 过滤。
- `ctl.sh logs` 行为不变。

## 4. 错误处理与风险

- **`/var/log/journal` 不存在：** journald 退化为内存日志，重启丢失。部署前检查步骤必须执行，并在验证中确认目录存在。
- **journald 不可用（极少见）：** Docker 容器启动会失败。这比静默丢日志更容易发现，部署后必须执行第 5 节的验证。
- **磁盘占用：** 按时间保留 30 天。ECS 磁盘容量需要在部署前确认，`SystemMaxUse` 可作为兜底上限（未设置时 journald 默认为文件系统的 10%）。
- **历史日志：** 切换前的 `json-file` 日志不迁移。

## 5. 验证

1. `docker compose -f deploy/docker-compose.yml --env-file deploy/.env config` 通过，且四个服务都有 `driver: journald`。
2. `ls /var/log/journal` 存在；`journalctl --header | grep -i 'file path'` 显示的路径位于 `/var/log/journal` 下（即持久化生效）。
3. 重建后，`docker compose ... logs api` 有输出。
4. `docker compose ... down` 后再 `up -d`，`journalctl CONTAINER_NAME=<api 容器名>` 仍能看到删除前的记录。
5. `sudo reboot` 后，`journalctl` 仍能看到重启前的记录。

## 6. 文档与 ADR

- `docs/deploy-docker.md`：第 7 节「常用命令」与第 9 节「日志」补充 journald 查看方式和宿主机前置步骤。
- `docs/adr/0010-backend-ops-stack.md`：追加一行说明「阶段 A 容器日志存宿主机 journald，保留 30 天」。这是基础设施选型，按仓库规则留痕。
- `docs/backend-ops-roadmap.md` 阶段 A「观测」标准不变。

## 7. 未决项

- 无。保留时长和存储方式已由用户确认。
