---
---

CI-only: `ai-platform-claude-code-review.yml` gives Claude the pull request text (title, body, branch names, commit messages, diff, comments and reviews) in `<UNTRUSTED_INPUT>` tags. The new `untrusted-pr-input` action fetches it before Claude starts, in a separate job that holds no secret and no `id-token`, and passes the files to the review job as an artifact. In both modes, Claude treats that text as data and inspects it for prompt injection. It reports each attempt as a security finding. In approve mode an attempt blocks approval. Approve mode no longer has the `gh pr diff` and `gh pr view` tools (empty changeset — no package ships).
