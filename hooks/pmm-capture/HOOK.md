---
name: pmm-capture
description: "Capture project memory from real OpenClaw sessions (code, ops, troubleshooting) after each reply"
metadata:
  {
    "openclaw": {
      "events": ["message:sent", "command:new", "command:reset", "session:auto-reset", "session:compact:before"],
    },
  }
---

# PMM capture

Fire-and-forget capture: on a completed assistant reply (and on session
boundaries), spawn `pmm capture` for that session. The CLI reads the session
trajectory, extracts tool calls and outcomes, and writes a project record when
the work is meaningful.

- Never blocks the reply: the handler spawns a detached process and returns.
- Debounced inside the CLI (20s per session).
- Only writes when a `.pmm` project is detected from the commands' `cd` paths
  or written file paths.
- Code commits with `PMM-Record` are skipped (already co-committed); commits
  without a record get a retroactive record linked by SHA.
- Ops-only work (docker/systemctl/curl/deploy/backup) is recorded even with no
  code change.
