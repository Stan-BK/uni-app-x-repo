#!/usr/bin/env bash
# 不启动 Docker。只验证从证书目录副本里挑选最新的一对文件。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SELECT="$ROOT/deploy/caddy/select-cert.sh"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

old="$TMP/acme-old.example-directory/api.example.com"
new="$TMP/acme-v02.api.letsencrypt.org-directory/api.example.com"
decoy="$TMP/acme-v02.api.letsencrypt.org-directory/other.example.com"
mkdir -p "$old" "$new" "$decoy"
printf 'old-cert\n' >"$old/api.example.com.crt"
printf 'old-key\n' >"$old/api.example.com.key"
printf 'new-cert\n' >"$new/api.example.com.crt"
printf 'new-key\n' >"$new/api.example.com.key"
printf 'decoy\n' >"$decoy/other.example.com.crt"
printf 'decoy-key\n' >"$decoy/other.example.com.key"
touch -d '2020-01-01 00:00:00' "$old/api.example.com.crt" "$old/api.example.com.key"
touch -d '2024-06-01 00:00:00' "$new/api.example.com.crt" "$new/api.example.com.key"

pair="$("$SELECT" "$TMP" "api.example.com")"
cert="$(printf '%s\n' "$pair" | sed -n '1p')"
key="$(printf '%s\n' "$pair" | sed -n '2p')"
[[ "$cert" == "$new/api.example.com.crt" ]] || fail "picked wrong cert: $cert"
[[ "$key" == "$new/api.example.com.key" ]] || fail "picked wrong key: $key"
[[ "$(cat "$cert")" == "new-cert" ]] || fail "cert contents"
[[ "$(cat "$key")" == "new-key" ]] || fail "key contents"

if "$SELECT" "$TMP" "missing.example.com" >/dev/null 2>"$TMP/err"; then
  fail "missing domain should fail"
fi
grep -q 'missing.example.com' "$TMP/err" || fail "missing domain error should name the domain"

lonely="$TMP/lonely-issuer/lonely.example.com"
mkdir -p "$lonely"
printf 'only-cert\n' >"$lonely/lonely.example.com.crt"
if "$SELECT" "$TMP" "lonely.example.com" >/dev/null 2>"$TMP/err"; then
  fail "cert without key should fail"
fi

echo "select-cert.test.sh ok"
