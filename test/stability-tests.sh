#!/usr/bin/env bash
# pmm stability test: repeated capture, dedupe, cross-project attribution, timing.
set -u
PMM_CLI="$(cd "$(dirname "$0")/.." && pwd)/bin/pmm"
W="$(mktemp -d "${TMPDIR:-/tmp}/pmm-stab.XXXXXX")"
export PMM_REGISTRY="$W/registry.json"
export PMM_STATE="$W/state"
export NO_COLOR=1
PASS=0; FAIL=0
ok() { PASS=$((PASS+1)); printf '  ok   %s\n' "$*"; }
bad() { FAIL=$((FAIL+1)); printf '  FAIL %s\n' "$*"; }

mkproj() {
  local p="$1"
  mkdir -p "$p"
  ( cd "$p" && git init -q && git config user.email t@t && git config user.name T \
    && printf 'x\n' > README.md && git add README.md && git commit -qm init \
    && node "$PMM_CLI" init --slug "$(basename "$p")" >/dev/null 2>&1 )
}

traj() { # traj <dir> <project> <seqbase> <label>
  mkdir -p "$1"
  python3 - "$1/events.jsonl" "$2" "$3" "$4" <<'PY'
import json,sys
out,proj,base,label=sys.argv[1],sys.argv[2],int(sys.argv[3]),sys.argv[4]
ev=[
 {"seq":base+1,"type":"user.message","data":{"message":{"role":"user","content":f"{label}: 修改 {proj} 的配置并验证"}}},
 {"seq":base+2,"type":"tool.call","data":{"toolCallId":f"c{base}","name":"exec","args":{"command":f"cd {proj} && docker ps >/dev/null"}}},
 {"seq":base+3,"type":"tool.result","data":{"toolCallId":f"c{base}","name":"exec","success":True,"result":{"details":{"exitCode":0}}}},
 {"seq":base+4,"type":"assistant.message","data":{"message":{"role":"assistant","content":[{"type":"text","text":f"{label} 完成，已验证。"}]}}},
]
open(out,"w").write("\n".join(json.dumps(x,ensure_ascii=False) for x in ev)+"\n")
PY
}

P1="$W/p1"; P2="$W/p2"
mkproj "$P1"; mkproj "$P2"

N=8
START=$(date +%s%N)
for i in $(seq 1 $N); do
  traj "$W/t1-$i" "$P1" $((i*10)) "turn$i"
  node "$PMM_CLI" capture --session "agent:main:stab:1:$i" --from-dir "$W/t1-$i" --force --quiet
done
END=$(date +%s%N)
MS=$(( (END-START)/1000000 ))
CNT=$(ls "$P1/.pmm/devlog" 2>/dev/null | wc -l | tr -d ' ')
[ "$CNT" -eq "$N" ] && ok "one record per turn ($CNT)" || bad "expected $N records, got $CNT"
[ "$MS" -lt 20000 ] && ok "capture fast (${MS}ms total, $((MS/N))ms avg)" || bad "capture slow (${MS}ms)"

BEFORE=$(git -C "$P1" rev-parse HEAD)
for i in $(seq 1 $N); do
  node "$PMM_CLI" capture --session "agent:main:stab:1:$i" --from-dir "$W/t1-$i" --force --quiet
done
AFTER=$(git -C "$P1" rev-parse HEAD)
[ "$BEFORE" = "$AFTER" ] && ok "replay creates no duplicates" || bad "replay created commits"

# Cross-project: same session key pattern, different project -> must land in p2.
traj "$W/t2-1" "$P2" 1 "cross"
node "$PMM_CLI" capture --session "agent:main:stab:2:1" --from-dir "$W/t2-1" --force --quiet
[ -n "$(ls "$P2/.pmm/devlog" 2>/dev/null)" ] && ok "cross-project record lands in p2" || bad "p2 record missing"
grep -q "project: p2" "$P2/.pmm/devlog/"*.md 2>/dev/null && ok "p2 project field correct" || bad "p2 project field wrong"
grep -q "project: p2" "$P1/.pmm/devlog/"*.md 2>/dev/null && bad "p2 content leaked into p1" || ok "no leak into p1"

# Chat-only turn on an already-used session must not write.
mkdir -p "$W/chat"
cat > "$W/chat/events.jsonl" <<JSON
{"seq":999,"type":"user.message","data":{"message":{"role":"user","content":"只讨论，不改东西"}}}
{"seq":1000,"type":"assistant.message","data":{"message":{"role":"assistant","content":[{"type":"text","text":"好的，只是讨论。"}]}}}
JSON
B1=$(git -C "$P1" rev-parse HEAD)
node "$PMM_CLI" capture --session "agent:main:stab:1:1" --from-dir "$W/chat" --force --quiet
[ "$B1" = "$(git -C "$P1" rev-parse HEAD)" ] && ok "chat-only writes nothing" || bad "chat-only wrote a record"

# Audit should be clean on both projects.
( cd "$P1" && node "$PMM_CLI" audit >/dev/null 2>&1 ) && ok "audit p1 clean" || bad "audit p1 problems"
( cd "$P2" && node "$PMM_CLI" audit >/dev/null 2>&1 ) && ok "audit p2 clean" || bad "audit p2 problems"

printf 'PASS=%d FAIL=%d\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] && echo "STABILITY TESTS PASSED" || exit 1
