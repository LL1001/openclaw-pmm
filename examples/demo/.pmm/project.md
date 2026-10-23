---
id: project-demo
type: doc
project: demo
title: Demo Service
updated: 2026-01-15T09:00:00+08:00
---

# Demo Service

A small HTTP service used to demonstrate how PMM records a project. It exposes `/healthz` and a single API resource.

## Identity

- Repository: `/srv/demo`
- Compose: `compose.yaml`
- Owner: platform team
- Production: `demo.example.com` (via `bastion.example.com`)

## Boundaries

- Does: serve the demo API, persist records in SQLite.
- Does not: handle authentication for third-party clients, store credentials in the repository.

## Components

| Component | Path | Purpose |
| --- | --- | --- |
| API | `src/api.ts` | HTTP routes |
| Worker | `src/worker.ts` | background jobs |
| Migrations | `migrations/` | SQLite schema |

## Navigation

- Run: `deploy.md`
- Environment: `environment.md`
- State: `status.md`
- Decisions: `decisions/`
- Records: `devlog/`
