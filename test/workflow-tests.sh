#!/usr/bin/env bash
# Regression tests with independent roots and legacy OpenClaw callers.
set -euo pipefail
CLI="$(cd "$(dirname "$0")/.." && pwd)/bin/pmm"
W="$(mktemp -d "${TMPDIR:-/tmp}/pmm-workflow.XXXXXX")"
trap 'rm -rf -- "$W"' EXIT
export HOME="$W/home" PMM_REGISTRY="$W/registry.json" NO_COLOR=1
mkdir -p "$HOME" "$W/bin"
unset PMM_ROOT PMM_HOME
pmm() { node "$CLI" "$@"; }
n=0
check() {
  local desc="$1"; shift
  if ! "$@"; then echo "FAIL $desc"; exit 1; fi
  echo "ok $desc"; n=$((n+1))
}
reject() { if "$@" >/dev/null 2>&1; then return 1; fi; }
init() {
  mkdir -p "$1"
  cd "$1"
  git init -q
  git config user.name Example
  git config user.email demo@example.com
  echo base > app.js
  git add app.js
  git commit -qm initial
  pmm init --slug demo >/dev/null
}
A="$W/a/demo"; B="$W/b/demo"
init "$A"
check "init leaves HEAD alone" test "$(git rev-list --count HEAD)" = 1
check "init does not stage" git diff --cached --quiet
init "$B"
check "same slug retains both paths" node -e 'const db = require(process.env.PMM_REGISTRY); process.exit(new Set(Object.values(db.projects).map(x=>x.path)).size===2?0:1)'
for dir in "$A" "$B"; do
  cd "$dir"
  git add .pmm
  pmm commit -m "docs: initial project" >/dev/null
done

printf '#!/bin/sh\ntouch "%s/openclaw-called"\n' "$W" > "$W/bin/openclaw"
chmod +x "$W/bin/openclaw"
export PATH="$W/bin:$PATH"
cd "$A"
headA=$(git rev-parse HEAD)
headB=$(git -C "$B" rev-parse HEAD)
mkdir "$W/batch"
printf '{"seq":1,"type":"tool.call","data":{"name":"exec","toolCallId":"x","args":{"command":"cd %s && docker ps; cd %s && docker ps"}}}\n' "$A" "$B" > "$W/batch/events.jsonl"
pmm capture --session demo --from-dir "$W/batch" --force --quiet
pmm capture --recent --minutes 120 --quiet
pmm curate --missed
pmm maintain --since "2 days ago" --quiet
check "old triggers do not export sessions" test ! -e "$W/openclaw-called"
check "legacy batch writes no project A record" test -z "$(git status --porcelain)"
check "legacy batch writes no project B record" test -z "$(git -C "$B" status --porcelain)"
check "old automation creates no commits" test "$(git rev-parse HEAD)" = "$headA"
check "project B history unchanged" test "$(git -C "$B" rev-parse HEAD)" = "$headB"
mv .pmm/devlog .pmm/original
ln -s "$B/.pmm/devlog" .pmm/devlog
check "linked devlog rejected" reject pmm log --draft
unlink .pmm/devlog
mv .pmm/original .pmm/devlog
echo changed >app.js
check "conflicting --path refused" reject pmm commit --path "$B" -a -m wrong
check "other project's record refused" reject pmm commit -a --record "$B/.pmm/status.md" -m mixed
check "reject before staging" git diff --cached --quiet
export PMM_ROOT="$B"
check "conflicting PMM_ROOT refused" reject pmm commit -a -m wrong
unset PMM_ROOT
mkdir nested
git -C nested init -q
cd nested
check "nested Git repository cannot inherit parent" reject pmm context
check "unmanaged nested repository cannot commit parent" reject pmm commit -a -m wrong
cd "$A"
mv nested "$W/unmanaged"
git add app.js
git commit -qm "feat: plain code"
missed=$(git rev-parse HEAD)
check "verify reports omitted archive" grep -q "未更新档案" <<< "$(pmm verify --json)"
pmm maintain --quiet
check "maintenance produces no drafts" test -z "$(git status --porcelain)"
pmm backfill --since "2 days ago"
check "backfill keeps history" test "$(git rev-parse HEAD)" = "$missed"
check "backfill leaves staging alone" git diff --cached --quiet
check "draft links code commit" grep -q "$missed" .pmm/devlog/*backfill*.md
pmm backfill
check "no duplicate draft" test "$(grep -l "$missed" .pmm/devlog/* | wc -l)" -eq 1
git add .pmm/devlog
pmm commit -m "docs: accept draft"
for i in 1 2 3; do
  echo "$i" > app.js
  pmm commit -a -m "feat: repeated" --intent "turn $i" >/dev/null
done
check "repeated task titles keep distinct records" test "$(find .pmm/devlog -name '*feat-repeated*.md' | wc -l)" -eq 3
check "middle task retained" grep -q "turn 2" .pmm/devlog/*feat-repeated*.md
pmm restore HEAD~1 app.js
check "restore single file" test "$(cat app.js)" = 2
check "no cross-project commits" test "$(git -C "$B" rev-parse HEAD)" = "$headB"
echo "WORKFLOW PASS=$n"
