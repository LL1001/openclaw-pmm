#!/usr/bin/env bash
# pmm capture self-test: synthetic trajectory -> record, dedupe, attribution, backfill.
set -u
PMM_CLI="$(cd "$(dirname "$0")/.." && pwd)/bin/pmm"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/pmm-cap.XXXXXX")"
export PMM_REGISTRY="$WORK/registry.json"
export PMM_STATE="$WORK/state"
export NO_COLOR=1
PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); printf '  ok   %s\n' "$*"; }
bad() { FAIL=$((FAIL + 1)); printf '  FAIL %s\n' "$*"; }
has() { case "$3" in *"$2"*) ok "$1" ;; *) bad "$1 (missing [$2])" ;; esac; }

PROJ="$WORK/proj"
mkdir -p "$PROJ"
cd "$PROJ" || exit 1
git init -q
git config user.email t@t
git config user.name T
printf 'x\n' > README.md
git add README.md
git commit -qm init
node "$PMM_CLI" init --slug proj >/dev/null 2>&1
git add .pmm
git commit -qm "chore(pmm): init" >/dev/null 2>&1

mkdir -p "$WORK/traj"
cat > "$WORK/traj/events.jsonl" <<JSON
{"seq":1,"type":"user.message","data":{"message":{"role":"user","content":"修复服务启动失败并重启容器"}}}
{"seq":2,"type":"tool.call","data":{"toolCallId":"c1","name":"exec","args":{"command":"cd $PROJ && docker compose restart demo-service"}}}
{"seq":3,"type":"tool.result","data":{"toolCallId":"c1","name":"exec","success":true,"result":{"details":{"exitCode":0,"durationMs":1200}}}}
{"seq":4,"type":"tool.call","data":{"toolCallId":"c2","name":"write","args":{"path":"$PROJ/deploy.md","content":"..."}}}
{"seq":5,"type":"tool.result","data":{"toolCallId":"c2","name":"write","success":true,"result":{"details":{"exitCode":0}}}}
{"seq":6,"type":"assistant.message","data":{"message":{"role":"assistant","content":[{"type":"text","text":"已重启并验证，下一步观察日志。"}]}}}
JSON

cd "$PROJ"
printf 'dirty-line\n' >> README.md
SKEY="agent:main:test:cap-$$"

node "$PMM_CLI" capture --session "$SKEY" --from-dir "$WORK/traj" --force --quiet
RC=$?
[ $RC -eq 0 ] && ok "capture exit 0" || bad "capture exit $RC"

REC=$(git log -1 --format=%B | sed -n 's/^PMM-Record: //p')
[ -n "$REC" ] && ok "auto commit has PMM-Record" || bad "no auto commit record"
[ -f "$PROJ/$REC" ] && ok "record file exists" || bad "record missing"
has "records ops command" "docker compose restart" "$(cat "$PROJ/$REC" 2>/dev/null)"
has "records goal" "修复服务启动失败" "$(cat "$PROJ/$REC" 2>/dev/null)"
has "confidence medium" "confidence: medium" "$(cat "$PROJ/$REC" 2>/dev/null)"
has "describes worktree" 'describes: "worktree:' "$(cat "$PROJ/$REC" 2>/dev/null)"
has "commit trailer describes" "PMM-Describes: worktree:" "$(git log -1 --format=%B)"

BEFORE=$(git rev-parse HEAD)
node "$PMM_CLI" capture --session "$SKEY" --from-dir "$WORK/traj" --force --quiet
[ "$(git rev-parse HEAD)" = "$BEFORE" ] && ok "second capture is a no-op" || bad "duplicate record created"

# Chat-only turn must not write into the previously bound project.
mkdir -p "$WORK/traj-chat"
cat > "$WORK/traj-chat/events.jsonl" <<JSON
{"seq":7,"type":"user.message","data":{"message":{"role":"user","content":"继续讨论设计，不改代码"}}}
{"seq":8,"type":"assistant.message","data":{"message":{"role":"assistant","content":[{"type":"text","text":"好的，只是讨论，没有改动。"}]}}}
JSON
node "$PMM_CLI" capture --session "$SKEY" --from-dir "$WORK/traj-chat" --force --quiet
[ "$(git rev-parse HEAD)" = "$BEFORE" ] && ok "chat-only turn writes nothing" || bad "chat-only turn created a record"

# Backfill: plain commit without archive.
printf 'y\n' > notes.txt
git add notes.txt
git commit -qm "feat: plain commit without pmm"
node "$PMM_CLI" backfill --since HEAD~1 --limit 5 >/dev/null 2>&1
BF=$(git log -1 --format=%s)
has "backfill committed" "backfill" "$BF"
BF_FILE=$(git show --name-only --format= HEAD | grep '^.pmm/devlog/' | head -1)
[ -n "$BF_FILE" ] && grep -q "补记" "$BF_FILE" && ok "backfill content present" || bad "backfill content missing"

printf 'PASS=%d FAIL=%d\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] && echo "CAPTURE TESTS PASSED" || exit 1
