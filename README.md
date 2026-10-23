# OpenClaw PMM

**Git-native project memory for AI agents.** PMM keeps the project context an AI actually needs — background, architecture, environment, deployment, decisions, incidents, and development history — versioned together with the code in `.pmm/`.

[中文说明](README.zh-CN.md) · MIT License · v1.0.0 · Node.js ≥ 18 · Git ≥ 2.30

---

## Why

AI agents are good at writing code and bad at remembering why it looks the way it does. Chat history is ephemeral, wikis drift, and handing a project to a new agent usually means re-explaining the same things.

PMM makes project memory a **file-and-Git problem** instead of a prompt problem:

- `.pmm/` lives in the repository and is committed with the code.
- Git owns history, diffs, and rollback; PMM only adds intent, context, and state.
- A short, bounded brief restores enough context for a new session to start working.

## Features

- **Bounded context brief** — `pmm context` prints ≤8k characters: what it is, how to run it, current state, modules, recent changes, decisions, next steps, unverified items.
- **Co-committed memory** — `pmm commit` puts code and `.pmm/` updates in one commit with structured trailers.
- **Automatic recording** — an OpenClaw hook captures code changes, ops work, and troubleshooting from real sessions; no manual `pmm` call required.
- **Retroactive backfill** — commits made before PMM existed can be linked afterwards; Git history is never rewritten.
- **Project-level linking** — records point to commits and commits point to records.
- **Live verification** — checks documented ports, containers, and HTTP health against the actual machine; remote rows stay `UNKNOWN` instead of pretending.
- **Backup and restore** — packs code, `.git`, and `.pmm/` into one tarball with a checksum manifest; restore validates the archive.
- **Infrastructure memory** — global server registry plus per-project connection tables, including jump hosts and SSH config reuse. Secrets are never stored.
- **Audit** — secrets, duplicate IDs, archive growth, worktree-only records, commits without archives.

## Architecture

```text
┌──────────────────────────── project repository ────────────────────────────┐
│  src/ ...                    .pmm/                                        │
│                              ├── project.md        identity & boundaries   │
│                              ├── architecture.md   modules & data flow      │
│                              ├── environment.md    hosts, ports, services   │
│                              ├── deploy.md         build / run / rollback  │
│                              ├── status.md         done / todo / issues    │
│                              ├── decisions/        ADRs                    │
│                              ├── incidents/        postmortems             │
│                              ├── devlog/           one record per change   │
│                              └── history/          rollups & source docs  │
└────────────────────────────────────────────────────────────────────────────┘
             ▲                                        ▲
             │ git commit                             │ pmm context
             │                                        │
      ┌──────┴───────┐                       ┌────────┴────────┐
      │  pmm commit   │                       │  new AI session │
      └──────┬───────┘                       └─────────────────┘
             │
   code + archive + trailers (PMM-Record, PMM-Intent, PMM-Verify, PMM-Describes)
```

Automatic capture (optional OpenClaw integration):

```text
message:sent / session boundaries
  → hook spawns `pmm capture --session <key>` (detached, no LLM)
  → reads the session trajectory, extracts commands/files/outcomes
  → writes a devlog or incident into the matching `.pmm/`
  → commits only the archive, linked by `PMM-Describes`
```

## Requirements

- Node.js 18 or newer
- Git 2.30 or newer (for `git switch`, trailers, and archive)
- Optional: an OpenClaw Gateway for automatic capture and the `pmm` skill

PMM has **no runtime npm dependencies**.

## Install

```bash
git clone https://github.com/<you>/openclaw-pmm.git
cd openclaw-pmm

# Option A: link the CLI
npm link                 # or: ./install.sh

# Option B: run without installing
./bin/pmm --version
```

For OpenClaw integration (optional):

```bash
# Skill: copy into your workspace skills directory
cp -r skills/pmm <workspace>/skills/

# Hook: copy into your workspace hooks directory
cp -r hooks/pmm-capture <workspace>/hooks/
openclaw hooks enable pmm-capture

# Make the hook find the CLI
export PMM_BIN="$PWD/bin/pmm"
```

Two optional Gateway automations (recommended):

| Name | Schedule | Command |
| --- | --- | --- |
| `pmm-capture-recent` | every 10 minutes | `pmm capture --recent --minutes 120 --quiet` |
| `pmm-maintain-daily` | daily 04:30 | `pmm maintain --since "2 days ago" --quiet` |

Both are plain command jobs — no model calls.

## Quick start

```bash
cd /srv/my-project
pmm init                      # create .pmm/, install Git hooks, register project

pmm context                   # read the brief (≤8k chars)
# ... make a change ...
pmm commit -a -m "feat(api): add health endpoint" \
  --intent "deployment needs a public liveness probe" \
  --verify "curl localhost:8080/healthz => 200"

pmm verify                    # archive integrity, duplicates, secrets
pmm verify --live             # documented ports/containers/HTTP vs reality
pmm backup --out /backups/my-project.tgz
```

## Commands

| Command | Purpose |
| --- | --- |
| `pmm init [path]` | Create `.pmm/`, install Git hooks, register the project |
| `pmm context [--at <sha>] [--deep]` | Bounded recovery brief |
| `pmm commit -a -m "..."` | Commit code + archive with trailers |
| `pmm status` | Branch, staged/modified/untracked, drift, archive size |
| `pmm change [--since <sha>]` | What changed since a checkpoint |
| `pmm show <sha\|path>` | Commit summary + archive snapshot |
| `pmm trace <sha\|path>` | Commit ↔ record lookup |
| `pmm checkout <sha\|tag>` | Move code and archive to a version |
| `pmm restore <sha> <path>` | Restore one file |
| `pmm revert <sha>` | Revert a change, keep history |
| `pmm archive [ref]` | Export code + archive as a tarball |
| `pmm milestone <name>` | Annotated tag with a brief excerpt |
| `pmm log --draft` | Create a devlog draft |
| `pmm capture --session <key>` | Record from an OpenClaw session |
| `pmm backfill [--since <ref>]` | Link historical commits without records |
| `pmm curate --missed` | Backstop scan for missed work |
| `pmm maintain` | Daily maintenance + audit |
| `pmm verify [--live]` | Static and live checks |
| `pmm audit` | Secrets, duplicates, growth, missing archives |
| `pmm backup / restore` | Tarball with manifest; restore validates |
| `pmm infra list\|show\|add\|verify` | Global servers and SSH connections |
| `pmm index` / `pmm search` | Rebuild / query the local index |
| `pmm doctor` | Repository, hooks, identity, index health |

## Git integration

Each commit can carry structured trailers:

```text
feat(api): add health endpoint

PMM-Record: .pmm/devlog/2026-01-15-1200-add-health-endpoint.md
PMM-Intent: deployment needs a public liveness probe
PMM-Verify: curl localhost:8080/healthz => 200
PMM-Status: done
PMM-Actor: ai
```

`pmm commit` writes them automatically. `PMM-Describes` links an archive-only commit to the code commit (or to a `worktree:<hash>` when the change is not committed yet), so a restore knows which code version the notes describe.

**Rule:** PMM never stores diffs or file snapshots. Git already does that.

## Automatic recording

- Triggered by `message:sent` and session boundaries (new/reset/compact).
- The hook spawns a detached process and returns immediately — the reply is never blocked.
- **No LLM calls.** Capture parses the local trajectory, extracts commands, exit codes, changed files, and the assistant's conclusion, then writes Markdown.
- Deduplicated by content fingerprint; records within 30 minutes of the same session are appended.
- Commits without archives get a retroactive record (`pmm backfill`), never a rewritten history.
- Cross-project sessions are attributed by the evidence of each turn: `cd` paths and written files. A chat-only turn writes nothing.

## Cross-session recovery

A fresh session only needs:

```bash
pmm context
```

The brief is assembled from bounded sections, not the whole archive. It includes a server/connection block when `.pmm/environment.md` has one, so a new agent does not need to be told how to SSH again.

## Backup and restore

```bash
pmm backup /srv/my-project --out /backups/my-project.tgz
# 4.9 MB · sha256 … · HEAD a1b2c3d · uncommitted 0

pmm restore /backups/my-project.tgz --to /srv/restore
# HEAD a1b2c3d · clean · .pmm present · verify passed
```

The archive contains code, `.git`, `.pmm/`, and a generated `.pmm/handoff/connections.md` (hosts, users, ports, jump hosts, deploy paths — never passwords or keys).

## Infrastructure memory

```bash
pmm infra add prod --host 192.0.2.10 --user deploy --port 2222 \
  --alias prod --jump bastion --deploy /srv/app --purpose "production"
pmm infra verify prod
```

Projects declare their servers in `.pmm/environment.md`:

```md
## 服务器（连接）

| 名称 | SSH 别名/地址 | 用户 | 端口 | 跳板 | 部署目录 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| prod | prod | deploy | 2222 | bastion | /srv/app | verified 2026-01-15 |
```

`pmm context` renders the resulting `ssh -J bastion ...` command, deployment directory, auth method, and verification status. Existing `~/.ssh/config` entries are reused; a managed block is added only when missing. Credentials are referenced by path, never stored.

## Security and privacy

- No secrets are written to `.pmm/`: only locations such as “token in `/etc/app/env`”.
- `pmm commit` scans staged diffs and blocks likely secrets before commit.
- `pmm audit` scans tracked and untracked files, and supports an explicit `.pmm/auditignore` for test fixtures.
- Hooks and automations run local commands only; capture performs no network calls.
- The archive is plain text and reviewable with `git diff`.

## Limitations

- Capture reads OpenClaw's redacted trajectory; some command output is replaced with placeholders, so records emphasize commands, exit codes, and conclusions.
- A session working on several projects is attributed per turn; use separate sessions for unrelated projects.
- `verify --live` can only prove local claims; remote rows are `UNKNOWN` by design.
- Automatic capture requires OpenClaw; the rest of PMM works standalone.

## Repository layout

```text
bin/pmm                 CLI entry
lib/                    core, commands, hooks, templates, index, capture, ops, infra
skills/pmm/SKILL.md     OpenClaw skill (behavior contract)
hooks/pmm-capture/      OpenClaw internal hook
docs/ARCHITECTURE.md    design notes
examples/demo/.pmm/     sanitized example archive
test/                   run, capture, ops, stability suites
```

## License

MIT. No third-party runtime dependencies; all code is original and uses Node.js built-ins only.
