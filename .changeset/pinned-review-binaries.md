---
---

CI-only: adds a composite action that downloads exact versions of Bun and Claude Code, checks each against a SHA-256 committed in this repository, and returns their paths, with a script that regenerates the hash file from the pinned action's source. No caller changes required (empty changeset: no package ships).
