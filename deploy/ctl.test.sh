#!/usr/bin/env bash
# 不启动 Docker。只验证 ctl.sh 的 build/pull 选择和将要执行的 compose 参数。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=ctl.sh
source "$ROOT/deploy/ctl.sh"
ORIGINAL_COMPOSE="$(declare -f compose)"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

assert_eq() {
  local got="$1" want="$2" label="$3"
  [[ "$got" == "$want" ]] || fail "$label: got $(printf %q "$got") want $(printf %q "$want")"
}

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
ENV_FILE="$TMP/env"
COMPOSE_LOG="$TMP/compose.log"
PULL_LOG="$TMP/pull.log"

compose() {
  echo "API_PULL_POLICY=${API_PULL_POLICY-<unset>} $*" >>"$COMPOSE_LOG"
}

docker_pull() {
  echo "$*" >>"$PULL_LOG"
}

reset_logs() {
  : >"$COMPOSE_LOG"
  : >"$PULL_LOG"
  unset API_IMAGE || true
  unset CADDY_DOMAIN || true
  unset PUBLIC_PROBE_BASE || true
  unset ADMIN_DIST_DIR || true
  unset ADMIN_DIST_PRODUCTION_DIR || true
  unset NGINX_PUBLIC_DIR || true
  unset NGINX_PUBLIC_PRODUCTION_DIR || true
  DEPLOY_MODE=""
  RESOLVED_API_IMAGE=""
}

write_env() {
  printf '%s\n' "$@" >"$ENV_FILE"
}

expect_die() {
  local label="$1"
  shift
  if ( "$@"); then
    fail "$label: expected failure"
  fi
}

# --- mode selection ---

reset_logs
write_env "API_IMAGE="
resolve_deploy_mode
assert_eq "$DEPLOY_MODE" "build" "empty API_IMAGE in file"

reset_logs
write_env "# comment" "API_IMAGE=" "POSTGRES_PASSWORD=x"
resolve_deploy_mode
assert_eq "$DEPLOY_MODE" "build" "commented file still builds"

reset_logs
write_env 'API_IMAGE=crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:20261105120000'
resolve_deploy_mode
assert_eq "$DEPLOY_MODE" "pull" "file API_IMAGE selects pull"
assert_eq "$RESOLVED_API_IMAGE" "crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:20261105120000" "image from file"

reset_logs
write_env 'export API_IMAGE="crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:from-file"'
resolve_deploy_mode
assert_eq "$RESOLVED_API_IMAGE" "crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:from-file" "strips quotes and export"

reset_logs
write_env 'API_IMAGE=crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:from-file'
API_IMAGE="crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:from-shell"
resolve_deploy_mode
assert_eq "$RESOLVED_API_IMAGE" "crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:from-shell" "shell overrides file"
assert_eq "$DEPLOY_MODE" "pull" "shell image selects pull"

reset_logs
write_env 'API_IMAGE=crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:from-file'
API_IMAGE=""
resolve_deploy_mode
assert_eq "$DEPLOY_MODE" "build" "empty shell API_IMAGE overrides file"

reset_logs
write_env "API_IMAGE="
API_IMAGE="crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:20261105120000"
resolve_deploy_mode --build
assert_eq "$DEPLOY_MODE" "build" "--build forces build"

reset_logs
write_env "POSTGRES_PASSWORD=x"
resolve_deploy_mode
assert_eq "$DEPLOY_MODE" "build" "missing API_IMAGE key"

reset_logs
write_env "API_IMAGE="
expect_die "--pull without image" resolve_deploy_mode --pull

reset_logs
write_env 'API_IMAGE=activity-api:local'
expect_die "image without slash" resolve_deploy_mode

reset_logs
write_env 'API_IMAGE=crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:<tag>'
expect_die "placeholder image" resolve_deploy_mode

reset_logs
write_env "API_IMAGE="
expect_die "both flags" resolve_deploy_mode --pull --build

reset_logs
write_env 'API_IMAGE=crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:20261105120000'
API_IMAGE="not a ref"
expect_die "shell whitespace" resolve_deploy_mode --pull

# --- commands that would be issued ---

reset_logs
write_env "API_IMAGE="
resolve_deploy_mode
apply_stack "$DEPLOY_MODE"
assert_eq "$(cat "$COMPOSE_LOG")" "API_PULL_POLICY=never up -d --build" "build compose args"
[[ ! -s "$PULL_LOG" ]] || fail "build mode must not docker pull"

reset_logs
write_env 'API_IMAGE=crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:20261105120000'
resolve_deploy_mode
apply_stack "$DEPLOY_MODE"
assert_eq "$(sed -n '1p' "$COMPOSE_LOG")" "API_PULL_POLICY=always pull api" "pull compose pull"
assert_eq "$(sed -n '2p' "$COMPOSE_LOG")" "API_PULL_POLICY=never up -d --no-build" "pull compose up"
assert_eq "$(cat "$PULL_LOG")" "crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:20261105120000" "docker pull ref"

# compose file keeps build for the local path and an overridable image/pull policy
grep -q 'image: ${API_IMAGE:-activity-api:local}' "$ROOT/deploy/docker-compose.yml" || fail "compose image default missing"
grep -q 'pull_policy: ${API_PULL_POLICY:-never}' "$ROOT/deploy/docker-compose.yml" || fail "compose pull_policy default missing"
grep -q 'dockerfile: apps/api/Dockerfile' "$ROOT/deploy/docker-compose.yml" || fail "dockerfile path changed"
grep -q '^API_IMAGE=$' "$ROOT/deploy/.env.example" || fail ".env.example must document empty API_IMAGE"
grep -q '^CADDY_DOMAIN=$' "$ROOT/deploy/.env.example" || fail ".env.example must document empty CADDY_DOMAIN"
grep -q 'image: ${CADDY_IMAGE:-caddy:2-alpine}' "$ROOT/deploy/docker-compose.yml" || fail "caddy image default missing"
grep -q '"80:80"' "$ROOT/deploy/docker-compose.yml" || fail "caddy must publish port 80"
grep -q '"443:443"' "$ROOT/deploy/docker-compose.yml" || fail "caddy must publish port 443"
grep -q 'caddy_data:/data' "$ROOT/deploy/docker-compose.yml" || fail "caddy data volume missing"
if [[ "$(grep -c '"80:80"' "$ROOT/deploy/docker-compose.yml")" -ne 1 ]]; then
  fail "port 80 must be published only by caddy"
fi
grep -q '"127.0.0.1:5432:5432"' "$ROOT/deploy/docker-compose.yml" || fail "postgres must publish loopback 5432"
grep -q 'x-logging: &default-logging' "$ROOT/deploy/docker-compose.yml" || fail "compose x-logging anchor missing"
grep -q 'driver: journald' "$ROOT/deploy/docker-compose.yml" || fail "compose logging driver must be journald"
if [[ "$(grep -c 'logging: \*default-logging' "$ROOT/deploy/docker-compose.yml")" -ne 4 ]]; then
  fail "all four services must use *default-logging"
fi
if grep -q '"5432:5432"' "$ROOT/deploy/docker-compose.yml"; then
  fail "postgres must not publish 5432 on all interfaces"
fi
grep -q 'ADMIN_DIST_DIR:-/opt/activity/admin-dist' "$ROOT/deploy/docker-compose.yml" || fail "admin dist default missing"
grep -q '/usr/share/nginx/html/admin:ro' "$ROOT/deploy/docker-compose.yml" || fail "admin dist mount target missing"
grep -q 'location = /admin {' "$ROOT/deploy/nginx/default.conf" || fail "nginx must redirect /admin"
grep -q 'location /admin/ {' "$ROOT/deploy/nginx/default.conf" || fail "nginx must serve /admin/"
grep -q 'alias /usr/share/nginx/html/admin/;' "$ROOT/deploy/nginx/default.conf" || fail "nginx admin alias missing"
grep -q 'try_files $uri $uri/ @admin_spa;' "$ROOT/deploy/nginx/default.conf" || fail "nginx admin fallback missing"
grep -q 'location @admin_spa {' "$ROOT/deploy/nginx/default.conf" || fail "nginx admin named location missing"
grep -q 'rewrite ^ /admin/index.html last;' "$ROOT/deploy/nginx/default.conf" || fail "nginx admin spa rewrite missing"
grep -q '^ADMIN_DIST_DIR=$' "$ROOT/deploy/.env.example" || fail ".env.example must document empty ADMIN_DIST_DIR"
printf '%s\n' "$ORIGINAL_COMPOSE" | grep -q 'resolve_admin_dist' || fail "compose must resolve ADMIN_DIST_DIR"
[[ -f "$ROOT/deploy/admin-dist/.gitkeep" ]] || fail "local admin dist placeholder missing"
grep -q 'NGINX_PUBLIC_DIR:-/opt/activity/nginx-public' "$ROOT/deploy/docker-compose.yml" || fail "nginx public default missing"
grep -q '/usr/share/nginx/html/public:ro' "$ROOT/deploy/docker-compose.yml" || fail "nginx public mount target missing"
grep -Fq 'location ~ ^/[A-Za-z0-9._-]+\.(html|txt)$ {' "$ROOT/deploy/nginx/default.conf" || fail "nginx must serve root verify files"
grep -q 'root /usr/share/nginx/html/public;' "$ROOT/deploy/nginx/default.conf" || fail "nginx public root missing"
grep -q '^NGINX_PUBLIC_DIR=$' "$ROOT/deploy/.env.example" || fail ".env.example must document empty NGINX_PUBLIC_DIR"
printf '%s\n' "$ORIGINAL_COMPOSE" | grep -q 'resolve_nginx_public' || fail "compose must resolve NGINX_PUBLIC_DIR"
[[ -f "$ROOT/deploy/nginx-public/.gitkeep" ]] || fail "local nginx public placeholder missing"

reset_logs
write_env "CADDY_DOMAIN="
unset PUBLIC_PROBE_BASE || true
resolve_public_base
assert_eq "$PUBLIC_BASE" "http://127.0.0.1" "no domain keeps local http probe"
assert_eq "$PROBE_RESOLVE_HOST" "" "no domain does not pin https resolve"

reset_logs
write_env "CADDY_DOMAIN=API.Example.com"
unset PUBLIC_PROBE_BASE || true
resolve_public_base
assert_eq "$PUBLIC_BASE" "https://api.example.com" "domain probes https"
assert_eq "$PROBE_RESOLVE_HOST" "api.example.com" "https probe resolves locally"

reset_logs
write_env "CADDY_DOMAIN=api.example.com"
PUBLIC_PROBE_BASE="http://10.0.0.8"
resolve_public_base
assert_eq "$PUBLIC_BASE" "http://10.0.0.8" "PUBLIC_PROBE_BASE overrides domain"
assert_eq "$PROBE_RESOLVE_HOST" "" "explicit probe base is not rewritten"
unset PUBLIC_PROBE_BASE

reset_logs
write_env "API_IMAGE="
unset CADDY_DOMAIN || true
CADDY_DOMAIN="api.example.com"
resolve_public_base
assert_eq "$PUBLIC_BASE" "https://api.example.com" "shell CADDY_DOMAIN overrides file"
unset CADDY_DOMAIN

if API_IMAGE= bash "$ROOT/deploy/ecs-pull-release.sh"; then
  fail "ecs-pull-release.sh should fail when API_IMAGE is empty"
fi

# --- admin dist mount selection ---

reset_logs
write_env "ADMIN_DIST_DIR="
ADMIN_DIST_DIR="/tmp/custom-admin"
export ADMIN_DIST_PRODUCTION_DIR="$TMP/missing-prod-admin"
resolve_admin_dist
assert_eq "$ADMIN_DIST_DIR" "/tmp/custom-admin" "shell ADMIN_DIST_DIR wins"

reset_logs
write_env "ADMIN_DIST_DIR=/from-file"
ADMIN_DIST_DIR=""
export ADMIN_DIST_PRODUCTION_DIR="$TMP/missing-prod-admin"
resolve_admin_dist
assert_eq "$ADMIN_DIST_DIR" "$ROOT/deploy/admin-dist" "empty shell ignores file and falls back"

reset_logs
write_env 'ADMIN_DIST_DIR=/srv/admin-dist'
export ADMIN_DIST_PRODUCTION_DIR="$TMP/missing-prod-admin"
resolve_admin_dist
assert_eq "$ADMIN_DIST_DIR" "/srv/admin-dist" "env file ADMIN_DIST_DIR"

reset_logs
write_env "API_IMAGE="
mkdir -p "$TMP/prod-admin"
export ADMIN_DIST_PRODUCTION_DIR="$TMP/prod-admin"
resolve_admin_dist
assert_eq "$ADMIN_DIST_DIR" "$TMP/prod-admin" "existing production dir"

reset_logs
write_env "ADMIN_DIST_DIR=./admin-dist"
mkdir -p "$TMP/prod-admin"
export ADMIN_DIST_PRODUCTION_DIR="$TMP/prod-admin"
resolve_admin_dist
assert_eq "$ADMIN_DIST_DIR" "./admin-dist" "explicit relative path wins over production dir"

reset_logs
write_env "ADMIN_DIST_DIR="
export ADMIN_DIST_PRODUCTION_DIR="$TMP/missing-prod-admin"
resolve_admin_dist
assert_eq "$ADMIN_DIST_DIR" "$ROOT/deploy/admin-dist" "missing production dir uses deploy/admin-dist"
[[ -d "$ROOT/deploy/admin-dist" ]] || fail "fallback directory was not created"

# --- nginx public mount selection ---

reset_logs
write_env "NGINX_PUBLIC_DIR="
NGINX_PUBLIC_DIR="/tmp/custom-nginx-public"
export NGINX_PUBLIC_PRODUCTION_DIR="$TMP/missing-prod-nginx-public"
resolve_nginx_public
assert_eq "$NGINX_PUBLIC_DIR" "/tmp/custom-nginx-public" "shell NGINX_PUBLIC_DIR wins"

reset_logs
write_env "NGINX_PUBLIC_DIR=/from-file"
NGINX_PUBLIC_DIR=""
export NGINX_PUBLIC_PRODUCTION_DIR="$TMP/missing-prod-nginx-public"
resolve_nginx_public
assert_eq "$NGINX_PUBLIC_DIR" "$ROOT/deploy/nginx-public" "empty shell ignores file and falls back"

reset_logs
write_env 'NGINX_PUBLIC_DIR=/srv/nginx-public'
export NGINX_PUBLIC_PRODUCTION_DIR="$TMP/missing-prod-nginx-public"
resolve_nginx_public
assert_eq "$NGINX_PUBLIC_DIR" "/srv/nginx-public" "env file NGINX_PUBLIC_DIR"

reset_logs
write_env "API_IMAGE="
mkdir -p "$TMP/prod-nginx-public"
export NGINX_PUBLIC_PRODUCTION_DIR="$TMP/prod-nginx-public"
resolve_nginx_public
assert_eq "$NGINX_PUBLIC_DIR" "$TMP/prod-nginx-public" "existing production dir"

reset_logs
write_env "NGINX_PUBLIC_DIR=./nginx-public"
mkdir -p "$TMP/prod-nginx-public"
export NGINX_PUBLIC_PRODUCTION_DIR="$TMP/prod-nginx-public"
resolve_nginx_public
assert_eq "$NGINX_PUBLIC_DIR" "./nginx-public" "explicit relative path wins over production dir"

reset_logs
write_env "NGINX_PUBLIC_DIR="
export NGINX_PUBLIC_PRODUCTION_DIR="$TMP/missing-prod-nginx-public"
resolve_nginx_public
assert_eq "$NGINX_PUBLIC_DIR" "$ROOT/deploy/nginx-public" "missing production dir uses deploy/nginx-public"
[[ -d "$ROOT/deploy/nginx-public" ]] || fail "nginx public fallback directory was not created"

echo "ctl.test.sh ok"
