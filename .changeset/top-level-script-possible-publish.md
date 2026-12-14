---
---

CI-only: the release conformance checker now reports a script named by an explicit run form (`npm run`, `pnpm run`, `yarn run`) that no `package.json` defines, in a job holding `id-token: write`, as a possible publish, unless `--if-present` is given. A bare `pnpm <word>` or `yarn <word>` is treated as a package binary call. `--filter` and `-r` selections are resolved against the workspace packages, and `cd` and `working-directory` are followed. Anything the check cannot resolve exactly (an expression, a `cd` it cannot follow, a checkout path, a walk limit, or a callable workflow whose only trigger is `workflow_call` with no caller in the repository) is a notice reading `could not resolve <script>: <why>`. No package ships (empty changeset).
