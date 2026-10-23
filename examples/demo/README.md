# Demo project archive

This is a **sanitized, illustrative example** of what PMM writes into a repository. Every host, path, and identifier is fictional, and **no connection is verified**:

- `192.0.2.10` is TEST-NET-1, reserved for documentation.
- `example.com` is reserved for examples.
- No real credentials, IPs, or customer data appear here.

Inspect it with PMM:

```bash
cd examples/demo
pmm context
pmm show HEAD 2>/dev/null || true
```

The archive demonstrates:

- `project.md` — identity and boundaries
- `architecture.md` — modules and data flow
- `environment.md` — services plus a connection table with a jump host
- `deploy.md` — start, verify, rollback
- `status.md` — current state
- `decisions/ADR-0001-git-native-memory.md`
- `devlog/2026-01-15-1200-add-health-endpoint.md`

Nothing here is generated at install time; it is a static sample.
