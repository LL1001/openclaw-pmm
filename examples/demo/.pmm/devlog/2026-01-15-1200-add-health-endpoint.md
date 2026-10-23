---
id: devlog-2026-01-15-1200-add-health-endpoint
type: devlog
project: demo
date: 2026-01-15T12:00:00+08:00
commits: [a1b2c3d]
commit_before: 9f8e7d6
commit_after: a1b2c3d
branch: main
files: [src/api.ts, test/health.test.ts]
confidence: high
source: manual
session: demo-session
supersedes: null
tags: [api, health]
---

# Add `/healthz` endpoint

## Goal

Provide a public liveness probe for the deployment pipeline without weakening authentication on other routes.

## Changes

- `src/api.ts`: register `GET /healthz` before the authenticated router; return `{"ok":true}`.
- `test/health.test.ts`: assert `200` without a token.

## Verification

```bash
curl -s -w '\n%{http_code}\n' http://127.0.0.1:8080/healthz
# {"ok":true}
# 200
npm test   # 18/18
```

## Decisions / issues

- The endpoint is intentionally unauthenticated; it exposes no version or configuration.
- Other routes keep the existing auth middleware.

## Next

- Add the same probe to the deployment check and to `deploy.md`.
