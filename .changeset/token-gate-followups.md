---
---

CI-only: the release workflow conformance check now treats a `pnpm/action-setup` `run_install` as an install like a `run:` line, in a job that publishes with `id-token: write` or an npm token (any such install fails, whatever its flags) and in a job that does not (it is confined only when every entry carries `--ignore-scripts` and `--ignore-pnpmfile` with nothing turning either back off); reads a backslash-escaped `--no-dry-run` as a live publish; reads the publish input of `changesets/action` under both its names (`publish` and `publish-script`) and its version input under both (`version` and `version-script`), passing a version input only when it is the plain `changeset version` command (`pnpm`, `pnpm exec` and `npx` forms included) (empty changeset — no package ships).
