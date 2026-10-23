# Architecture

PMM is deliberately small: plain files, one Git repository, and a deterministic CLI. There is no database, no vector store, and no network service.

## Design principles

1. **Git owns versions.** PMM never stores diffs, file snapshots, or commit lists.
2. **Co-commit.** Code and `.pmm/` changes belong in the same commit; the archive then matches the code by construction.
3. **Evidence first.** A record either cites a command, a commit, a file, or is marked low confidence.
4. **Bounded context.** The brief has hard per-section caps and a total budget; the archive can grow without inflating every prompt.
5. **Local and inspectable.** Everything is Markdown/JSON, editable and reviewable.

## Storage

Inside a project:

```text
.pmm/
├── project.md        identity, boundaries, components, navigation
├── architecture.md   stack, modules, directory map, data flow
├── environment.md    hosts, ports, services, credentials *locations*
├── deploy.md         build, run, verify, rollback, troubleshooting
├── status.md         done / doing / todo / issues / next (rewritten)
├── decisions/        ADRs
├── incidents/        postmortems
├── devlog/           one record per change
├── history/          rollups and source documents
├── config.json       slug, code paths, budget, strict mode
├── cache/            derived index (not committed)
├── evidence/         captured evidence (not committed)
└── state/            session cursors (not committed)
```

Per machine:

```text
~/.pmm/
├── registry.json     project discovery index
├── servers.json      infrastructure registry
└── SERVERS.md        human-readable infrastructure overview
```

## Commit protocol

`pmm commit` stages changes, scans for secrets, creates a devlog draft when code changed without an archive update, and writes trailers:

```text
PMM-Record: <path>
PMM-Intent: <one line>
PMM-Verify: <command => result>
PMM-Status: done | partial | wip
PMM-Actor: ai | human | mixed
PMM-Describes: <commit sha | worktree:<hash> | none>
PMM-Code: <sha | none>
```

`PMM-Describes` tells a reader which code state the archive describes. A `worktree:` value means the archive does not correspond to a commit and must not be used as a restore point.

## Context assembly

`pmm context` reads the working tree (or `git show <sha>:...` for `--at`) and assembles sections in a fixed order:

| Section | Content | Default share |
| --- | --- | --- |
| Project | title + one-paragraph identity | 260 chars |
| Run | fenced block from `deploy.md` + rollback pointer | 16% |
| Servers | parsed connection table | 700 chars |
| Status | `status.md` body | 19% |
| Structure | module/directory map | 14% |
| Recent records | last 3 devlogs (summary only) | 22% |
| Decisions | ADR titles | 12% |
| Next | `status.md` next section | 6% |
| Unverified | low-confidence records + open issues | 500 chars |

Sections that would exceed the budget are skipped; each is truncated independently. The default budget is 8000 characters.

## Automatic capture

```text
OpenClaw internal hook (message:sent, command:new/reset, session:auto-reset, compaction)
  → spawn detached `pmm capture --session <key>` (no model call)
  → `openclaw sessions export-trajectory` (local redacted bundle)
  → parse tool.call / tool.result / user.message / assistant.message
  → resolve the project from `cd` paths and written file paths
  → fingerprint dedupe (6h) + 30-minute coalescing
  → write devlog/incident, commit only the archive
```

Capture never calls a model. The only token cost of PMM is reading the brief in a new session.

If a commit exists without a `PMM-Record`, `pmm backfill` creates a record that points at that commit. History is never rewritten.

## Live verification

`pmm verify --live` parses the "ports and services" table in `environment.md`:

- port listening (`ss -lntp`)
- container running (`docker ps`)
- HTTP health (`curl`, expected status code)
- image references in `deploy.md` (`docker image inspect`)

Rows marked `remote`/`production` are reported as `UNKNOWN`; the local machine cannot prove them.

## Backup and restore

`pmm backup` creates a tarball of the project directory (including `.git`), excluding derived data, dependencies, and caches. It writes a manifest with size, SHA-256, HEAD, and dirty-file count. Before packing, it generates `.pmm/handoff/connections.md`, a secret-free connection snapshot.

`pmm restore` extracts into an empty directory, reports HEAD and dirty state, and runs `pmm verify`.

## Security model

- The write path is the boundary: `pmm commit` scans staged diffs; `pmm audit` scans tracked and untracked text files.
- `.pmm/auditignore` is an explicit allowlist for test fixtures.
- Credentials are stored as locations only. `pmm infra verify` reads a password file, extracts the value after `user:` if present, writes a 0600 temporary file, and deletes it.
- Hooks and automations execute local commands only.

## Failure behavior

- A missing `.pmm/` is an error for project commands, never a silent no-op.
- Capture failures leave no partial record; the next hook or `pmm maintain` retries.
- A broken backup fails restore before producing a half-restored tree.
- `verify` exits non-zero on integrity problems; `audit` exits non-zero on secrets or duplicate IDs.
