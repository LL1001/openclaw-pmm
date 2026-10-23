---
id: deploy-demo
type: doc
project: demo
title: Deploy and run
updated: 2026-01-15T09:00:00+08:00
---

# Deploy and run (Demo Service)

## Prerequisites

- Docker + Compose
- `/etc/demo/env` present (mode 0600)
- For production: SSH access through `bastion.example.com`

## Quick start

```bash
cd /srv/demo
docker compose up -d
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/healthz   # 200
```

## Start / stop / restart

```bash
cd /srv/demo
docker compose restart
docker compose down
```

## Verify

```bash
docker ps --format '{{.Names}} {{.Status}}' | grep demo
curl -s -w '\n%{http_code}\n' http://127.0.0.1:8080/healthz
docker logs --tail 50 demo-api
```

Expected: `{"ok":true}` and HTTP `200`; worker logs show no retry storm.

## Remote check (production)

```bash
ssh -J bastion.example.com -p 2222 deploy@demo.example.com
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/healthz
```

## Backup

```bash
tar czf /backups/demo-$(date +%F).tgz -C /srv --exclude=demo/data demo
```

## Rollback

```bash
# image-level: set the previous tag in compose.yaml, then
docker compose up -d
# data-level: stop, restore the backup, start
```

## Troubleshooting

| Symptom | Action |
| --- | --- |
| `8080` not listening | `docker logs demo-api`; check `/etc/demo/env` |
| health returns 500 | inspect `demo.db` permissions and disk space |
| SSH through bastion fails | verify `ProxyJump` / `-J` target is reachable |
