#!/usr/bin/env bash
# pmm self-test: creates a throwaway repo and exercises the CLI end to end.
set -u

PMM_CLI="$(cd "$(dirname "$0")/.." && pwd)/bin/pmm"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/pmm-test.XXXXXX")"
export PMM_REGISTRY="$WORK/registry.json"
export NO_COLOR=1
PASS=0; FAIL=0

say()  { printf '\n\033[1m== %s ==\033[0m\n' "$*"; }
pass() { PASS=$((PASS+1)); printf '  ok   %s\n' "$*"; }
fail() { FAIL=$((FAIL+1)); printf '  FAIL %s\n' "$*"; }

check() { # check <desc> <expected> <actual>
  if [ "$2" = "$3" ]; then pass "$1"; else fail "$1 (expected [$2], got [$3])"; fi
}
has() { # has <desc> <needle> <haystack>
  case "$3" in *"$2"*) pass "$1";; *) fail "$1 (missing [$2])";; esac
}
not_has() {
  case "$3" in *"$2"*) fail "$1 (unexpected [$2])";; *) pass "$1";; esac
}
pmm() { ( cd "$REPO" && node "$PMM_CLI" "$@" ); }

REPO="$WORK/demo"
mkdir -p "$REPO"
cd "$REPO" || exit 1
git init -q
git config user.email test@example.com
git config user.name Tester
printf 'hello\n' > README.md
git add README.md
git commit -qm "initial"

say "init"
pmm init > "$WORK/init.log" 2>&1
check "init exit 0" 0 $?
for f in project.md architecture.md environment.md deploy.md status.md README.md config.json .gitignore; do
  [ -f "$REPO/.pmm/$f" ] && pass "created .pmm/$f" || fail "missing .pmm/$f"
done
[ -f "$REPO/.git/hooks/pre-commit" ] && pass "pre-commit hook installed" || fail "hook missing"
has "hook has marker" ">>> pmm v1 >>>" "$(cat "$REPO/.git/hooks/pre-commit")"
has "config slug" '"slug"' "$(cat "$REPO/.pmm/config.json")"

# idempotent install: marker count stays 1
pmm init >/dev/null 2>&1
CNT=$(grep -c ">>> pmm v1 >>>" "$REPO/.git/hooks/pre-commit")
check "hook marker not duplicated" 1 "$CNT"

git add .pmm && pmm commit -m "docs: initialize project" >/dev/null || exit 1
say "commit 1 (auto draft)"
mkdir -p src
printf 'export const a = 1;\n' > src/a.js
pmm commit -a -m "feat: add a" --intent "验证 PMM 自动记录" --verify "node -e 'console.log(1)' => 1" > "$WORK/c1.log" 2>&1
check "commit 1 exit 0" 0 $?
SHA1=$(git rev-parse HEAD)
MSG=$(git show -s --format=%B "$SHA1")
has "trailer PMM-Record" "PMM-Record: .pmm/devlog/" "$MSG"
has "trailer PMM-Intent" "PMM-Intent: 验证 PMM 自动记录" "$MSG"
has "trailer PMM-Verify" "PMM-Verify: node -e" "$MSG"
has "trailer PMM-Actor" "PMM-Actor: ai" "$MSG"
check "archive at sha readable" "ok" "$(git show "$SHA1":.pmm/status.md >/dev/null 2>&1 && echo ok)"
DRAFT=$(git show -s --format=%B "$SHA1" | sed -n 's/^PMM-Record: //p')
[ -n "$DRAFT" ] && pass "draft path recorded ($DRAFT)" || fail "no PMM-Record"

say "commit 2/3 (manual record + status update)"
printf 'export const b = 2;\n' > src/b.js
sed -i 's/^## doing$/## doing\n\n- 增加 b 模块/' .pmm/status.md
NEXT=$(( $(date +%s) ))
pmm commit -a -m "feat: add b" --intent "第二个变更" > "$WORK/c2.log" 2>&1
check "commit 2 exit 0" 0 $?
printf 'export const c = 3;\n' > src/c.js
pmm commit -a -m "feat: add c" --intent "第三个变更" > "$WORK/c3.log" 2>&1
check "commit 3 exit 0" 0 $?
SHA3=$(git rev-parse HEAD)
check "three archive commits exist" 3 "$(git log --format=%s --grep='^feat: add' | wc -l | tr -d ' ')"
check "git show sha3:.pmm/status.md" "ok" "$(git show "$SHA3":.pmm/status.md >/dev/null 2>&1 && echo ok)"

say "show / trace / context --at"
SHOW=$(pmm show "$SHA1" 2>&1)
has "show prints subject" "feat: add a" "$SHOW"
has "show prints metadata" "PMM-Record" "$SHOW"
has "show prints status snapshot" "## done" "$SHOW"
TRACE=$(pmm trace "$SHA1" 2>&1)
has "trace finds record" "$DRAFT" "$TRACE"
CTX=$(pmm context --at "$SHA1" 2>&1)
has "context --at has header" "PMM Brief" "$CTX"
has "context --at has project" "当前状态" "$CTX"
has "context --at lists devlog" "feat: add a" "$CTX"
CTX2=$(pmm context 2>&1)
has "context reads working tree" "PMM Brief" "$CTX2"
CHG=$(pmm change --since "$SHA1" 2>&1)
has "change lists commits" "feat: add c" "$CHG"

say "bare git commit warns"
printf 'export const d = 4;\n' > src/d.js
git add src/d.js
OUT=$(git commit -m "chore: bare commit" 2>&1)
has "pre-commit warns about missing archive" "没有 .pmm 变更" "$OUT"
SHA4=$(git rev-parse HEAD)
check "bare commit still succeeded" "chore: bare commit" "$(git show -s --format=%s "$SHA4")"

say "secret scan"
printf 'const API_KEY = "sk-abcdefghijklmnopqrstuvwxyz";\n' > src/secret.js  # pmm:allow-secret
git add src/secret.js
pmm commit -a -m "chore: add secret" > "$WORK/secret.log" 2>&1
check "secret commit blocked" 1 $?
has "secret message" "疑似密钥" "$(cat "$WORK/secret.log")"
git reset -q HEAD src/secret.js
rm -f src/secret.js

say "verify / doctor"
HOOKS_SUB=$(cd "$REPO/src" && node "$PMM_CLI" hooks status 2>&1)
has "hooks status works from subdir" "✓ pre-commit" "$HOOKS_SUB"
VG=$(pmm verify 2>&1); VRC=$?
check "verify exit 0" 0 "$VRC"
has "verify reports" "verify" "$VG"
DG=$(pmm doctor 2>&1); DRC=$?
check "doctor exit 0" 0 "$DRC"
has "doctor summary" "无失败" "$DG"

say "archive / milestone / checkout"
pmm archive "$SHA1" --out "$WORK/demo.tar.gz" > "$WORK/archive.log" 2>&1
check "archive exit 0" 0 $?
tar -tzf "$WORK/demo.tar.gz" | grep -q '^\.pmm/status.md$' && pass "archive contains .pmm" || fail "archive missing .pmm"
pmm milestone p1 > "$WORK/ms.log" 2>&1
check "milestone exit 0" 0 $?
git rev-parse -q --verify refs/tags/pmm/p1 >/dev/null && pass "tag pmm/p1 exists" || fail "tag missing"
CO=$(pmm checkout pmm/p1 2>&1)
check "checkout exit 0" 0 $?
has "checkout switched" "已切换" "$CO"
git switch -q - >/dev/null 2>&1
[ -f src/c.js ] && pass "back on main" || fail "not back on main"

say "summary"
printf 'PASS=%d FAIL=%d\n' "$PASS" "$FAIL"
if [ "$FAIL" -eq 0 ]; then
  echo "ALL TESTS PASSED"
  exit 0
fi
echo "FAILURES: $FAIL (workdir: $WORK)"
exit 1
