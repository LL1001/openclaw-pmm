---
id: status-demo
type: status
project: demo
title: Current state
updated: 2026-01-15T12:00:00+08:00
---

# Current state

## done

- 2026-01-15: `/healthz` endpoint added and recorded (`devlog/2026-01-15-1200-add-health-endpoint.md`).
- SQLite migration runner in place.

## doing

- None.

## todo

- [ ] Add request timeout to the worker.
- [ ] Document the retry policy.

## issues

- Worker is single-process; no horizontal scaling.
- Production access requires the bastion; verify status is recorded in `environment.md`.

## next

- Add a liveness probe to the deployment check.
- Keep `status.md` short; move long notes to `devlog/`.
