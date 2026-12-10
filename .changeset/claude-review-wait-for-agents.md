---
---

CI-only: comment-mode `apps-claude-code-review.yml` now waits for its review agents (background agents are turned off for that step), so a review no longer finishes with nothing posted while its agents are still running. The `claude-review` job is capped at 20 minutes (empty changeset, since no package ships).
