---
id: architecture-demo
type: doc
project: demo
title: Architecture
updated: 2026-01-15T09:00:00+08:00
---

# Architecture (Demo Service)

## Stack

| Layer | Choice | Notes |
| --- | --- | --- |
| Runtime | Node.js 20 | ESM |
| HTTP | Fastify | JSON API |
| Storage | SQLite | file at `/data/demo.db` |
| Packaging | Docker Compose | single app container |

## Modules

| Module | Path | Responsibility |
| --- | --- | --- |
| API | `src/api.ts` | routing, validation |
| Worker | `src/worker.ts` | retry queue |
| Config | `src/config.ts` | environment parsing |

## Data flow

```text
client → API → SQLite
             ↘ worker queue (in-process)
```

## Constraints

- No secrets in the repository; configuration is read from `/etc/demo/env`.
- The worker is single-process; horizontal scaling is out of scope.
