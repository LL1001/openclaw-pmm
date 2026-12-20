#!/usr/bin/env bash
set -euo pipefail
CLI="$(cd "$(dirname "$0")/.." && pwd)/bin/pmm"
W="$(mktemp -d "${TMPDIR:-/tmp}/pmm-restore.XXXXXX")"
trap 'rm -rf -- "$W"' EXIT
export HOME="$W/home" PMM_REGISTRY="$W/registry.json" NO_COLOR=1
unset PMM_ROOT PMM_HOME
mkdir -p "$HOME" "$W/demo project" "$W/bin"
cd "$W/demo project"
pmm() { node "$CLI" "$@"; }
n=0
check() {
  local desc="$1"; shift
  if ! "$@"; then echo "FAIL $desc"; exit 1; fi
  echo "ok $desc"; n=$((n+1))
}
reject() { if "$@" >/dev/null 2>&1; then return 1; fi; }
git init -q
git config user.name Example
git config user.email demo@example.com
pmm init >/dev/null
echo demo > app.js
cat >> .pmm/environment.md <<'MD'

## 服务器（连接）
| 名称 | SSH 别名/地址 | 用户 | 端口 | 跳板 | 部署目录 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| demo | demo.example.com | deploy | 2222 | jump.example.com | /srv/demo | unknown |
MD
pmm commit -a -m init >/dev/null
pmm infra add demo --host unrelated.example.com --port 9999 --deploy /another-project
check "same server label cannot override project" reject grep -q unrelated.example.com <<< "$(pmm context)"
dirs=(.pmm/cache .pmm/state .pmm/evidence node_modules __pycache__ .openclaw/trajectory-exports)
for dir in "${dirs[@]}"; do mkdir -p "$dir"; echo excluded > "$dir/sentinel"; done
A="$W/project.tgz"
M="$A.manifest.json"
pmm backup --out "$A"
check "no handoff file in source" test ! -e .pmm/handoff
check "runtime directories excluded" reject grep -q sentinel <<< "$(tar -tzf "$A")"
check "refuse overwrite" reject pmm backup --out "$A"
check "refuse output inside project" reject pmm backup --out inside.tgz
mkdir "$W/new"
pmm restore "$A" --to "$W/new"
R="$W/new/demo project"
check "restored HEAD" test "$(git -C "$R" rev-parse HEAD)" = "$(git rev-parse HEAD)"
check "backup respects project endpoint" reject grep -q unrelated.example.com "$R/.pmm/handoff/connections.md"
check "snapshot packaged" grep -q demo.example.com "$R/.pmm/handoff/connections.md"
check "existing destination protected" reject pmm restore "$A" --to "$W/new" --force
cp "$A" "$W/original.tgz"
printf X | dd of="$A" bs=1 seek=0 conv=notrunc status=none
check "same-size corruption rejected before extraction" grep -q SHA-256 <<< "$(pmm restore "$A" --to "$W/bad" 2>&1 || true)"
mv "$W/original.tgz" "$A"
mv "$M" "$W/original"
check "missing manifest rejected" reject pmm restore "$A" --to "$W/bad"
for field in sha256 gitHead project bytes; do
  node -e 'const fs=require("fs"), m=JSON.parse(fs.readFileSync(process.argv[1])); m[process.argv[2]]="wrong"; console.log(JSON.stringify(m))' "$W/original" "$field" > "$M"
  check "reject wrong $field" reject pmm restore "$A" --to "$W/bad"
  check "no partial destination for $field" test ! -e "$W/bad"
done

# Simulate tar creating partial output and returning a nonzero status.
cat > "$W/bin/tar" <<'STUB'
#!/bin/sh
if [ "$1" = "-czf" ]; then echo partial > "$2"; else mkdir -p "$5/partial"; fi
exit 2
STUB
chmod +x "$W/bin/tar"
mv "$W/original" "$M"
PATH="$W/bin:$PATH" check "partial backup rejected" reject pmm backup --out "$W/fail.tgz"
check "no failed archive" test ! -e "$W/fail.tgz"
check "no failed manifest" test ! -e "$W/fail.tgz.manifest.json"
PATH="$W/bin:$PATH" check "partial restore rejected" reject pmm restore "$A" --to "$W/bad"
check "nothing published on tar failure" test ! -e "$W/bad"
rm .pmm/status.md
pmm backup --out "$W/incomplete.tgz"
check "verify failure aborts restore" reject pmm restore "$W/incomplete.tgz" --to "$W/bad"
check "failure leaves no partial tree" test ! -e "$W/bad"
check "temporary files cleaned up" test -z "$(find "$W" -maxdepth 1 -name '.pmm-*')"
echo "RESTORE PASS=$n"
