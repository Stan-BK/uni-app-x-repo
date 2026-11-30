#!/usr/bin/env bash
# 不启动 Docker。只验证 Caddyfile 渲染。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
RENDER="$ROOT/deploy/caddy/render-caddyfile.sh"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

render() {
  env -u CADDY_DOMAIN -u CADDY_ACME_EMAIL -u CADDY_ACME_CA \
    CADDY_DOMAIN="${1-}" \
    CADDY_ACME_EMAIL="${2-}" \
    CADDY_ACME_CA="${3-}" \
    "$RENDER"
}

expect_fail() {
  local label="$1"
  shift
  if "$@" >/dev/null 2>"$ERR"; then
    fail "$label: expected failure"
  fi
}

ERR="$(mktemp)"
trap 'rm -f "$ERR"' EXIT

http="$(render "")"
printf '%s' "$http" | grep -q 'auto_https off' || fail "empty domain must disable automatic https"
printf '%s' "$http" | grep -q $'\treverse_proxy nginx:80$' || fail "http mode must proxy nginx:80"
if printf '%s' "$http" | grep -q 'acme_ca'; then
  fail "http mode must not set an ACME CA"
fi

https="$(render "API.Example.com" "")"
printf '%s' "$https" | grep -q '^api.example.com {$' || fail "domain must be lowercased into the site block"
printf '%s' "$https" | grep -q 'acme_ca https://acme-v02.api.letsencrypt.org/directory' || fail "default CA must be Let's Encrypt production"
printf '%s' "$https" | grep -q $'\treverse_proxy nginx:80$' || fail "https mode must proxy nginx:80"
if printf '%s' "$https" | grep -q 'auto_https off'; then
  fail "https mode must keep automatic https"
fi
if printf '%s' "$https" | grep -q $'\temail '; then
  fail "empty email must be omitted"
fi

mailed="$(render "api.example.com" "ops@example.com")"
printf '%s' "$mailed" | grep -q $'\temail ops@example.com' || fail "email must be written"

staged="$(render "api.example.com" "ops@example.com" "https://acme-staging-v02.api.letsencrypt.org/directory")"
printf '%s' "$staged" | grep -q 'acme_ca https://acme-staging-v02.api.letsencrypt.org/directory' || fail "custom CA must override the default"

expect_fail "newline in domain" render $'api.example.com\n\trespond "no"'
expect_fail "wildcard" render "*.example.com"
expect_fail "ip" render "203.0.113.10"
expect_fail "localhost" render "localhost"
expect_fail "single label" render "intranet"
expect_fail "bad email" render "api.example.com" "not-an-email"
expect_fail "bad ca" render "api.example.com" "" "http://acme.example.com/directory"
expect_fail "ca injection" render "api.example.com" "" $'https://acme.example.com/directory\n\tadmin off'

echo "render-caddyfile.test.sh ok"
