---
---

CI-only: adds a verification script that downloads exact versions of Bun and Claude Code, checks each against a SHA-256 committed in this repository, and returns their paths, and adds a second script that regenerates the hash file from the pinned action's source. No caller changes required (empty changeset: no package ships).
