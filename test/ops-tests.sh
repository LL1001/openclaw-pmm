#!/usr/bin/env bash
# pmm ops self-test: backup -> restore -> audit, drift detection, broken archive.
set -u
PMM_CLI="$(cd "$(dirname "$0")/.." && pwd)/bin/pmm"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/pmm-ops.XXXXXX")"
export PMM_REGISTRY="$WORK/registry.json"
export PMM_STATE="$WORK/state"
export NO_COLOR=1
PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); printf '  ok   %s\n' "$*"; }
bad() { FAIL=$((FAIL + 1)); printf '  FAIL %s\n' "$*"; }
has() { case "$3" in *"$2"*) ok "$1" ;; *) bad "$1 (missing [$2])" ;; esac; }

PROJ="$WORK/proj"
mkdir -p "$PROJ/src"
cd "$PROJ" || exit 1
git init -q
git config user.email t@t
git config user.name T
printf 'x\n' > src/a.txt
git add src/a.txt
git commit -qm init
node "$PMM_CLI" init --slug opsproj >/dev/null 2>&1
printf 'y\n' > src/b.txt
git add src/b.txt .pmm
git commit -qm "feat: b" >/dev/null 2>&1 || true

ARCH="$WORK/backup.tgz"
node "$PMM_CLI" backup "$PROJ" --out "$ARCH" --quiet
[ -f "$ARCH" ] && ok "backup archive exists" || bad "backup missing"
[ -f "$ARCH.manifest.json" ] && ok "backup manifest exists" || bad "manifest missing"
has "manifest has git head" '"gitHead"' "$(cat "$ARCH.manifest.json" 2>/dev/null)"

DEST="$WORK/restored"
node "$PMM_CLI" restore "$ARCH" --to "$DEST" >/dev/null 2>&1
R="$DEST/$(basename "$PROJ")"
[ -d "$R/.git" ] && ok "restored git dir" || bad "restored git missing"
[ -d "$R/.pmm" ] && ok "restored .pmm" || bad "restored archive missing"
[ -f "$R/src/b.txt" ] && ok "restored working tree" || bad "restored tree missing"
( cd "$R" && node "$PMM_CLI" verify >/dev/null 2>&1 ) && ok "restored verify passes" || bad "restored verify failed"

# Audit: clean, then inject duplicate id and secret.
( cd "$R" && node "$PMM_CLI" audit >/dev/null 2>&1 ) && ok "audit clean" || bad "audit reported problems on clean repo"
cat > "$R/.pmm/devlog/dup-a.md" <<'MD'
---
id: dup-1
type: devlog
project: opsproj
---
# dup A
MD
cat > "$R/.pmm/devlog/dup-b.md" <<'MD'
---
id: dup-1
type: devlog
project: opsproj
---
# dup B
MD
( cd "$R" && node "$PMM_CLI" audit >/dev/null 2>&1 ) && bad "audit missed duplicate id" || ok "audit catches duplicate id"
rm -f "$R/.pmm/devlog/dup-a.md" "$R/.pmm/devlog/dup-b.md"
printf 'const K = "sk-'"$(printf 'a%.0s' {1..24})"'";\n' > "$R/secret.js"
( cd "$R" && node "$PMM_CLI" audit >/dev/null 2>&1 ) && bad "audit missed secret" || ok "audit catches secret"
rm -f "$R/secret.js"

# Live verify: declared port that is not listening -> DRIFT (exit 1).
cat > "$R/.pmm/environment.md" <<'MD'
---
id: environment-test
type: doc
project: opsproj
---
# 环境
## 端口与服务
| 服务 | 端口 | 容器/进程 | 健康检查 |
| --- | --- | --- | --- |
| fake | `65530` | `no-such-container` | `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:65530/` → 200 |
MD
( cd "$R" && node "$PMM_CLI" verify --live >/dev/null 2>&1 ) && bad "live verify missed drift" || ok "live verify detects drift"

# Broken archive fails cleanly.
head -c 100 "$ARCH" > "$WORK/broken.tgz"
node "$PMM_CLI" restore "$WORK/broken.tgz" --to "$WORK/broken-dest" >/dev/null 2>&1 && bad "broken archive restored" || ok "broken archive rejected"

printf 'PASS=%d FAIL=%d\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] && echo "OPS TESTS PASSED" || exit 1
