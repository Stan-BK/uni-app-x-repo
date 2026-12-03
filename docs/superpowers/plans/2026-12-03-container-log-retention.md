# 容器日志保留（journald）Implementation Plan

> **For agentic workers:** Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 compose 各服务的容器日志写入宿主机 journald，并保留 30 天，容器删除或重建后日志仍可查。

**Architecture:** 在 `deploy/docker-compose.yml` 用 YAML 锚点为 `postgres`、`api`、`nginx`、`caddy` 统一设置 `journald` 日志驱动。宿主机通过 `/var/log/journal` 与 `journald.conf.d` drop-in 实现持久化和 30 天保留。应用代码不变。

**Tech Stack:** Docker Compose（`logging` 配置）、systemd-journald、现有 `deploy/ctl.test.sh` 静态校验。

**Spec:** [2026-12-03-container-log-retention-design.md](../specs/2026-12-03-container-log-retention-design.md)

## Global Constraints

- 日志驱动固定为 `journald`，`tag` 为 `{{.Name}}`。
- 保留时长固定为 `MaxRetentionSec=30day`，`Storage=persistent`。
- 不改应用代码，不改数据卷，不改端口与镜像策略。

---

### Task 1: Compose 日志驱动

**Files:**
- Modify: `deploy/docker-compose.yml`（顶层新增 `x-logging` 锚点；四个服务各加 `logging`）
- Test: `deploy/ctl.test.sh`（新增静态断言）

**Interfaces:**
- Consumes: 无
- Produces: 四个服务 `logging.driver == journald`

- [ ] **Step 1: 在 `deploy/ctl.test.sh` 增加断言（先失败）**

在 `grep -q '"127.0.0.1:5432:5432"' ...` 那一行之后插入：

```bash
grep -q 'driver: journald' "$ROOT/deploy/docker-compose.yml" || fail "compose logging driver must be journald"
grep -q 'x-logging: &default-logging' "$ROOT/deploy/docker-compose.yml" || fail "compose x-logging anchor missing"
if [[ "$(grep -c 'logging: \*default-logging' "$ROOT/deploy/docker-compose.yml")" -ne 4 ]]; then
  fail "all four services must use *default-logging"
fi
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `bash deploy/ctl.test.sh`
Expected: FAIL，输出 `compose logging driver must be journald`

- [ ] **Step 3: 修改 `deploy/docker-compose.yml`**

在文件第一行 `services:` 之前插入：

```yaml
x-logging: &default-logging
  driver: journald
  options:
    tag: "{{.Name}}"

```

然后在四个服务中各加一行 `logging: *default-logging`，位置放在 `restart: unless-stopped` 之前：

- `postgres`：在 `    restart: unless-stopped` 之前（`healthcheck` 块之后）加 `    logging: *default-logging`
- `api`：在 `  api:` 服务的 `    restart: unless-stopped` 之前加 `    logging: *default-logging`
- `nginx`：在 `  nginx:` 服务的 `    restart: unless-stopped` 之前加 `    logging: *default-logging`
- `caddy`：在 `  caddy:` 服务的 `    restart: unless-stopped` 之前加 `    logging: *default-logging`

注意：文件中每个服务的 `restart: unless-stopped` 都有缩进 4 个空格，上面四处都要用 StrReplace 带上服务名上下文区分，不要批量替换。

- [ ] **Step 4: 运行静态测试，确认通过**

Run: `bash deploy/ctl.test.sh`
Expected: PASS（脚本退出码 0）

- [ ] **Step 5: 校验 compose 语法与驱动**

Run: `docker compose -f deploy/docker-compose.yml --env-file deploy/.env.example config | grep -c 'driver: journald'`
Expected: 输出 `4`

若本机没有 Docker daemon，只能执行 `docker compose ... config` 的语法部分；记录结果即可。

---

### Task 2: 文档与 ADR 留痕

**Files:**
- Modify: `docs/deploy-docker.md`（第 7 节「常用命令」与第 9 节「日志」）
- Modify: `docs/adr/0010-backend-ops-stack.md`（「实现备注」段落末尾追加一句）

**Interfaces:**
- Consumes: Task 1 的 journald 配置
- Produces: 宿主机前置步骤与查看方式文档

- [ ] **Step 1: 在 `docs/deploy-docker.md` 第 7 节末尾（`certs` 命令之后、代码块结束前）追加日志查看命令**

把第 7 节代码块内的 `./deploy/ctl.sh certs              # 导出已签发的证书和私钥（需 CADDY_DOMAIN）` 之后追加：

```bash
# 容器日志由宿主机 journald 保存（保留 30 天，见第 16 节）
journalctl CONTAINER_NAME=<容器名> --since "1 hour ago"
```

- [ ] **Step 2: 在 `docs/deploy-docker.md` 文末追加第 16 节**

在文件最后追加：

```markdown

## 16. 容器日志（journald）

Compose 的 `postgres`、`api`、`nginx`、`caddy` 使用 `journald` 日志驱动，日志由宿主机 systemd-journald 保存。容器删除、`down`、重建、服务器重启后日志仍可查。保留 30 天。

### 16.1 宿主机前置（部署前执行一次）

```bash
sudo mkdir -p /var/log/journal
sudo systemd-tmpfiles --create --prefix /var/log/journal
sudo mkdir -p /etc/systemd/journald.conf.d
sudo tee /etc/systemd/journald.conf.d/activity.conf >/dev/null <<'EOF'
[Journal]
Storage=persistent
MaxRetentionSec=30day
EOF
sudo systemctl restart systemd-journald
```

`/var/log/journal` 不存在时 journald 只存内存，重启后丢失。

### 16.2 生效

修改后需要重建容器（维护窗口内执行）：

```bash
./deploy/ctl.sh maintenance on
./deploy/ctl.sh up
./deploy/ctl.sh maintenance off
```

重建前容器里的 `json-file` 历史日志会随旧容器删除而消失，之后的日志由 journald 保留。

### 16.3 查看

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env logs -f api
journalctl CONTAINER_NAME=<容器名> -f
docker ps --format '{{.Names}}'   # 查容器名
```
```

注意：上面这段 markdown 里含嵌套代码块，写入文件时用 Write 工具整体替换文件末尾，或用 StrReplace 在最后一段之后追加；不要因为嵌套 ``` 而破坏结构。

- [ ] **Step 3: 在 `docs/adr/0010-backend-ops-stack.md` 的「实现备注」段落末尾追加一句**

在该段最后（`TLS 证书可从 Caddy 数据卷导出……（ADR-0018）。` 之后）追加：

```
**2026-12-03：容器日志改存宿主机 journald，保留 30 天**（见 [设计](../superpowers/specs/2026-12-03-container-log-retention-design.md)、`docs/deploy-docker.md` 第 16 节）。
```

- [ ] **Step 4: 检查 Markdown 结构**

Run: `grep -n "^## 16\|^### 16" docs/deploy-docker.md`
Expected: 输出 `## 16. 容器日志（journald）` 及 16.1/16.2/16.3 三个小节

---

### Task 3: 回归

- [ ] **Step 1: 跑 deploy 静态测试**

Run: `bash deploy/ctl.test.sh && bash deploy/caddy/render-caddyfile.test.sh`
Expected: 两个脚本都退出码 0

- [ ] **Step 2: 检查 git 改动范围**

Run: `git status --short`
Expected: 仅包含 `deploy/docker-compose.yml`、`deploy/ctl.test.sh`、`docs/deploy-docker.md`、`docs/adr/0010-backend-ops-stack.md`、两份 spec/plan 文档
