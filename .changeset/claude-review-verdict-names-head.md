---
---

CI-only: comment-mode `apps-claude-code-review.yml` no longer passes when the review stops without reading the change. The review command now skips its eligibility step (the job already runs only on open, non-draft pull requests), and a step after the review passes the check only when the run left a review on the head commit (its no-issues summary comment, or inline comments on that commit); GitHub API calls in that step are retried on a server or network error. It then posts a comment that names the head commit; otherwise the check fails. Reviews of one pull request no longer run at the same time: a newer head cancels the review of an older one (empty changeset, since no package ships).
