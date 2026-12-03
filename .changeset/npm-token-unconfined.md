---
---

CI-only: the release workflow conformance check now recognises `semantic-release`, `release-it` and `np` as publishes, so a job that holds an npm token, installs or builds and runs one of them fails `publisher/token-with-code`, which still cannot be waived. A new rule, `publisher/npm-token-unconfined`, fails a job that holds an npm token without publishing when code in the job can reach it (job or workflow `env`, `$GITHUB_ENV`, a shared `.npmrc`, or a step that runs anything but an install with `--ignore-scripts`, and `--ignore-pnpmfile` for pnpm). A token confined to such installs stays a notice. A code-owner-reviewed marker can waive the new rule. The description of `publisher/token-with-code` now says what it checks. It ships no package.
