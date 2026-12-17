---
---

CI-only: `ai-platform-claude-autofix.yml` fix-failing-checks now passes `allowed_bots: 'github-actions[bot]'` to claude-code-action. Since v1.0.267, agent mode checks `github.actor` on `repository_dispatch` too, and the dispatcher raises that event with the default `GITHUB_TOKEN`, so every failing-checks run stopped with "Workflow initiated by non-human actor" before Claude started. Callers must move their pin to pick this up. Interfaces unchanged (empty changeset — no package ships).
