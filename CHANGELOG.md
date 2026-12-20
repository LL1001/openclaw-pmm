# Changelog

## Unreleased

- Removed reply-time capture and automatic commits. Update the CLI and skill and disable old capture jobs.
- Isolated project resolution and same-name registry entries. Backfill now produces unstaged drafts.
- Enforced tar exclusions, manifest verification and staged restore. Restored single-file Git recovery.

## v1.0.0 — 2026-10-23

Initial public release.

- Git-native project memory in `.pmm/` with co-committed code and archive.
- Bounded recovery brief (`pmm context`, `--deep`, `--at <sha>`).
- Structured commit trailers and commit ↔ record tracing.
- Automatic capture from OpenClaw session trajectories (no LLM calls), with deduplication and retroactive backfill.
- Live verification of documented ports, containers, and HTTP health.
- Backup/restore with checksum manifest and connection snapshot.
- Infrastructure registry with SSH config reuse and jump-host support.
- Audit for secrets, duplicate IDs, archive growth, and missing records.
- Test suites: run, capture, ops, stability (82 assertions).
