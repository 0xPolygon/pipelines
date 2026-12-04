---
---

CI-only: the release workflow conformance check now fails a `pnpm/action-setup` `run_install` list that turns `--ignore-scripts` or `--ignore-pnpmfile` back off, fails a job with `id-token: write` whose `run_install` installs with scripts on or without `--ignore-pnpmfile`, reads a backslash-escaped `--no-dry-run` as a live publish, passes a `changesets/action` `version` input only when it is the plain `changeset version` command (`pnpm`, `pnpm exec` and `npx` forms included), and no longer reads `publish-script` as an input of `changesets/action` (empty changeset — no package ships).
