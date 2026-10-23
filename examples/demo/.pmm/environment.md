---
id: environment-demo
type: doc
project: demo
title: Environment
updated: 2026-01-15T09:00:00+08:00
---

# Environment (Demo Service)

> **Demo data only.** Nothing in this file has been contacted or verified. The status column is illustrative.

## Hosts

| Host | Address | Purpose |
| --- | --- | --- |
| demo-prod | 192.0.2.10 | production |
| demo-local | 127.0.0.1 | local development |

## Servers (connections)

| Name | SSH alias/address | User | Port | Jump | Deploy dir | Status |
| --- | --- | --- | --- | --- | --- | --- |
| demo-prod | demo.example.com | deploy | 2222 | bastion.example.com | /srv/demo | demo only — not verified |
| demo-local | local | root | — | — | /srv/demo-dev | local example — not verified |

## Ports and services

| Service | Port | Container/process | Health check |
| --- | --- | --- | --- |
| demo-api | `8080` | `demo-api` | `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/healthz` → 200 |
| demo-worker | internal | `demo-worker` | `docker logs --tail 20 demo-worker` |

## Paths

- Application: `/srv/demo`
- Data: `/srv/demo/data` → `/data`
- Configuration: `/etc/demo/env` (mode 0600, not versioned)

## Credentials

| Credential | Location | Note |
| --- | --- | --- |
| API token | `/etc/demo/env` | value never recorded |
| SSH access | owner-managed key or password file | path only, never the value |

## Volatile items

- Image tags and ports can change; confirm with `docker ps` and `ss -lntp` before acting.
- The jump host is required for production; use the alias from `~/.ssh/config` when available.
