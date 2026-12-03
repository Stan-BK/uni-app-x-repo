#!/usr/bin/env bash
# 单机 Docker 栈控制：初次部署 / 发版短停机 / 维护窗 / 日志
# 用法（仓库根或任意目录）：
#   ./deploy/ctl.sh bootstrap|release|up|down|logs|maintenance|health|certs|help
#
# 镜像来源（bootstrap / release / up）：
#   未设置 API_IMAGE：在本机 build（默认，与原先 release 相同）
#   已设置 API_IMAGE，或显式 --pull：compose pull api 后 up -d --no-build
#   显式 --build：即使设置了 API_IMAGE 也在本机构建
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEPLOY="$ROOT/deploy"
COMPOSE_FILE="$DEPLOY/docker-compose.yml"
ENV_FILE="$DEPLOY/.env"
RUNTIME_DIR="$DEPLOY/nginx/runtime"
FLAG_FILE="$RUNTIME_DIR/maintenance.on"
HEALTH_PATH="/api/health"
WAIT_TIMEOUT_SEC="${WAIT_TIMEOUT_SEC:-300}"
WAIT_INTERVAL_SEC="${WAIT_INTERVAL_SEC:-5}"

compose() {
  resolve_admin_dist
  resolve_nginx_public
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"
}

# compose pull 在服务同时写了 build 时，失败也可能退出 0。用 docker pull 的退出码确认镜像已取回。
docker_pull() {
  docker pull "$@"
}

die() {
  echo "error: $*" >&2
  exit 1
}

require_env() {
  [[ -f "$ENV_FILE" ]] || die "缺少 $ENV_FILE。先执行: cp deploy/.env.example deploy/.env 并填写密钥"
}

trim() {
  local s="$1"
  s="${s#"${s%%[![:space:]]*}"}"
  s="${s%"${s##*[![:space:]]}"}"
  printf '%s' "$s"
}

# 读 deploy/.env 里某个键的最后一次赋值。不 source，避免把密钥当脚本执行。
env_file_value() {
  local key="$1" line val found=""
  [[ -f "$ENV_FILE" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    line="$(trim "$line")"
    [[ -z "$line" || "$line" == \#* ]] && continue
    if [[ "$line" == export\ * ]]; then
      line="$(trim "${line#export }")"
    fi
    if [[ "$line" == "$key="* ]]; then
      val="${line#"$key="}"
      if [[ "$val" == \"*\" && "$val" == *\" ]]; then
        val="${val:1:${#val}-2}"
      elif [[ "$val" == \'*\' && "$val" == *\' ]]; then
        val="${val:1:${#val}-2}"
      fi
      found="$val"
    fi
  done < "$ENV_FILE"
  printf '%s' "$found"
}

# 选出 Nginx 只读挂载的管理后台目录，并导出 ADMIN_DIST_DIR。
# 优先级：当前 shell > deploy/.env > 已存在的 /opt/activity/admin-dist > 仓库内 deploy/admin-dist。
# 最后一档只在本机没有生产目录时使用，避免 Compose 按默认值去创建 /opt/activity。
resolve_admin_dist() {
  local value="" prod="${ADMIN_DIST_PRODUCTION_DIR:-/opt/activity/admin-dist}"
  if [[ -v ADMIN_DIST_DIR ]]; then
    value="$(trim "$ADMIN_DIST_DIR")"
  else
    value="$(trim "$(env_file_value ADMIN_DIST_DIR)")"
  fi
  if [[ -n "$value" ]]; then
    export ADMIN_DIST_DIR="$value"
    return 0
  fi
  if [[ -d "$prod" ]]; then
    export ADMIN_DIST_DIR="$prod"
    return 0
  fi
  value="$DEPLOY/admin-dist"
  mkdir -p "$value"
  echo "ADMIN_DIST_DIR 未设置，且 ${prod} 不存在，改挂 ${value}" >&2
  export ADMIN_DIST_DIR="$value"
}

# 选出 Nginx 只读挂载的根路径校验目录，并导出 NGINX_PUBLIC_DIR。
# 优先级：当前 shell > deploy/.env > 已存在的 /opt/activity/nginx-public > 仓库内 deploy/nginx-public。
# 最后一档只在本机没有生产目录时使用，避免 Compose 按默认值去创建 /opt/activity。
resolve_nginx_public() {
  local value="" prod="${NGINX_PUBLIC_PRODUCTION_DIR:-/opt/activity/nginx-public}"
  if [[ -v NGINX_PUBLIC_DIR ]]; then
    value="$(trim "$NGINX_PUBLIC_DIR")"
  else
    value="$(trim "$(env_file_value NGINX_PUBLIC_DIR)")"
  fi
  if [[ -n "$value" ]]; then
    export NGINX_PUBLIC_DIR="$value"
    return 0
  fi
  if [[ -d "$prod" ]]; then
    export NGINX_PUBLIC_DIR="$prod"
    return 0
  fi
  value="$DEPLOY/nginx-public"
  mkdir -p "$value"
  echo "NGINX_PUBLIC_DIR 未设置，且 ${prod} 不存在，改挂 ${value}" >&2
  export NGINX_PUBLIC_DIR="$value"
}

# 设置 DEPLOY_MODE=build|pull 与 RESOLVED_API_IMAGE。
# 优先级：--build / --pull > 当前 shell 的 API_IMAGE > deploy/.env 的 API_IMAGE > 本机构建。
resolve_deploy_mode() {
  local flag_pull=0 flag_build=0 arg
  for arg in "$@"; do
    case "$arg" in
      --pull) flag_pull=1 ;;
      --build) flag_build=1 ;;
      *) die "未知参数: $arg（可用 --pull 或 --build）" ;;
    esac
  done
  if (( flag_pull && flag_build )); then
    die "--pull 与 --build 不能同时使用"
  fi

  if [[ -v API_IMAGE ]]; then
    RESOLVED_API_IMAGE="$(trim "$API_IMAGE")"
  else
    RESOLVED_API_IMAGE="$(trim "$(env_file_value API_IMAGE)")"
  fi

  if (( flag_build )); then
    DEPLOY_MODE=build
  elif (( flag_pull )); then
    DEPLOY_MODE=pull
  elif [[ -n "$RESOLVED_API_IMAGE" ]]; then
    DEPLOY_MODE=pull
  else
    DEPLOY_MODE=build
  fi

  if [[ "$DEPLOY_MODE" == "pull" ]]; then
    [[ -n "$RESOLVED_API_IMAGE" ]] || die "pull 模式需要 API_IMAGE。示例: crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:<tag>"
    [[ "$RESOLVED_API_IMAGE" == */* ]] || die "API_IMAGE 应为带仓库路径的镜像引用（含 /），当前: $RESOLVED_API_IMAGE"
    [[ "$RESOLVED_API_IMAGE" != *"<"* && "$RESOLVED_API_IMAGE" != *">"* && "$RESOLVED_API_IMAGE" != *" "* && "$RESOLVED_API_IMAGE" != *$'\t'* ]] || die "API_IMAGE 仍是占位符或含空白。请换成真实标签，例如 crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:20261105120000"
    if [[ "$RESOLVED_API_IMAGE" != *:* ]]; then
      echo "警告: API_IMAGE 没有标签，Docker 会按 latest 拉取。发版建议使用云效 DATETIME 标签。" >&2
    fi
  fi
}

apply_stack() {
  local mode="$1"
  if [[ "$mode" == "pull" ]]; then
    echo "镜像: ${RESOLVED_API_IMAGE}"
    # always：即使本地已有同名标签也向仓库核对。不要用默认 never，否则 pull 会被跳过。
    API_PULL_POLICY=always compose pull api
    echo "docker pull ${RESOLVED_API_IMAGE}"
    docker_pull "$RESOLVED_API_IMAGE"
    API_PULL_POLICY=never compose up -d --no-build
  else
    # never：不要尝试从 Docker Hub 拉取本地标签 activity-api:local。--build 仍会重新构建。
    API_PULL_POLICY=never compose up -d --build
  fi
}

ensure_runtime_dir() {
  mkdir -p "$RUNTIME_DIR"
}

nginx_running() {
  compose ps --status running --services 2>/dev/null | grep -qx nginx
}

reload_nginx() {
  if nginx_running; then
    compose exec -T nginx nginx -s reload
    echo "nginx reloaded"
  else
    echo "nginx 未运行，跳过 reload（下次启动会读当前维护开关）"
  fi
}

maintenance_on() {
  ensure_runtime_dir
  touch "$FLAG_FILE"
  reload_nginx
  echo "maintenance: ON（对外 /api/* → 503 MAINTENANCE）"
}

maintenance_off() {
  ensure_runtime_dir
  rm -f "$FLAG_FILE"
  reload_nginx
  echo "maintenance: OFF"
}

maintenance_status() {
  if [[ -f "$FLAG_FILE" ]]; then
    echo "maintenance: ON ($FLAG_FILE)"
  else
    echo "maintenance: OFF"
  fi
}

api_container_id() {
  compose ps -q api 2>/dev/null || true
}

api_health_status() {
  local id
  id="$(api_container_id)"
  [[ -n "$id" ]] || { echo "missing"; return; }
  docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || echo "unknown"
}

wait_api_healthy() {
  local elapsed=0 status
  echo "等待 api 容器健康（超时 ${WAIT_TIMEOUT_SEC}s）…"
  while (( elapsed < WAIT_TIMEOUT_SEC )); do
    status="$(api_health_status)"
    if [[ "$status" == "healthy" ]]; then
      echo "api: healthy"
      return 0
    fi
    echo "  api=$status  (${elapsed}s)"
    sleep "$WAIT_INTERVAL_SEC"
    elapsed=$((elapsed + WAIT_INTERVAL_SEC))
  done
  die "等待 api 健康超时。查看: ./deploy/ctl.sh logs api"
}

# 未设置 PUBLIC_PROBE_BASE 时：
#   无域名 → http://127.0.0.1
#   有 CADDY_DOMAIN → https://<域名>，并用 --resolve 打到本机 443（不依赖 NAT 回环）
resolve_public_base() {
  local domain=""
  PROBE_RESOLVE_HOST=""
  if [[ -n "${PUBLIC_PROBE_BASE:-}" ]]; then
    PUBLIC_BASE="$PUBLIC_PROBE_BASE"
    return
  fi
  if [[ -v CADDY_DOMAIN ]]; then
    domain="$(trim "$CADDY_DOMAIN")"
  else
    domain="$(trim "$(env_file_value CADDY_DOMAIN)")"
  fi
  domain="$(printf '%s' "$domain" | tr '[:upper:]' '[:lower:]')"
  if [[ -n "$domain" ]]; then
    PUBLIC_BASE="https://${domain}"
    PROBE_RESOLVE_HOST="$domain"
  else
    PUBLIC_BASE="http://127.0.0.1"
  fi
}

probe_public_once() {
  local url="$1"
  local body code
  local -a curl_args
  curl_args=(-sS --max-time 10)
  if [[ -n "${PROBE_RESOLVE_HOST:-}" ]]; then
    curl_args+=(--resolve "${PROBE_RESOLVE_HOST}:443:127.0.0.1")
  fi
  body="$(curl "${curl_args[@]}" -w '\n%{http_code}' "$url" 2>/dev/null || true)"
  if [[ -z "$body" ]]; then
    echo "public $url: unreachable"
    return 1
  fi
  code="$(echo "$body" | tail -n1)"
  body="$(echo "$body" | sed '$d')"
  echo "public $url → HTTP $code"
  echo "$body"
  [[ "$code" == "200" ]]
}

# 配了域名时证书可能还在签发，bootstrap / release 会重试到 WAIT_TIMEOUT_SEC。
probe_public() {
  resolve_public_base
  local url="${PUBLIC_BASE}${HEALTH_PATH}"
  local elapsed=0
  if probe_public_once "$url"; then
    return 0
  fi
  if [[ -z "${PROBE_RESOLVE_HOST:-}" ]]; then
    return 1
  fi
  while (( elapsed < WAIT_TIMEOUT_SEC )); do
    echo "  HTTPS 探活未通过（证书可能仍在签发），${WAIT_INTERVAL_SEC}s 后重试…"
    sleep "$WAIT_INTERVAL_SEC"
    elapsed=$((elapsed + WAIT_INTERVAL_SEC))
    if probe_public_once "$url"; then
      return 0
    fi
  done
  return 1
}

cmd_bootstrap() {
  require_env
  ensure_runtime_dir
  resolve_deploy_mode "$@"
  maintenance_off
  if [[ "$DEPLOY_MODE" == "pull" ]]; then
    echo "bootstrap: 拉取并启动…"
  else
    echo "bootstrap: 构建并启动…"
  fi
  apply_stack "$DEPLOY_MODE"
  wait_api_healthy
  echo "探活（公网）…"
  if probe_public; then
    echo "bootstrap 完成"
  else
    die "公网探活失败。未设域名时检查 http://127.0.0.1 与端口 80；设置了 CADDY_DOMAIN 时检查 DNS 是否指向本机、80/443 是否放行，以及 ./deploy/ctl.sh logs caddy"
  fi
}

cmd_release() {
  require_env
  ensure_runtime_dir
  resolve_deploy_mode "$@"
  echo "release: 打开维护窗…"
  maintenance_on
  if [[ "$DEPLOY_MODE" == "pull" ]]; then
    echo "release: 拉取镜像并滚动替换…"
  else
    echo "release: 构建并滚动替换…"
  fi
  apply_stack "$DEPLOY_MODE"
  wait_api_healthy
  echo "release: 关闭维护窗…"
  maintenance_off
  echo "探活（公网）…"
  if probe_public; then
    echo "release 完成"
  else
    echo "警告: 公网探活未通过；维护窗已关。请检查 logs / health" >&2
    exit 1
  fi
}

cmd_up() {
  require_env
  ensure_runtime_dir
  resolve_deploy_mode "$@"
  apply_stack "$DEPLOY_MODE"
  echo "up 完成（未切换维护窗；当前 $(maintenance_status)）"
}

cmd_down() {
  require_env
  compose down
  echo "down 完成（volume 保留）"
}

cmd_logs() {
  require_env
  if [[ $# -eq 0 ]]; then
    compose logs -f --tail=200
  else
    compose logs -f --tail=200 "$@"
  fi
}

cmd_maintenance() {
  require_env
  ensure_runtime_dir
  local sub="${1:-status}"
  case "$sub" in
    on) maintenance_on ;;
    off) maintenance_off ;;
    status) maintenance_status ;;
    *) die "maintenance 子命令: on|off|status" ;;
  esac
}

cmd_health() {
  require_env
  maintenance_status
  resolve_public_base
  if [[ -n "${PUBLIC_PROBE_BASE:-}" ]]; then
    echo "probe: ${PUBLIC_BASE}（PUBLIC_PROBE_BASE）"
  elif [[ -n "${PROBE_RESOLVE_HOST:-}" ]]; then
    echo "caddy: HTTPS ${PROBE_RESOLVE_HOST}（探活经 127.0.0.1:443，校验证书名）"
  else
    echo "caddy: HTTP only（未设置 CADDY_DOMAIN）"
  fi
  echo "compose:"
  compose ps
  echo "api inspect: $(api_health_status)"
  echo "---"
  if [[ -f "$FLAG_FILE" ]]; then
    echo "维护中：预期公网 /api/health 为 503"
  fi
  probe_public_once "${PUBLIC_BASE}${HEALTH_PATH}" || true
}

cmd_certs() {
  require_env
  local domain ca_value tmp dest pair cert key
  if [[ -v CADDY_DOMAIN ]]; then
    domain="$(trim "$CADDY_DOMAIN")"
  else
    domain="$(trim "$(env_file_value CADDY_DOMAIN)")"
  fi
  domain="$(printf '%s' "$domain" | tr '[:upper:]' '[:lower:]')"
  [[ -n "$domain" ]] || die "未设置 CADDY_DOMAIN。留空时 Caddy 只提供 HTTP，没有可导出的证书。"

  if [[ -v CADDY_ACME_EMAIL ]]; then
    CADDY_ACME_EMAIL="$(trim "$CADDY_ACME_EMAIL")"
  else
    CADDY_ACME_EMAIL="$(trim "$(env_file_value CADDY_ACME_EMAIL)")"
  fi
  export CADDY_ACME_EMAIL
  if [[ -v CADDY_ACME_CA ]]; then
    ca_value="$(trim "$CADDY_ACME_CA")"
  else
    ca_value="$(trim "$(env_file_value CADDY_ACME_CA)")"
  fi
  CADDY_DOMAIN="$domain" CADDY_ACME_CA="$ca_value" \
    "$DEPLOY/caddy/render-caddyfile.sh" >/dev/null

  if ! compose ps --status running --services 2>/dev/null | grep -qx caddy; then
    die "caddy 未运行。先 ./deploy/ctl.sh up，并确认域名已解析到本机、80/443 已放行。"
  fi

  tmp="$(mktemp -d)"
  dest="$DEPLOY/caddy/export/$domain"
  if ! compose exec -T caddy tar -C /data/caddy/certificates -cf - . | tar -C "$tmp" -xf -; then
    rm -rf "$tmp"
    die "读取 Caddy 证书目录失败。证书可能还没签发。查看: ./deploy/ctl.sh logs caddy"
  fi
  if ! pair="$("$DEPLOY/caddy/select-cert.sh" "$tmp" "$domain")"; then
    rm -rf "$tmp"
    exit 1
  fi
  cert="$(printf '%s\n' "$pair" | sed -n '1p')"
  key="$(printf '%s\n' "$pair" | sed -n '2p')"
  mkdir -p "$dest"
  install -m 644 "$cert" "$dest/fullchain.crt"
  install -m 600 "$key" "$dest/privkey.key"
  rm -rf "$tmp"

  echo "certificate: $dest/fullchain.crt"
  echo "private key: $dest/privkey.key"
  echo "容器内数据卷: /data/caddy/certificates/<issuer>/${domain}/${domain}.crt 与同名 .key（卷 caddy_data，挂载在 /data）"
  cat <<'EOF'
Let's Encrypt（以及 Caddy 改用的同类 ACME CA）签发的证书大约 90 天过期。
Caddy 会在 HTTP-01 仍能到达这台机器时自动续期，并覆盖数据卷里的同一路径。
CDN 上的副本不会跟着更新。续期后重新执行 ./deploy/ctl.sh certs，把新的 fullchain.crt 和 privkey.key 再上传到 CDN。
EOF
  if [[ "$ca_value" == *staging* ]]; then
    echo "警告: 当前 CADDY_ACME_CA 含 staging，导出的证书不受浏览器信任，不要上传到生产 CDN。" >&2
  fi
}

cmd_help() {
  cat <<'EOF'
用法: ./deploy/ctl.sh <命令> [参数]

命令:
  bootstrap [--pull|--build]  初次部署：确保维护关 → 构建或拉取 → 等健康 → 公网探活
  release [--pull|--build]    发版短停机：维护开 → 构建或拉取 → 等健康 → 维护关 → 探活
  up [--pull|--build]         仅启动，不切换维护窗（本地调试）
  down                        停栈，保留 volume
  logs [服务…]                跟踪日志（默认全部；可 api|nginx|caddy|postgres）
  maintenance                 on|off|status
  health                      维护状态 + compose ps + 公网探活
  certs                       把已签发的证书和私钥复制到 deploy/caddy/export/<域名>/
  help                        显示本说明

镜像模式（bootstrap / release / up）:
  默认（未设置 API_IMAGE）  本机 build：up -d --build。与原先发版相同。
  API_IMAGE=<仓库引用>      pull：compose pull api → docker pull → up -d --no-build
  --pull                    强制 pull；未设置 API_IMAGE 时失败（不会退回本机构建）
  --build                   强制本机构建，即使 .env 里写了 API_IMAGE

API_IMAGE 例（ECS 拉取用 VPC 域名）:
  crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:20261105120000
  当前 shell 中的 API_IMAGE 优先于 deploy/.env。生产流水线请带 --pull，
  或用 ./deploy/ecs-pull-release.sh。ECS 需事先
  docker login --username=stan_bk crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com
  云效推送用公网域名。详见 docs/yunxiao-acr.md。

环境变量（可选）:
  API_IMAGE           预构建镜像引用。空则本机构建
  CADDY_DOMAIN        公网域名。空则只提供 HTTP；设置后自动 HTTPS
  CADDY_ACME_EMAIL    Let's Encrypt 账户邮箱（可选）
  CADDY_ACME_CA       ACME 目录。空则 Let's Encrypt 生产环境
  ADMIN_DIST_DIR      管理后台静态目录。空则：生产目录存在时用 /opt/activity/admin-dist，否则用 deploy/admin-dist
  NGINX_PUBLIC_DIR    根路径校验文件目录。空则：生产目录存在时用 /opt/activity/nginx-public，否则用 deploy/nginx-public
  PUBLIC_PROBE_BASE   探活根。未设置时：无域名用 http://127.0.0.1，有域名用 https://<域名>
  WAIT_TIMEOUT_SEC    等 api healthy / HTTPS 证书的超时秒数（默认 300）
  WAIT_INTERVAL_SEC   轮询间隔（默认 5）

维护窗语义:
  touch deploy/nginx/runtime/maintenance.on 后，Nginx 对 /api/*（含 health）
  返回 503 {"code":"MAINTENANCE",...}。就绪判定只看容器 HEALTHCHECK。
  发版结束关闭维护窗时会 reload Nginx，从而重新解析 api 容器地址。
EOF
}

main() {
  local cmd="${1:-help}"
  shift || true
  case "$cmd" in
    bootstrap) cmd_bootstrap "$@" ;;
    release) cmd_release "$@" ;;
    up) cmd_up "$@" ;;
    down) cmd_down "$@" ;;
    logs) cmd_logs "$@" ;;
    maintenance) cmd_maintenance "$@" ;;
    health) cmd_health "$@" ;;
    certs) cmd_certs "$@" ;;
    help|-h|--help) cmd_help ;;
    *) die "未知命令: $cmd（./deploy/ctl.sh help）" ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
