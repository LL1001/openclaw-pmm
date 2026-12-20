# OpenClaw PMM

**Git-native project memory for AI agents.** PMM keeps the project context an AI actually needs — background, architecture, environment, deployment, decisions, incidents, and development history — versioned together with the code in `.pmm/`.

[中文说明](README.zh-CN.md) · MIT License · Node.js ≥ 18 · Git ≥ 2.30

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
- **Explicit commits.** The agent or developer reviews changes and runs `pmm commit`. PMM never reads chat trajectories or commits in the background.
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

## Requirements

- Node.js 18 or newer
- Git 2.30 or newer (for `git switch`, trailers, and archive)
- Backup and restore use GNU tar and gzip. The backup destination must support hard links.
- The CLI works standalone with no runtime npm dependencies. The OpenClaw skill is optional.

## Install

```bash
git clone https://github.com/LL1001/openclaw-pmm.git
cd openclaw-pmm

# Option A: link the CLI
npm link                 # or: ./install.sh

# Option B: run without installing
./bin/pmm --version
```

For OpenClaw, copy `skills/pmm/` into the workspace skills directory and put the updated CLI on the agent's PATH.

### Upgrading from v1.0.0

Update the CLI and skill. Disable the old `pmm-capture` hook and the `pmm-capture-recent` and `pmm-maintain-daily` jobs. Check their executable paths. A job pinned to an older script still runs that version. Keep the project's Git hooks.

## Quick start

```bash
cd /srv/my-project
pmm init                      # create .pmm/, install Git hooks, register project
# Review the initial notes, then commit them explicitly.
git add .pmm
pmm commit -m "docs: initialize project memory"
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
| `pmm backfill [--since <ref>]` | Write unstaged drafts in the current project |
| `pmm maintain` | Audit the current project only |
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

`pmm init` prepares files and hooks. Review `git status`, update the relevant notes, stage the intended files and run `pmm commit`. Use `-a` only when all changes belong to this task. For troubleshooting without code changes, stage and commit an incident report explicitly.

Run commands inside each project's own repository. Root discovery stops at a nested Git repository. If set, `PMM_ROOT` must match the current project. Legacy `capture` and `curate` calls are inert.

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

Keep the archive and its adjacent `.manifest.json` together. Choose a new output path outside the project and pause writes during backup. Back up external volumes and databases separately.

Restore only trusted backups. PMM checks the byte count and SHA-256, then checks the project name, Git HEAD, Git objects and PMM archive in a temporary directory before moving it to an empty destination. Legacy packages missing the manifest cannot be restored directly. To recover one file from Git use `pmm restore <sha> <path>`.

The archive includes working files, Git history and PMM notes. A server table also produces a connection snapshot. Git-ignored files may be included. Keep backups private.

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
- The archive is plain text and reviewable with `git diff`.

## Limitations

- `verify --live` can only prove local claims; remote rows are `UNKNOWN` by design.

## Repository layout

```text
bin/pmm                 CLI entry
lib/                    core, commands, hooks, templates, index, maintenance, ops, infra
skills/pmm/SKILL.md     OpenClaw skill (behavior contract)
docs/ARCHITECTURE.md    design notes
examples/demo/.pmm/     sanitized example archive
test/                   run, workflow, ops, restore suites
```

## License

MIT. No third-party runtime dependencies; all code is original and uses Node.js built-ins only.
