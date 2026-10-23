---
id: adr-0001-git-native-memory
type: adr
project: demo
date: 2026-01-15T09:10:00+08:00
status: accepted
commits: []
supersedes: null
tags: [memory, git]
---

# ADR-0001: Keep project memory in the repository

## Background

Project knowledge lived in chat history and a separate wiki. Both drifted from the code, and a new session could not tell which version a note described.

## Options

| Option | Pros | Cons |
| --- | --- | --- |
| A. Separate wiki | Familiar | Drifts; needs sync; no version pairing |
| B. Database-backed notes | Queryable | Not portable; not reviewable |
| C. `.pmm/` in the repository | Same version as code; reviewable | Requires commit discipline |

## Decision

Use C. `.pmm/` is committed with the code, and PMM only stores intent and state — never diffs or snapshots.

## Consequences

- Any commit can be read together with its archive: `git show <sha>:.pmm/`.
- Code and notes can be restored together.
- A commit that changes code without updating `.pmm/` is visible in `pmm verify`.
