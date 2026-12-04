---
---

Claude autofix now requires write access for human requesters and an explicit list of allowed bots.

`ai-platform-claude-autofix.yml`: the `allowed_bots` input now defaults to the empty string instead of `'*'`, so no bot can trigger an autofix run unless its login is named. Callers that relied on the old default must list their bots (for example `allowed_bots: 'my-reviewer[bot]'`); `'*'` is still accepted when set deliberately. A human requester now passes only with write, maintain or admin permission on the repository, read through the permission API, in the review-feedback job, the check dispatcher and the failing-checks job. An API error, an empty answer or an unexpected value refuses the run.

The failing-checks job now sets `CLAUDE_BRANCH` to the pull request's head branch, so the agent's commit tool writes to that branch instead of the branch the dispatch run started on. The job also records the default branch head before the agent runs and fails with an error if it moved by the end of the run. Both jobs now refuse a pull request whose head branch name is empty, starts with `-`, contains `..`, or uses any character outside `A-Za-z0-9._/-`, because the agent action places the branch name unencoded into API URLs.
