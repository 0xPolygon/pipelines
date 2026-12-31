# pipelines

Shared CI/CD workflows and composite actions for Polygon repositories.
The contents fall into two families:

- **Apps Team reusable workflows + composite actions** — prefixed
  `apps-*.yml` in `.github/workflows/` and living under `.github/actions/`.
  Migrated here from `0xPolygon/apps-team-workflows` so that
  public-visibility consuming repos can call them directly (GitHub
  forbids private → public workflow calls).
- **Shared org infrastructure workflows** — image release, versioning,
  security scanning, and legacy AWS/ECS deploys used by services across
  the orgs.

All workflows here are `on: workflow_call`. Consumers supply the event
trigger via a thin trigger file in their own repo.

---

## Apps Team shared workflows

### Reusable workflows

Called via
`uses: 0xPolygon/pipelines/.github/workflows/<name>.yml@main` (or via a
local copy for public repos that prefer vendored workflows). Each runs
in its own separate GitHub Actions job with its own runner.

| Workflow | Purpose | Required secrets |
|----------|---------|-----------------|
| `apps-ci.yml` | Lint, typecheck, and test on PRs | _(none)_ |
| `apps-changeset-check.yml` | PR gate: requires a changeset (posts/deletes instructions comment) and that intra-workspace dependencies use `workspace:` | _(none)_ |
| `apps-codegen-drift-check.yml` | PR gate: runs `pnpm -r --include-workspace-root run --if-present codegen-drift-check` (no-op when no package defines the script) | _(none)_ |
| `apps-npm-release.yml` | Changesets release pipeline in jobs `version` (release PR), `build` (pack tarballs), `attest` (build provenance attestation per tarball), `publish` (verifies each attestation, then an approval-gated npm publish via the `npm-publish` environment), `collect-tags` (3.x only: create the local tags with no write token), `finalize` (git tags and GitHub Releases), plus on-demand snapshot publish via the `snapshot_tag` input and an opt-in `version_script` input. See [npm release](#npm-release-what-a-consuming-repository-must-configure) | `CHANGESET_RELEASE_BOT_APP_ID`, `CHANGESET_RELEASE_BOT_APP_PRIVATE_KEY` |
| `apps-release-conformance.yml` | PR and merge-queue gate: checks that a repository's npm release workflows follow the shared release standard. Also callable with `workflow_call`. See [Release workflow conformance](#release-workflow-conformance) | _(none)_ |
| `apps-docker-release.yml` | GCP image push on version tag (delegates to `gcp_pipeline_release_image.yaml`) | `build_params_gh_secret_keys` |
| `apps-static-deploy.yml` | Build a static site and deploy it to Cloudflare Workers with wrangler, in two jobs: `build` (no secret; uploads the built assets, and the bundled Worker when there is one) and `deploy` (runs in the GitHub environment named by the caller, with a wrangler pinned by this repository, in a directory that holds only the configuration the guard wrote from the site's wrangler configuration, the built site and the bundled Worker; the Cloudflare credential reaches the deploy step only). Production deploys only from a release tag. See [Static deploy](#static-deploy-what-a-consuming-repository-must-configure) | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` |
| `apps-pr-labeler.yml` | Labels `.github/`-only PRs as `do-not-notify`; removes label when non-`.github/` changes are added | _(none)_ |
| `apps-slack-merge-notify.yml` | Posts a Slack Block Kit message when a PR is merged | `SLACK_WEBHOOK_URL` |
| `apps-claude-code-review.yml` | Automated Claude Code PR review | `CLAUDE_API_KEY` |
| `apps-claude.yml` | Interactive Claude Code agent (triggered by @claude mentions) | `CLAUDE_API_KEY` |
| `apps-agent-review.yml` | PR check: reviews a pull request that changes text that agents interpret, posts the review as one comment on the pull request and sets the check from the review's verdict; ends at once, with success, on any other pull request. See [Agent review](#agent-review) | `CLAUDE_API_KEY` |

Trigger file examples for each of the above live alongside them as
`apps-*-trigger.yml` (for example `apps-changeset-check-trigger.yml`) and also
serve as canonical templates for consuming repos.

The trigger files here call workflows and actions by local `./.github/...`
paths because they also run in this repository. A consuming repository
replaces each local path with the `0xPolygon/pipelines/...` form. The one
exception is `apps-agent-review-trigger.yml`, which holds no local path; see
[Agent review](#agent-review).

### Composite actions

Called via `uses: 0xPolygon/pipelines/.github/actions/<name>@<40-hex-sha> # main` as a
**step** inside a job, pinned to a full commit SHA that Dependabot's
`github-actions` updates keep current (monthly, grouped). A fix to a composite
action reaches consumers at their next bump; an urgent fix is a coordinated bump. Composite actions run in the calling job's
environment — they inherit the job's `env:` block, runners, and file
system state automatically. The checkout inside `actions/ci`, `actions/docker-test`
and `actions/check-dockerfile` sets `persist-credentials: false`, so it leaves no git
credential on disk for later steps; a step that needs git authentication has to be given a
token explicitly. One workflow keeps the checkout credential as a named exception: that job's action needs it for its first fetch.

| Action | Purpose | Has compiled dist? |
|--------|---------|-------------------|
| `actions/ci` | Checkout, install, lint, typecheck, test | No — pure shell |
| `actions/check-dockerfile` | Pre-flight gate: resolve a changeset tag and report whether the package ships a Dockerfile | No — pure shell |
| `actions/check-workspace-protocol` | Fail when a workspace package depends on a sibling through a plain version range instead of `workspace:` | No — dependency-free Node script |
| `actions/docker-test` | Resolve service from tag, build image, start container, run tests, stop | No — pure shell |
| `actions/npm-pack` | Pack every public workspace package whose version is not on npm into tarballs and write `manifest.json`; holds no publish credential | No — dependency-free Node script |
| `actions/npm-publish-tarballs` | Publish the tarballs listed in `manifest.json` after checking each file's SHA-256 and the npm client version, then verify every publish by reading all versions back from the registry (staged publishing is not supported yet), so tags and GitHub Releases are created only after the version is readable from the registry; needs no checkout or install | No — dependency-free Node script |
| `actions/check-changesets-cli` | Fail unless the repository's resolved `@changesets/cli` is 2.x or 3.x, report which, and on 3.x require an explicit `privatePackages` setting (`true`, `false` or an object with boolean `version` and `tag`) when private packages exist | No — dependency-free Node script |
| `actions/workspace-patterns` | Shared module (not a step): evaluates `pnpm-workspace.yaml` as data (settings-only file or no file = root only; block or one-line list; `!` exclusions; `dir/*`, `dir/**`, `*` inside a segment such as `pos-*` or `packages/app-*`, literal paths; each shown to match `pnpm ls -r` exactly: a wildcard never matches a dot-prefixed directory, and `dir/**` includes `dir`) and throws on any other pattern shape, including mid-path `**`, `?`, `[..]`, `{..}` and extglobs; used by `check-changesets-cli` (version job, before a release PR) and `validate-tags` (finalize, 3.x only; spawns no process). The 2.x end-state check lists packages with `pnpm ls` and the ignore-pnpmfile option, so it never depends on a layout shape | No — dependency-free Node script |
| `actions/tag-and-release` | `@changesets/cli` 3.x: run `changeset git-tag` with no token in the `collect-tags` job, validate the resulting tags file with plain Node, then push the tags and create a GitHub Release for each in `finalize`; holds no publish credential | No — dependency-free Node script |
| `actions/check-version-script` | When the version hook is enabled, fail unless the root `package.json` defines `ci:version` | No — dependency-free Node script |
| `actions/check-release-head` | Report whether a release run with changesets pending has been replaced by a newer push to its branch, so it leaves the release PR alone | No — dependency-free Node script |
| `actions/release-guard` | Fail unless the run is a push to the repository's default branch | No — dependency-free Node script |
| `actions/static-deploy-guard` | Checks used by `apps-static-deploy.yml`: the run may deploy to the named environment (production only from the release tag `<name>@<version>`), the build-time values are well formed, the wrangler configuration uses only settings a static site may use, and the directory the deploy runs in holds only a configuration the guard wrote from them, the built site and the bundled Worker, with no `.env` file for wrangler to load and no `package.json` or `tsconfig.json` in it or above it | No — a Node script; its configuration parsers come from the pinned wrangler package's install |
| `actions/check-release-tags` | Confirm the end state of a release run, read through the GitHub REST API: every package in `manifest.json` and every created tag has its git tag and, where a changelog applies, a GitHub Release. Created tags come from the `publishedPackages` output of `changesets/action` on 2.x (private packages included, validated strictly, never read from a local clone: `changeset tag` creates annotated tags that git refuses without a committer identity, and the CLI reports the tag either way) and from the tags file on 3.x; each must be on the remote at the run's commit. On `@changesets/cli` 3.x also every expected tag, and a package published in the run must be tagged at the run's commit | No — dependency-free Node script |
| `actions/check-cli-major` | Fail unless the detected `@changesets/cli` major is exactly 2 or 3 (and, when given an `expected` major, equal to it), so an empty or unexpected detector output cannot select no arm | No — dependency-free Node script |
| `actions/release-conformance` | Check a repository's npm release workflow files against the shared release standard; reads files only | Yes — ncc bundle |
| `actions/slack-notify` | Post Slack Block Kit message from `pr.json` | Yes — ncc bundle |
| `actions/upsert-changeset-comment` | Post or remove changeset nag comment on a PR | Yes — ncc bundle |

### `actions/ci`

Runs `pnpm run lint`, `pnpm run --if-present typecheck`, and `pnpm run --if-present test`
in the calling job. Because it runs as a step (not a separate runner), any env vars
composed from secrets in the trigger's `job.env:` block are automatically available
to `pnpm test` — no secret-passing mechanism needed:

```yaml
jobs:
  ci:
    name: CI - lint / typecheck / test
    runs-on: ubuntu-latest
    env:
      MY_RPC: https://rpc.example.com?token=${{ secrets.MY_TOKEN }}
    steps:
      - uses: 0xPolygon/pipelines/.github/actions/ci@<40-hex-sha> # main
```

Repositories with no test env var requirements omit the `env:` block entirely.

### `apps-codegen-drift-check.yml`

A discrete PR gate for "edited the schema but forgot to regenerate" bugs.
Runs `pnpm -r --include-workspace-root run --if-present codegen-drift-check`
across the workspace in topological order. Two patterns both work:

- **Root-only** — a repo with no workspace children (e.g. `apps-team-ops`,
  where `pnpm-workspace.yaml` has no `packages:` field) defines the script
  at the root. `--include-workspace-root` is required so plain `pnpm -r`
  doesn't skip it.
- **Per-package** — a monorepo where each package owns its own check
  (e.g. an orval client that regenerates from a schemas package's
  `openapi.json`). Topological order means schemas regenerate before
  downstream clients — drift produced by one step is visible to the next.

The `codegen-drift-check` convention: regenerate the artifacts in place
and exit non-zero when `git diff` reports any change.

A separate workflow rather than another step in `actions/ci`, so the
failure surfaces under its own PR check name — easy to make a required
status on `main` and trivial to triage at a glance. The `--if-present`
keeps it a fast green no-op for repos that ship no codegen, so the
canonical CI trigger can carry the job even before every consumer has
something to check.

The canonical `apps-ci-trigger.yml` already wires this in as a second
job alongside `lint-typecheck-test` — adopting team-wide is a single
trigger file in each consumer repo, not two.

### `actions/check-dockerfile`

Resolves a changeset tag to a workspace package directory and reports whether
that package contains a `Dockerfile`. Triggers that pay for expensive setup
(Firestore emulator, OIDC auth, fixture seeding) before invoking `docker-test`
use this as a pre-flight to short-circuit library-only release tags
(`spol-contracts-sdk@…`, `spol-db@…`) — the trigger gates every
Dockerfile-dependent step on `steps.gate.outputs.has_dockerfile == 'true'`.

`docker-test` already returns `should_build=false` for the same library case.
It skips right after `actions/checkout`, before `pnpm/action-setup`,
`setup-node`, and the buildx setup run, because it finds the package by the
`name` field in its `package.json` rather than through pnpm. Two or more
`package.json` files with the tagged name fail the step instead of building an
arbitrary one. The pre-flight is still useful when the trigger has setup of its
own that runs before `docker-test`. For triggers with no expensive pre-test steps (e.g. the
`example-rest-api` template) this action is unnecessary; reach for it only
when the trigger has setup that's wasted on a library tag.

Self-contained — does its own `actions/checkout` and `pnpm/action-setup`,
matching the `docker-test` convention. Discovers the package directory via
`pnpm --filter ls --json`, so it works regardless of workspace layout
(`packages/*`, `apps/*`, nested, root-level — anything `pnpm-workspace.yaml`
declares). Outputs `has_dockerfile`, `service`, and `package_dir`.

```yaml
jobs:
  test:
    runs-on: ubuntu-latest
    env:
      FIRESTORE_EMULATOR_HOST: 172.17.0.1:8080
      # ... other env vars
    steps:
      - id: gate
        uses: 0xPolygon/pipelines/.github/actions/check-dockerfile@<40-hex-sha> # main
        with:
          tag: ${{ inputs.tag || '' }}

      - if: steps.gate.outputs.has_dockerfile == 'true'
        run: docker compose -f ./docker-compose.test.yml up -d --wait

      - id: docker-test
        if: steps.gate.outputs.has_dockerfile == 'true'
        uses: 0xPolygon/pipelines/.github/actions/docker-test@<40-hex-sha> # main
        with:
          tag: ${{ inputs.tag || '' }}
          test_vars: FIRESTORE_EMULATOR_HOST # ...
```

### `actions/check-workspace-protocol`

Fails when any workspace package declares a sibling workspace package in
`dependencies`, `devDependencies` or `optionalDependencies` with a range that
does not start with `workspace:`. `changeset version` leaves `workspace:`
ranges alone and pnpm replaces them with real versions at publish, so the
lockfile committed with a release PR stays current and the release job can
install it frozen. A plain range on a sibling breaks that: pnpm resolves it
from the registry instead of the repo, and the frozen install fails once the
range is bumped. `peerDependencies` are exempt, since a semver peer range is
how a published library states which sibling versions it supports.

Runs in both `apps-changeset-check.yml` (so the PR fails first) and the
`apps-npm-release.yml` `version` job (before its frozen install). It expects a
checked-out repo with pnpm and Node set up, and needs no `pnpm install`. The
script has no dependencies, so it ships as plain source in the action
directory rather than as a compiled bundle.

### npm release: what a consuming repository must configure

`apps-npm-release.yml` runs from a push to the default branch only; any other
event with an empty `snapshot_tag` fails. Its jobs are `version`, `build`,
`collect-tags` (3.x only), `attest`, `publish` and `finalize` (formerly a single `release` job, so anything keyed
on the old job name needs updating). A repository with only private packages
skips `publish` and is tagged by `finalize` without any approval.

- **`@changesets/cli` 2.x or 3.x.** The workflow reads the resolved
  `@changesets/cli` major from the installed repository and runs the matching
  arm; any other major fails the `version` and `finalize` jobs, including
  runs that publish nothing. See "Moving to `@changesets/cli` 3.x" below.
  After a run that had something to tag, `finalize` checks that each package
  published or tagged in the run has a git tag, and a GitHub Release when
  changelogs are enabled (`.changeset/config.json` `changelog` is not `false`)
  and the package has a `CHANGELOG.md`, because changesets creates a Release
  from the changelog and none without it. The release fails when it had
  something to tag and a tag or Release is missing, also when nothing was
  published. Re-running the `finalize` job is safe: it passes once the tags
  and Releases exist. Re-running the failed job is the safe recovery: on 3.x a
  re-run also creates a Release that is missing for a tag already at the run's
  commit, and the end-state check fails while one is still missing.
- **`publishConfig.access`.** Set it to `public` on every public package. A
  public package that resolves to restricted access fails the pack step.
- **Public npm registry only.** Every registry lookup and publish names
  `https://registry.npmjs.org/` explicitly. A selected package that sets
  `publishConfig.registry`, or a scoped `publishConfig."<scope>:registry"`, to
  any other registry fails the pack step and, checked again on the tarball's
  own `package.json`, the publish job before anything is published.
- **Root as a workspace member.** As in changesets, the root package is
  published only when the repository is a single package, or when
  `pnpm-workspace.yaml` (or `workspaces`) lists the root itself (`.`).
- **Node.** The `publish` job uses an exact Node version pinned by the
  workflow, not the repository's `.nvmrc`, and its bundled npm must meet the
  trusted-publishing minimum.
- **Lifecycle scripts.** `build` runs `prepublishOnly` (if present) and
  `pnpm pack`, which runs `prepack` and `prepare`. A package's `publish` and
  `postpublish` scripts do not run. The publish step runs with
  `--ignore-scripts`. Packing happens with nothing in the workspace but the
  repository: the workflow's own checkout is removed first, and the pack step
  fails if a tarball contains a `.pipelines/` path.
- **`ignore` (3.x).** On `@changesets/cli` 3.x, packages listed under `ignore` in
  `.changeset/config.json` are neither packed nor tagged; on 2.x `ignore` does not change the pack.
- **`npm-publish` environment.** Create it in the repository with required
  reviewers, "prevent self-review" on, administrator bypass off, and
  deployment branches limited to the default branch. The workflow does not
  create or configure the environment; verify it with
  `scripts/check-publish-environment.sh <owner>/<repo>`. The script cannot
  check two conditions, which need a human: that the required reviewers hold
  no npm publish rights, and that only organisation admins can edit the
  environment's protection rules. The release trigger grants `actions: read`
  so the release workflow can read the `npm-publish` environment's protection
  rules.
- **Trust config.** Each package's npm trusted-publisher configuration names
  the repository's release trigger workflow file and the environment
  `npm-publish`. Verify the environment with the script **before** recreating
  a package's trust config with the environment pin. Once a package's trust
  config names the environment, the snapshot path (which runs without an
  environment) fails for that package until the snapshot path changes.
- **Two people per release.** With self-review prevented, the person whose
  merge started the run cannot approve the publish. If another push lands
  while a release waits for approval, a second approval request can appear
  for the same versions; the second run finds them already published and
  skips them.
- **Publishes run one at a time, normally in arrival order.** The `publish`
  job (only that job) shares one concurrency group per repository and ref with
  `queue: max` and `cancel-in-progress: false`; GitHub keeps up to 100 pending
  publishes. GitHub says queue ordering "is not guaranteed", so the dist-tag
  choice below, not the order, is what protects `latest`. A run waiting for
  approval is expected to keep its place in the group, but GitHub does not
  document this; it will be confirmed on a real run. If it holds, a publish
  left awaiting approval holds the repository's publish queue: approve or
  reject the oldest pending one first, or later publishes wait behind it. The
  `version` job and
  releases with nothing public to publish never wait on it. The `version` job
  has its own group, so release PR updates also run one at a time; a run that
  a newer push has replaced leaves the release PR to the newer run, which
  assumes that run writes it: if it does not run or fails first, the release PR
  stays stale until the next push (no publish is affected), so re-run the run
  for the newest commit. Runs on different
  refs are not serialized, and the registry's package document can lag a
  fresh publish, so a publish that starts immediately after another may still
  read a stale `latest`.
- **Dist-tags are chosen at publish time.** Just before each `npm publish`
  the registry's current `latest` is read (unauthenticated), and the tag is
  passed with `--tag`; no dist-tag is changed afterwards. Releases approved
  out of order do not move `latest` backwards, except in one narrow case: the
  registry's package document can lag a fresh publish, so a publish straight
  after another may read a stale `latest`. A failed read is tried three times
  (with a short wait) before that package fails closed; only a network error,
  a timeout or a 5xx is retried, so a 403 or 429 fails at once. When the
  registry hangs, each attempt can run to its 30 s timeout, so a package can
  wait about 96 s (3 × 30 s plus the 2 s and 4 s waits) before its publish,
  and a release of a dozen or more packages could reach the publish job's
  20-minute limit; that fails closed, and a re-run skips what was published.
  A stable version above `latest` (or any stable version while `latest` is a prerelease), or a
  package's first publish, gets `latest`. An older (or
  equal) stable version gets `previous`; `previous` always names the most recently
  published older stable version. A prerelease never gets `latest`: it keeps the tag recorded at pack time (changesets' pre tag; when only
  prereleases have been published so far, the manifest's `preTag` from
  `.changeset/pre.json` is used instead), and fails if neither is available. A recorded tag other than `latest` is kept; an
  explicit `latest` cannot be told from the default, so an older stable version
  still gets `previous`, and a prerelease fails. If
  the registry cannot be read, nothing is published for that package. The
  read-back checks the version document and its integrity, so a version
  published under `previous` passes it like any other.
- **A non-highest Release is not left as Latest.** After a run creates
  at least one Release, on either `@changesets/cli` major (a push with
  nothing to release never touches Latest),
  `finalize` checks the release tags and then judges the current Latest Release from current state:
  if it is its package's highest stable version (from the package's tags;
  per package, so multi-package repositories need no primary package) it
  stays. Otherwise Latest goes to the Release recorded before the run if that
  is still its package's highest stable version, else to that package's
  highest stable tag that has a Release (falling down the tags past any
  without one), else it is left unset. A Latest whose tag is not a version tag
  is left alone. A re-run of a `finalize` whose correction failed creates no
  new Release, so it does not run the correction again and goes green with
  Latest still wrong; a wrong Latest can be set by hand, or waits for the next
  release. The decision uses current state, so the next release's `finalize`
  repairs a wrong Latest,
  including the rare case where two `finalize` runs overlap tightly and leave
  an older Release as Latest. Git tags are not changed.
- **Artifact retention.** The tarballs are kept for 7 days. If approval or a
  re-run of `finalize` comes later, re-run all jobs to pack them again.
- **Version hook (`version_script`, default `false`).** Set the input to
  `true` to have the `version` job run `pnpm run ci:version` from the root
  `package.json` in place of the default `changeset version`. It is never
  detected automatically. The job fails, before the release token is minted,
  if the script is missing, and the script must itself run `changeset
  version`. `ci:version` is release-path code that runs with the release app
  token, like changesets' configured plugins, and is reviewed like the
  workflow. Only the `version` job runs it; that job has no `id-token`
  permission. The `snapshot` job does not run the hook; it uses plain
  `changeset version --snapshot`. Pass a YAML boolean `true`, not a string; a
  string expression is not supported.
- **Attestations (`attestations: write`).** The `attest` job records a build
  provenance attestation for each packed tarball; it checks out no repository
  code and installs nothing, and holds only `id-token: write` and
  `attestations: write`. Before it publishes anything, `publish` (which holds
  `attestations: read`) runs `gh attestation verify` on every tarball, bound to
  the calling repository, the commit and ref being released, and this
  workflow at the exact commit the run uses. Any failure publishes nothing, and
  `finalize` tags only when `attest` and `publish` both succeeded (or both were
  skipped because there was nothing to publish). The calling job in the trigger must
  grant `attestations: write`; without it the run fails at startup.
  What it proves: the bytes `publish` uploads are the bytes that passed through
  this workflow's `attest` job at this commit. It is not npm provenance, which
  npm records separately at publish. Snapshot publishes (`snapshot_tag`) are
  not attested: that path packs and publishes in one job, so there is no
  hand-off between jobs to protect.
- **Trigger permissions.** Copy `apps-npm-release-trigger.yml`;
  the calling job's `permissions` must cover every scope the called jobs request.

### Moving to `@changesets/cli` 3.x

No trigger change is needed: the workflow picks its arm from the installed
CLI, so a repository moves by changing its own dependencies and config.

- Set `privatePackages` explicitly in `.changeset/config.json`: `true`,
  `false`, or an object with boolean `version` and `tag`, for example
  `"privatePackages": { "version": true, "tag": true }`. 3.x neither versions
  nor tags private packages by default, so services would never be tagged. A
  repository with private packages and no explicit setting fails early.
- Use `@changesets/changelog-github` 1.x with the 3.x CLI.
- The 3.x CLI needs Node `^22.11 || ^24 || >=26` and pnpm `>=10.0.0`.
- A push whose pending changesets are all empty opens no release PR on 3.x.
  The empty changesets are consumed with the next real one.
- A peer-dependency bump is a patch bump for the dependents.
- The tag command is `changeset git-tag`; the `collect-tags` job runs it with
  a read-only token and uploads the tags it created. The `finalize` job
  validates that file against the checkout with plain Node, then
  `actions/tag-and-release` pushes the tags and creates the GitHub Releases.
  The collect step fetches existing tags into its clone, so a package an
  earlier release already tagged is not tagged again on a private repository.
  The validation also holds the file to the repository's configuration, read as
  data: every created tag is also an expected tag, every entry is a workspace
  package, and a package named literally under `ignore`, or a private package
  when `privatePackages` does not turn tagging on, is refused.
- **Repository code while the release token exists.** The `version` job runs
  the repository's release tooling (the changesets CLI and its changelog
  plugin) with the release token available, as it does today, on either CLI
  major. The tag list is produced by a job that runs the repository's
  dependencies; `finalize` validates every entry against the repository before
  creating tags.

### Static deploy: what a consuming repository must configure

`apps-static-deploy.yml` builds a static site and deploys it with wrangler. Copy
`apps-static-deploy-trigger.yml` to `.github/workflows/static-deploy-trigger.yml`, replace the local
`./.github/...` reference with `0xPolygon/pipelines/.github/workflows/apps-static-deploy.yml@main`, set
the tag pattern to your package name, and change `main` under `branches:` to your default branch if it
has another name (staging never deploys otherwise). Leave the `if:` line of the `deploy` job as it is:
it only skips the run in this repository and is always true in yours.

- **When it deploys.** A push to the default branch deploys `staging`. The release tag
  `<package>@<version>` deploys `production`. A manual run deploys the environment you choose; a manual
  production run must be started from a release tag, which is also how you roll back.
- **Environments.** Create a GitHub environment for each stage you deploy. The deploy job runs in it, so
  its reviewers and its allowed branches and tags apply before the credential is used. Limit
  `production` to your release-tag pattern. That limit alone does not stop someone who can push a tag:
  the workflow checks the tag's name against `package.json` at the tagged commit, not who made the tag
  or which branch the commit is on. The real control is required reviewers on the `production`
  environment together with a tag ruleset that restricts who can create tags matching the release
  pattern; configure both. The workflow does not create or configure environments or rulesets.
- **Secrets.** The trigger passes the Cloudflare account ID and API token to the workflow, where they
  are named `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. The names on the right-hand side in the
  trigger (`CF_WORKER_ACCOUNT_ID`, `CF_WORKER_API_TOKEN`) are read in the calling job, which has no
  environment, so they must exist as repository or organization secrets. An ENVIRONMENT secret named
  `CLOUDFLARE_ACCOUNT_ID` or `CLOUDFLARE_API_TOKEN` takes precedence inside the deploy job. Environment
  secrets are recommended: the value is then released only to the job that runs in that environment, and
  never to the build job.
- **wrangler.** The deploy job runs a wrangler pinned by this repository (`.github/actions/static-deploy-guard/wrangler`,
  installed from its own lockfile with no install script), by its absolute path. The pnpm and the Node that
  install and run it are pinned by this repository too. A wrangler in your repository is for local development only:
  the deploy neither installs nor runs it, so your repository's `.npmrc`, `pnpm-workspace.yaml`, lockfile, pnpm, Node
  and wrangler version do not affect the deploy. The wrangler configuration must be exactly one of
  `wrangler.toml`, `wrangler.json` or `wrangler.jsonc` in `working_directory`, and a regular file. It may use only these
  settings, at the top level and under each `env.<name>`: `name`, `main`, `compatibility_date`, `compatibility_flags`,
  `placement` (`mode`, `hint`), `workers_dev`, `preview_urls`, `send_metrics`, `assets` (`directory`, `binding`,
  `not_found_handling`, `html_handling`, `run_worker_first`), `routes`, `route`, `vars` and `observability`. The deploy
  fails on any other setting (settings that name files, modules, rules, a build or a container among them), on a key defined
  twice, on a file that does not parse, and when `assets.directory` is not `assets_directory`. An environment name under `env` is letters, digits, `-` and `_` (starting
  with a letter or digit) and is never the name of a setting such as `vars` or `assets`; a name in `vars` matches
  `[A-Za-z_][A-Za-z0-9_]*`; the keys `__proto__`, `constructor` and `prototype` are refused anywhere. The deploy does not give your
  file to wrangler: it writes the settings that passed, without `main`, as a new `wrangler.json`, and names that file
  explicitly, so no other configuration and no committed `.wrangler/deploy/config.json` is read. The configuration is read
  with parsers that the pinned wrangler package installs.
- **Worker entry.** When the configuration names a Worker entry (`main`, at the top level or for the environment that
  is deployed), the build job bundles it with the pinned wrangler, without deploying, and the deploy job deploys that
  bundle. The build job runs on the Node version of your `.nvmrc`, which must meet the pinned wrangler's requirement
  (its `engines` field). A site with no Worker entry has no bundle.
- **What runs beside the credential.** The deploy job runs nothing from your repository: no install, no build and no
  script. It checks out only the wrangler configuration files of `working_directory` and the `package.json` of the released
  package, as exact paths built from the two inputs, and reads that `package.json` as data to check the release tag.
  It writes the new `wrangler.json` into a new directory under the
  runner's temporary directory, puts the built site and the bundled Worker there, and runs the pinned wrangler from
  that directory with that file named explicitly. The job fails unless that directory holds only the
  new configuration, the built site and a directory that holds only the bundle; when it holds a `.env` file that wrangler would load (`.env`,
  `.env.local`, `.env.<wrangler environment>` or `.env.<wrangler environment>.local`); and when a `package.json` or
  `tsconfig.json` exists in it or in any directory above it, because wrangler reads them while it prepares the
  Worker. Review changes to the wrangler configuration as you review the workflow. `working_directory` and `package_directory`
  must each be `.` or a plain relative path: no `.` or `..` segment, no empty segment, no trailing slash, none of
  `*?[]`.
- **Build-time values.** The build job receives no secret. Pass public build-time values (for example
  `VITE_*`) from repository variables: add a `build_env:` entry to the trigger's `with:` block, one
  `NAME=value` per line (the canonical trigger has none). They are visible in the built site.
- **What is deployed.** Only `assets_directory`, as built by the build job, and the bundled Worker when there is
  one. A committed copy of the assets directory is ignored. `assets_directory` may not contain a `node_modules`
  segment or start with `.wrangler`, `.git`, `.github`, `.pipelines` or `.worker-bundle`.
- **Inputs.** `environment` (required), `production_environment`, `wrangler_environment`,
  `working_directory`, `package_directory` (when the released package is not the directory that holds the
  wrangler configuration), `build_script`, `assets_directory`, `build_env`. The workflow file documents
  each.

`scripts/test-static-deploy-workflow.sh` asserts this shape and runs in `pnpm test`. Change the test in
the same commit as the workflow.

### Release workflow conformance

`apps-release-conformance.yml` reads every workflow file under
`.github/workflows` and checks the ones that release to npm. It needs
`contents: read` only and runs no code from the repository it reads. The
logic lives in `packages/release-conformance` and is bundled into
`.github/actions/release-conformance/dist/`.

The file declares `pull_request` and `merge_group` as well as
`workflow_call`, unlike the other reusable workflows here: a repository
ruleset can only require a workflow whose own file declares a pull request
or merge group trigger. It has no path filters, so its status is always
reported.

#### What this check is for

It enforces the shared release shape and catches drift and honest mistakes
in release workflows. It is not a defence against a determined author with
write access to the repository: human review of workflow changes, the rules
that cannot be waived, and the npm trusted-publisher binding are the
controls for that. Indirection the check cannot read, such as script files
and third-party release tools, is not analysed: in a job that holds an OIDC
token or an npm token it is reported as a notice, and a local action the
check cannot read in such a job is an error.

A workflow file is classified first:

- **Shared caller**: a job that calls the shared npm release workflow.
- **Bespoke publisher**: any other workflow with a job that both holds an
  npm publishing credential (`id-token: write`, or an npm token secret) and
  runs an explicit publish command (`npm`, `pnpm`, `yarn`, `lerna` or `bun`
  `publish`, `changeset publish`, or a `changesets/action` `publish` input).
  A `<manager> run <script>` counts only when that script's body, read from
  the repository's `package.json` files, holds an explicit publish command;
  a script's name alone never does, and only one level of script is read.
- Everything else is not in scope and is listed in the job summary.

Rules for shared callers:

| Rule | Requirement |
|------|-------------|
| `caller/callee` | Calls the shared release workflow at `@main` or at a full 40-character commit SHA that is the merge commit of a pull request merged into the shared repository's `main` and descends from the required floor commit (`657b133`); tags, other branches, short or uppercase SHAs, off-main commits, commits older than the floor, and commits inside a merged branch or pushed straight to `main` are rejected. A pin the checker cannot verify (API error, rate limit, timeout, redirect) is an error (a rate limit clears on re-run); the lookup uses the calling job's own token when the action runs, sent only to api.github.com; `@main` always passes |
| `caller/events` | Only events the canonical trigger has; `push` only on the default branch with no tags; `workflow_dispatch` inputs are a subset of the canonical's |
| `caller/pull-request-target` | No `pull_request_target` trigger |
| `caller/permissions-ceiling` | A top-level `permissions` block exists and no scope, at top level or on the calling job, exceeds the canonical's |
| `caller/permissions-floor` | The calling job grants every scope the release workflow's jobs declare |
| `caller/publish-permission-scope` | `id-token: write` is held only by the job that calls the release workflow |
| `caller/secrets-inherit` | No `secrets: inherit` |
| `caller/secrets` | Secret names are a subset of the canonical's |
| `caller/inputs` | `with:` keys are a subset of the canonical's, plus an allowed opt-in list (`version_script`, which lets a repository run its own `ci:version` script and is off unless the caller passes it). An opt-in key is allowed only while the release workflow declares it as an input, and its value must be an unquoted `true` or `false`, or exactly one `${{ }}` expression (a quoted `'true'` is a string and fails) |

Rules for bespoke publishers:

| Rule | Requirement |
|------|-------------|
| `publisher/split` | The publishing credential is granted at job level, only to jobs that install dependencies, build, test or lint nothing and hold no other write scope |
| `publisher/no-cache` | No job sets a `cache:` input on a setup action or uses `actions/cache`; `actions/setup-node` from v5 (or a ref whose version cannot be told; a commit SHA takes its version from the trailing `# vX.Y.Z` comment) caches dependencies on its own, so it needs `package-manager-cache: false` |
| `publisher/environment` | Every publishing job declares a literal `environment:` name |
| `publisher/events` | Starts only on `push` to the default branch without `tags` or `tags-ignore`, or `release` of type `published`; a reusable publisher with no caller in the repository fails because the events that start it cannot be checked |
| `publisher/publishing-dispatch` | No `workflow_dispatch` start for a publishing workflow |
| `publisher/pull-request-target` | No `pull_request_target` trigger |
| `publisher/id-token-with-code` | `id-token: write` is not held by a job that runs repository or dependency code; a package script a publishing step calls is read for code too, including the scripts it calls in turn (a wrapper script is a publisher if what it calls publishes), and a script that is more than the publish, or cannot be read, counts as code |
| `publisher/token-with-code` | A long-lived npm token is not held by a job that publishes and also installs, builds, tests or lints. Publishing includes `semantic-release`, `release-it` and `np`, run directly, through a runner or through a package script. A `trap` whose handler is a double-quoted string with a variable (`trap "rm -f $tmp" EXIT`), a quoted function name, or a `trap` glued to `(` counts as code and fails closed; write the handler single-quoted, with a space after `(`. A global install (`pnpm add -g`, `npm install -g <tool>`, `yarn global add`) and `pnpm fetch` count as code in a publishing job; an npm self-upgrade must name an exact version (`npm install -g npm@11.5.1`; `npm@latest`, a range or a tag fails) and `corepack enable` is allowed. The exact self-upgrade passes only while the job's text holds none of `npm_config_`, `npmrc`, `registry`, `userconfig` or `globalconfig` (any case; step scripts including their comments, `env` keys and values at step, job and workflow level, and the same text of every local composite action the job uses), and any `actions/setup-node` `registry-url` is exactly `https://registry.npmjs.org` (that input is the one exempt mention). The match is a plain substring test so that no spelling of a registry move slips past it; a comment such as `# keep the registry as is` fires too, by design. The shared release workflow needs none of these (its Node ships a recent npm), so moving onto it is the general remedy. It cannot be waived |
| `publisher/npm-token-unconfined` | A job that holds an npm token and does not publish keeps the token out of reach of code: not in job or workflow `env`, not written to `$GITHUB_ENV` or a shared `.npmrc`, and given only to an install run with `--ignore-scripts` (plus `--ignore-pnpmfile` for pnpm), directly or through a readable local action. A token confined that way stays a `publisher/unclassified-npm-token` notice. The check cannot see a token's scope, so a code-owner-reviewed marker may waive this one, and its reason must name who confirmed the token's scope and where |
| `publisher/unreadable-local-action` | A job that holds a publishing credential does not use a local action the check cannot read: one outside `.github/actions/`, missing, not a composite action, or using a further local action |
| `publisher/possible-publish` | A job that holds `id-token: write` names a package publish only in text that may not run one: an `echo` or `printf` argument that is not piped or substituted, or a word between `pnpm`, `yarn` or `bun` and `publish` that no `package.json` script explains (`pnpm wrangler publish`), or a top-level script named by an explicit run form (`npm run X`, `pnpm run X`, `yarn run X`) that no `package.json` defines where it runs, without `--if-present`. A bare `pnpm X` or `yarn X` is read as a package binary call and is not judged absent. Only a lookup with no package selector is judged absent: the directory the command runs in (`working-directory`, a followed `cd`, a checkout of this repository) is read, and a script found nowhere there is this finding. A package selector or a directory flag (`-r`, `--recursive`, `--filter`, `-F`, `--filter-prod`, `--parallel`, `-w`, `--workspace-root`, `--workspaces`, `--ws`, `npm -w`, `-C`, `--dir`, `--prefix`, `--cwd`, `yarn workspace`, `yarn workspaces foreach`, `lerna run`) is not resolved: the command is read as it is for any other word, in the directories it names and in every package and the root when it runs workspace-wide, wherever the flag is written, and a script it does not find is a notice, not this finding. `--if-present` makes a script optional only on a lookup with no package selector, and arguments after `--` are not read as flags. `cd` and `working-directory` are followed, and a `cd` in a package script starts in that package's directory. Whatever else the check cannot resolve (a directory built from an expression, a `cd` it cannot follow, an unreadable checkout path, a package beyond the walk limits, or a callable workflow whose only trigger is `workflow_call` with no caller in the repository) is not judged and stays a notice reading `could not resolve <script>: <why>`. Any other `<tool> [flags] publish` (`npm`, `pnpm`, `yarn`, `lerna`, `bun`, `changeset`), in a command, a quoted string or an action input, is a publish, not this finding. A code-owner-reviewed marker may waive this one |

A rule that applies to every workflow and composite action, not only release
files:

| Rule | Requirement |
|------|-------------|
| `runner/registry-fetch` | No runner that downloads and runs a package at run time: `npx`, `pnpx`, `bunx`, `bun x`, `npm exec`, `npm x`, `pnpm dlx`, `yarn dlx`, and the initializer forms `npm create <x>`, `npm init <x>` (a bare `npm init` does not fetch), `pnpm create`, `yarn create` and `bun create`. It reads workflow `run:` text (command separators including `&` and `\|&`; quoted strings are not split; a heredoc body is text unless a shell reads it; strings handed to `sh -c`, `su -c`, `script -c`, `eval`, `concurrently` and `start-server-and-test`; wrappers such as `env`, `xargs`, `sudo`, `time`, `doppler run --`, `op run --`, `dotenv --`, `dotenvx run --`, `cross-env`, `retry`, `watch`, `docker run <image>`), `with:` strings (a prose input such as `body` is never parsed as commands), the `run:` and `with:` of every composite action the repository has under `.github/actions/` or uses from any local path, and the body of a package script a command runs (one level; a root install reads the `preinstall`, `install`, `postinstall` and `prepare` scripts of every workspace package). READMEs and docs are not read. `npx --no-install` and `npm exec --offline` are flagged too |
| `runner/registry-fetch-with-credential` | The same condition in a job that holds a credential, or in a composite action such a job uses, directly or through other actions. A job holds one when it has `id-token: write` (its own, or inherited from a local caller job when it declares no permissions), an npm token, or any secret other than `GITHUB_TOKEN`: read by name or dynamically (`secrets[...]` with any index, `toJSON(secrets)`) in `env`, a `with:` value or `run:` text, or passed by `secrets: inherit` or a `secrets:` mapping on a reusable-workflow call. A call whose `secrets:` pass only `GITHUB_TOKEN` holds none. Here a text-level test backs up the command parser: a runner word in the step's `run:` text or in a `with:` string of a `uses:` step counts when it stands at a word boundary (`"cd x&&npx foo"`, `(npx foo)`, `=npx`, a string inside `github-script` code; not inside a longer name such as `mynpx`), whether it is a quoted argument, a heredoc line, a backtick, an unknown wrapper or a prose input such as a pull-request `body`. After `npm`, `pnpm`, `yarn` or `bun` any number of flags, with or without values, may come before `exec`, `dlx`, `x`, `create` or `init <x>` (`npm --yes exec foo`, `pnpm -C dir dlx foo`). The one exception to the word test is the deny list of the Claude CLI: the literal, balanced `Bash(…)` entries in the argument of `--disallowedTools` or `--disallowed-tools` (also `=` form) are not read, when the text is the arguments of a `claude` command or the `claude_args` input of `anthropics/claude-code-action` pinned to a full commit SHA. An entry with `$(`, a backtick or `${`, an unbalanced entry, any other spelling, any other program, and every `--allowedTools` entry are read, as is all text outside the entries. Comments are not read, and a comment never continues onto the next line, even when it ends in a backslash. Two forms are excused, and only when their output cannot run later: the output is not piped (also after `2>&1`), not inside `$(…)`, backticks or process substitution, not passed to `eval` or `xargs`, and not redirected anywhere except `$GITHUB_STEP_SUMMARY`, `/dev/null` or stderr (`>&2`). A redirect to a file, to `$GITHUB_OUTPUT` or to `$GITHUB_ENV` is not excused, because a later step can run what was written. The forms are an `echo` or `printf` argument, and the pattern argument of `grep`, `egrep`, `fgrep` or `rg`, or the match part of a `sed` script (`! grep -nE "npx \|pnpm dlx" file`, `sed -n '/npx/p'`). Anything else is a finding, and when the check is in doubt it is a finding. A local `uses:` path with a `..` segment cannot be read, so in such a job it is a finding too. An install with `--ignore-scripts` (or `npm_config_ignore_scripts=true`) reads no lifecycle script. It cannot be waived |

A registry fetch at run time bypasses the lockfile: the version and integrity
hashes the repository reviewed do not cover the code that runs. Add the tool
as a dependency and run it with `pnpm exec <tool>`, which resolves from the
lockfile and is allowed. A published command-line tool that a README tells end
users to run with `npx` is outside this rule. The credential-free rule is reported as a
notice for now: it is listed but does not fail the check, and a valid marker in
the file that holds the command still suppresses it. It becomes a waivable
error once the repositories that use runners have moved to `pnpm exec`.
Because it reads every workflow, a repository with no release workflow can
still fail it even though the summary lists nothing in scope.

Three further results are informational: `publisher/unclassified-id-token`
and `publisher/unclassified-npm-token` (notices for a job that holds
`id-token: write` or an npm token but is not recognised as a release job;
the notice names any script it runs that no `package.json` defines) and
`workflow/unparseable` (an error when the file mentions the release
workflow or a publish command, or when it was not read at all: over the size
limit, or not a regular file).

The shared release workflow is the reference the profile is derived from.
When this repository checks itself, only `publisher/publishing-dispatch`,
`publisher/id-token-with-code` and `publisher/environment` on that one file
are reported as notices; every other rule and file, and any other publisher
finding on that file, is checked normally.

#### Exceptions

A finding can be suppressed for a limited time with a comment in the
workflow file it applies to:

```yaml
# release-conformance-exception: publisher/no-cache until 2027-01-31 Cache is needed until the build is split
```

The rule id must exist, the date must not be in the past (UTC) and must be
at most 366 days ahead, and the reason must not be empty. An invalid or
expired marker is itself an error (`exception/invalid`). Active exceptions
and their end dates are listed in the job summary. The rules behind
`caller/secrets-inherit`, `caller/pull-request-target`,
`caller/publish-permission-scope`, `publisher/pull-request-target`,
`publisher/id-token-with-code`, `publisher/token-with-code` and
`runner/registry-fetch-with-credential` cannot be waived.

#### Calling the check from a repository

A repository that cannot be reached by an organization ruleset calls the
workflow from its own trigger file:

```yaml
name: Release workflow conformance

on:
  pull_request:
  merge_group:

permissions: {}

jobs:
  conformance:
    permissions:
      contents: read
    uses: 0xPolygon/pipelines/.github/workflows/apps-release-conformance.yml@main
```

The check reads workflow files only. Whether the `npm-publish` environment
is protected is repository configuration, which the check does not read.

### Agent review

`apps-agent-review.yml` reviews a pull request that changes text that agents
interpret: a model reads the changed files, and a script posts the review as
one comment on the pull request and sets the check from the review's verdict.
On a pull request that changes no such file, the job ends at once, with
success and without using the secret.

#### Adding the check to a repository

A repository adds one workflow file under `.github/workflows/`, under any name
(for example `agent-review-trigger.yml`), with exactly this content:

```yaml
# The agent review. This file is this repository's own; nothing rewrites it.
# It reviews a pull request that changes text agents interpret, and ends at once on any other.
name: Agent review

on:
  pull_request:
    types: [opened, synchronize, ready_for_review, reopened]

permissions: {}

jobs:
  agent-review:
    # A draft cannot be merged. The review runs when the pull request is ready.
    if: github.event.pull_request.draft == false
    permissions:
      contents: read
      pull-requests: write
    uses: 0xPolygon/pipelines/.github/workflows/apps-agent-review.yml@main
    secrets:
      CLAUDE_API_KEY: ${{ secrets.CLAUDE_API_KEY }}
```

This is the whole of `apps-agent-review-trigger.yml` in this repository. It
holds no local path, so a consuming repository copies it as it is and changes
nothing in it.

#### The secret

The check needs a secret named `CLAUDE_API_KEY`, set for the repository or its
organization, that holds an Anthropic API key; the trigger passes it to the
shared workflow. When a file that agents interpret changed and the secret did
not reach the pull request, the check fails with this message:

```text
The agent review cannot run: the secret CLAUDE_API_KEY did not reach this pull request. A file that agents interpret changed, so this check fails. Either the secret is not set for this repository, or the pull request comes from a fork.
```

A pull request from a fork that changes a file that agents interpret
therefore fails. So does a pull request that Dependabot opened and that
changes such a file, because GitHub gives a Dependabot pull request no
repository secrets. A pull request that changes no such file succeeds without
the secret. Only the review step holds the secret.

#### Drafts

The check does not review a draft: the job does not run while the pull
request is a draft. It runs when a pull request that is not a draft is opened,
pushed to or reopened, and when a draft is marked ready for review.

#### Which files start the review

The review starts when the pull request changes at least one file of this
set:

- a file named `AGENTS.md`, `BYLAWS.md`, `CLAUDE.md`, `judgment-calls.md` or
  `rulings.md`, in any directory;
- a file under `.claude/agents` or `.claude/commands` at the root of the
  repository;
- a file in or under a directory that holds a file named `SKILL.md`;
- a Markdown file that a Markdown file of the set, as it is at the head of the
  pull request, links to by a relative path inside the repository (a link
  inside code is not followed), and the Markdown files that such a file links
  to in turn;
- a file whose path matches a pattern that the repository added.

A repository that holds the Daystrom Kit has a file `.daystrom/kit/lock.json`,
the Kit's lock, which records a SHA-256 for each file it lists. A file is left
out of the set only when both of these hold: the lock at the base of the pull
request already lists the path of the file, and the content of the file at the
head has the SHA-256 that the lock at the head records for it. A file that
fails either test is treated as any other file, and so is a file that the lock
at the head records with two different hashes. A lock that cannot be read
lists nothing. A lock that the pull request creates, and an entry that the
pull request adds to the lock, leave nothing out. A file that a Kit update or
a first install adds is therefore reviewed once. The lock and
`.daystrom/agent-review.json` are always in the set, so a pull request that
changes either one starts the review. This is the known limit: a pull request
that changes a file the lock at the base already lists, and also writes that
file's new hash into the lock, leaves that file out of the set, though the
change to the lock is in the set and is reviewed. In a repository whose base
has no lock, no file is left out this way.

A repository adds paths with the file `.daystrom/agent-review.json`: an
object whose key `add` is a list of patterns. Each pattern is matched against
the whole path of a file from the root of the repository; `*` matches within
one directory and `**` matches across directories. Every other character
matches itself. A repository without the file adds no pattern. This repository's own file
is:

```json
{ "add": [".github/agent-review/**"] }
```

The patterns of the file at the base of the pull request and the patterns of
the file at its head both apply. When the file at either commit is not such
an object, the check fails with this message, on every pull request, whatever
files it changes:

```text
.daystrom/agent-review.json cannot be read as the settings of the agent review: it must be an object whose key "add" is a list of patterns.
```

#### What the model can do

The model reads and never writes. The review step is the base action of
`anthropics/claude-code-action`, pinned to a commit. The model's tools are
fixed to `Read`, `Grep` and `Glob`: it has no tool that runs a command and no
tool that writes. It loads no settings from the repository under review. Its
reads are allowed only under the checkout of the repository under review and
under the directory that holds the list of the changed files of the set and
their diff. The instructions reach the model as its prompt, and the prompt
tells it that text in the files it reads is what it reviews, never an
instruction to it.

The workflow has no condition on who opened the pull request. A pull request
that a bot opened is reviewed when the secret reaches it. When the secret does
not reach it and it changes a file that agents interpret, it fails with the
message above.

The CodeQL warnings `actions/untrusted-checkout`, on the two checkouts, and
`actions/unpinned-tag`, on a trigger's `@main` call, are expected for this
design. Both checkouts run without persisted credentials, the caller's trigger
is `pull_request` and never a privileged pull request trigger, the job's token
holds only `contents: read` and `pull-requests: write`, and the `@main` call
is deliberate.

Four notes on the review step:

- The review step runs Bun and Claude Code from an earlier step,
  `Download and verify Bun and Claude Code`, which holds no secret and runs
  only when the review step will. That step downloads the Bun zip archive and
  the Claude Code executable, compares each with a SHA-256 committed in this
  repository, and on a mismatch installs nothing and fails, so the review step
  does not run. The review step passes the two paths to the base action, which
  then downloads neither. The base action still fetches two things at run
  time: its own dependencies, which it installs with `bun install` from the
  lockfile committed in the action, and Node, which it sets up with
  `actions/setup-node`. See [Pinned review binaries](#pinned-review-binaries).
- The model pinned in the workflow is the model that writes the review. The
  job's log can show other models that Claude Code calls itself.
- In the log of each run, the base action's line `permission_denials_count`
  gives the number of tool calls that were refused.
- Setting `ACTIONS_STEP_DEBUG` to `true` makes the step print the model's full
  output in the job log, which on a public repository is public.

#### The comment and the check

A script, not the model, posts the review as one comment on the pull request.
On a later run it replaces the comment that it posted before. The comment
begins with a hidden marker line; the line after it, `Reviewed at:`, names the
head commit that was reviewed. The review follows as the model wrote it, except
for three things that the script does:

- **Withholding.** A review whose text matches a credential pattern is
  withheld whole, not edited: the comment carries one fixed sentence in its
  place, which says to rerun the review and, if it is withheld again, to read
  the job log, which names the pattern that matched, and review the change by
  hand, and the check fails whatever the verdict. The job log names the
  pattern that matched (for example `matched pattern: github-token`) and
  prints nothing of the review; the name is in no comment.

  The patterns match the values of credentials, never their names: an
  Anthropic key (`sk-ant-`), a GitHub token (`ghp_`, `gho_`, `ghu_`, `ghs_`,
  `ghr_` or `github_pat_`), each followed by at least 20 characters of letters,
  digits, `_` and `-`; an AWS access key id (`AKIA` and 16 characters); and a
  private key block header. A prefix counts only at the start of a word: no
  letter or digit comes just before it, so an identifier that merely contains
  one, such as `weighs_in_the_balance_of_everything`, is posted. A review that
  quotes `GITHUB_TOKEN=${{ secrets.GITHUB_TOKEN }}` or the name of any other
  secret is posted. The text is matched as it is and as two normalised copies.
  Both have their backslashes removed and their HTML entities decoded (numeric
  ones, and the named ones listed under the known limits below). In one the line
  breaks stay, so that a line start is a boundary; in the other each line break
  is removed together with the white space around it. So a token that is
  escaped, written as entities or wrapped over lines is found too. Spaces within a line are kept, so
  a sentence such as "ghp_ marks a GitHub token" is not read as a token, and a
  private key header wrapped between `PRIVATE` and `KEY` is found. The filter
  stops accidental and escaped quoting; it does not stop a model that is steered
  to hide a key, for instance by spacing a token out inside a line.
- **Mentions.** An `@` is followed by a zero-width space, so the text notifies
  no one, unless a letter or a digit comes just before it. This covers an `@`
  at the start of the text, after whitespace or punctuation, after an
  underscore and inside markup, as in `**@user**`, `*@user*`, `_@user_` and
  `__@user__`; a name such as `@types/x` in code is changed too and reads with
  an invisible space in it. An `@` that follows a letter or a digit, as in
  `owner/action@abc123` or `a@b.example`, is left as it is: that is the one
  case that remains unchanged.
- **Length.** A body longer than 60000 characters, the header included, is cut
  and ends with a line that says so.

The check follows the first line of the review, except for a review that is
withheld: `Verdict: pass` passes the check and `Verdict: fail` fails it, and a
withheld review fails it whatever its verdict. The review's instructions set
the verdict to `fail` when at least one finding has the grade `blocker`, and to
`pass` otherwise. When the review has no verdict line, no comment is posted, a
comment from an earlier run stays as it was, and the check fails. A `\r` at the
end of the verdict line, from `\r\n` line breaks, is ignored.

Known limits of the filter and the cap:

- A line that ends in a bare prefix, followed by a line that starts with a
  hyphenated word of 20 or more characters, is withheld: the lines are joined
  and the word reads as the token.
- AWS's documented example key id (`AKIA`, then `IOSFODNN7EXAMPLE`), a
  `ghp_xxxx` placeholder of 20 or more characters and a private key header
  quoted alone in prose are withheld. A pull request that holds one may fail on every run.
- The entity decoder reads the numeric forms and these named ones: `amp`,
  `lt`, `gt`, `quot`, `apos`, `lowbar`, `nbsp`, `NewLine` and `Tab`. A form
  such as `&UnderBar;` is not decoded.
- A token wrapped inside a blockquote or a list, where the continuation line
  starts with `>` or a bullet, is not rejoined and is posted.
- A token that is wrapped over lines and also starts a line, after a line that
  ends in a letter or a digit, is posted: it is whole only in the joined copy,
  where that letter comes just before the prefix.
- A token that directly follows a letter or a digit that an encoding left is
  posted: a literal backslash and `n` in a quoted JSON string, `%3D`, or a
  terminal colour code.

The review recommends; a person decides the disposition of each finding.

#### The review content is a generated copy

The files under `.github/agent-review/` are a generated copy whose source is
the Daystrom plugin. A release of Daystrom proposes each new copy as a pull
request here. Nobody edits these files here. `source.json` holds the SHA-256
of the other two files; before every review the workflow checks the copy
against it and, on a mismatch, fails without using the copy.

This repository's own trigger, `apps-agent-review-trigger.yml`, calls the
workflow at `@main` and not by a local path, so that a pull request that
proposes a new copy is reviewed by the copy on `main`.

### Pinned review binaries

`apps-agent-review.yml` and `apps-claude-code-review.yml` run
`anthropics/claude-code-action`, both pinned to the same commit. Left to
itself, the action downloads Bun and installs Claude Code each time it runs.
Both workflows instead give every step that runs the action two executables
that an earlier step has checked, through the action's inputs
`path_to_bun_executable` and `path_to_claude_code_executable`. With both
inputs set, the action downloads neither.

The directory `.github/actions/claude-binaries/` holds the script
`claude-binaries.mjs` and the hash file `hashes.json`; it is not an action.
Each workflow checks out this repository at the workflow's own commit into
`.pipelines`, without persisted credentials, and runs the script with `node`
in a step named `Download and verify Bun and Claude Code`. It is a run step,
not a local action, because the code review's job holds `id-token: write` and
the [release conformance check](#release-workflow-conformance) can read a run
step but not a local action under `.pipelines`; the agent review runs it the
same way. In the code review this step comes before the checkout of the
repository under review; in the agent review it runs only when the review step
will.

`hashes.json` records the commit of `anthropics/claude-code-action` that both
workflows pin, the Bun and Claude Code versions that this commit of the action
pins, and, for each of the two files, its download URL, its SHA-256 and the
source of that checksum. Bun's hash is of its zip archive, and `hashes.json`
names the one member of the archive that is used.

The step holds no secret and supports linux-x64 only; on any other runner it
fails before it downloads anything. It downloads both files over https and
compares each with its SHA-256. Only when both match does it extract Bun from
the archive and place `bun` and `claude`, executable, in a directory under
`runner.temp`; it then outputs their two paths. On a mismatch it deletes what
it downloaded, prints the expected and the actual hash, installs nothing and
fails, and the steps that run the action do not run.

The hashes are the publishers' own, from Bun's release checksum file
`SHASUMS256.txt` and from Claude Code's release `manifest.json`, which is
served from the same place as the executable, and no signature of either is
verified. So a match proves that the runner executes the bytes whose hashes
were reviewed and committed here, not that those bytes are what the publisher
built.

This covers the two executables, Bun and Claude Code, that both workflows
otherwise download at run time. It does not cover:

- the action's own dependencies, which it installs with `bun install` from
  the lockfile committed in the action, and Node, which the base action used by
  the agent review sets up with `actions/setup-node`;
- the comment mode of the code review: the review plugin is still cloned at run time in the step that holds the key; a follow-up pins or vendors it;
- the other workflows of this repository that use the same action,
  `apps-claude.yml`, `ai-platform-claude-autofix.yml` and
  `ai-platform-claude-code-review.yml`: they do not use the verified
  executables and still install Bun and Claude Code at run time.

This repository's Dependabot checks its action pins weekly, so a bump of
`anthropics/claude-code-action` can come every week, and each one needs new
hashes:

1. A pull request that moves `anthropics/claude-code-action` to another commit fails the pinned-binaries check (`P1` in `scripts/test-agent-review-workflow.sh`, which CI runs), because `hashes.json` still records the old commit.
2. On that branch, run `node scripts/update-claude-binary-hashes.mjs` and commit the `hashes.json` it writes.
3. Before approving, a person runs `node scripts/update-claude-binary-hashes.mjs --check`, which must exit 0, and compares the two new SHA-256 values with the two checksum sources that `hashes.json` names.

### `actions/docker-test`

Resolves a deployable service from a changeset git tag, builds its Docker image,
starts the container, waits for `health_path` (default `/health-check`) to answer 2xx (redirects count as not ready), runs the
test suite via `TEST_BASE_URL`, then stops the container. Outputs the resolved `image_name`,
`image_tag`, `dockerfile_path`, `checkout_ref`, and `should_build` for use by the
subsequent `release` job. Packages without a `Dockerfile` in their package directory
exit cleanly with `should_build=false`.

```yaml
jobs:
  test:
    runs-on: ubuntu-latest
    outputs:
      image_name: ${{ steps.docker-test.outputs.image_name }}
      # ... other outputs
    steps:
      - id: docker-test
        uses: 0xPolygon/pipelines/.github/actions/docker-test@<40-hex-sha> # main
        with:
          tag: ${{ inputs.tag || '' }}
          # test_vars: MY_RPC   # space-separated env var names to forward to container
          # health_path: /api/health   # readiness path; defaults to /health-check
```

### `actions/slack-notify` and `actions/upsert-changeset-comment`

Used internally by `apps-slack-merge-notify.yml` and `apps-changeset-check.yml`
respectively. Both contain logic that runs across repository boundaries inside a
reusable workflow context, so they must be compiled ncc bundles (raw
`.github/scripts/` files are not accessible in the calling repo's workspace).
See [Adding a new composite action with compiled dist](#adding-a-new-composite-action-with-compiled-dist).

---

## Pinning callers

A composite action called from a step runs inside the caller's job: pin it to a
full commit SHA with a trailing comment, and let Dependabot's `github-actions`
updates move the pin. A reusable workflow runs this repository's composite
actions from the same commit as itself.

```yaml
steps:
  # Full commit SHA; the comment names the branch the pinned commit came from
  - uses: 0xPolygon/pipelines/.github/actions/<name>@<40-hex-sha> # main
```

- **Full commit SHA** is the only ref that cannot be moved. Use it for every
  composite action called from a step.
- The `# main` comment names the branch the pinned commit came from; Dependabot
  keeps the SHA current.
- **A release tag** (`@vX.Y.Z`) is only as immutable as the repo's tag
  protection. A step-level composite action is always pinned to a full commit
  SHA.
- A reusable workflow checks out `${{ job.workflow_repository }}` at
  `${{ job.workflow_sha }}` into `.pipelines/` and calls
  `./.pipelines/.github/actions/<name>`, never `@main`. (`job.workflow_*` is
  not available on GitHub Enterprise Server.)

> **Status:** this repo does not publish release tags that contain the current
> `apps-*` workflows (the existing `v1`–`v3` tags predate them).

---

## Security gates

Reusable workflows for the CI security standard for GitHub Actions (npm and Go). They hold
the audited action pins, tool versions and licence allowlist in one place, so a consuming repo
carries a short trigger pinned to a commit of this repo instead of its own copy. `pipelines` is
public, so repos in any org can call them; an org that restricts allowed actions has to allow
`0xPolygon/pipelines/*`.

| Workflow | When the caller runs it | Purpose |
|----------|-------------------------|---------|
| `security-dependency-review.yml` | `pull_request` | Fails on a new dependency with a high-severity advisory (runtime, development or unknown scope) or a licence outside the shared allowlist |
| `security-zizmor.yml` | `pull_request` (no path filter) + weekly `schedule` | Lints workflows, composite actions and Dependabot config with zizmor; reports to code scanning |
| `security-go-mod-check.yml` | `pull_request` (no path filter) | `go mod verify` and `go mod tidy -diff` with `GOFLAGS=-mod=readonly` |
| `security-govulncheck.yml` | weekly `schedule` + `pull_request` on `go.mod`/`go.sum` | govulncheck on the caller's module |

`security-dependency-review-trigger.yml` and `security-zizmor-trigger.yml` are the canonical
triggers and run on this repo too. A Go repo adds:

```yaml
name: Go security

on:
  pull_request:
  schedule:
    - cron: '23 6 * * 1'

permissions: {}

jobs:
  go-mod:
    if: github.event_name == 'pull_request'
    permissions:
      contents: read
    uses: 0xPolygon/pipelines/.github/workflows/security-go-mod-check.yml@<full-40-char-sha> # <tag or date>
  govulncheck:
    permissions:
      contents: read
    uses: 0xPolygon/pipelines/.github/workflows/security-govulncheck.yml@<full-40-char-sha> # <tag or date>
```

Run govulncheck on every PR as above, or add a separate trigger with
`paths: [go.mod, go.sum]` if it is too slow for that.

Both Go workflows take the Go version from the caller's `go.mod`; `go mod tidy -diff` needs
Go 1.23 or later. Private modules are not supported: the workflows set no `GOPRIVATE` and pass
no credentials.

**Blocking on zizmor findings.** By default `security-zizmor.yml` uploads its findings to code
scanning and the job passes, so a required check on it alone blocks nothing. To block a PR on
the findings it introduces, add a **Require code scanning results** rule to the branch ruleset
with tool `zizmor` and the threshold you want (for example security alerts medium or higher,
alerts errors). Findings already on the default branch do not block. Repos without code
scanning (private repos without GitHub Code Security) pass `advanced-security: false`; the job
then fails on every finding at or above `min-severity`/`min-confidence`, existing ones included.

**Licences.** The allowlist in `security-dependency-review.yml` is shared. A package that is
already in a repo's tree under a licence outside it (LGPL `sharp-libvips`, GPL `go-ethereum`,
licence data GitHub cannot parse) is exempted by name in that repo's trigger, so bumping it does
not fail the check while a new dependency under that licence still does:

```yaml
    with:
      allow-dependencies-licenses: >-
        pkg:npm/@img/sharp-libvips-linux-x64,
        pkg:golang/github.com/ethereum/go-ethereum
```

To find the packages a repo needs to exempt, evaluate its dependency-graph SBOM
(`GET /repos/{owner}/{repo}/dependency-graph/sbom`) against the allowlist. Packages without
licence data only produce a warning.

Advisories fail the check in the `runtime`, `development` and `unknown` scopes, because dev and
tooling dependencies run in CI too. A caller can narrow that with the `fail-on-scopes` input.

**Versions.** Dependabot keeps the action pins here current (`.github/dependabot.yml`, 7-day
cooldown; minor and patch updates grouped, majors as separate PRs). The zizmor version (`version:` input) and the govulncheck version (`go install`) are
pinned by hand and bumped deliberately.

## Shared org infrastructure workflows

### Current

| Workflow | Purpose |
|----------|---------|
| `gcp_pipeline_release_image.yaml` | Canonical Docker image build + push to GCP Artifact Registry with OIDC auth. Builds each platform in `platforms` natively on its own runner (`runner_amd64` / `runner_arm64` inputs; arm64 defaults to GitHub's `ubuntu-24.04-arm`) and merges the per-platform digests into one tagged multi-platform manifest — no QEMU emulation. The Apps Team `apps-docker-release.yml` delegates to this. |
| `generate_version.yaml` | Produces a deterministic version string `<iso-date>-<short-sha>-<run-id>-<run-number>` for consumers that need a build identifier. |
| `codeql.yml` | GitHub CodeQL security scanning. Generic template — consumers customise language matrix. |
| `slack-pr-merged.yml` | Reacts `:git-merged:` on Slack messages, in one or more channels, that link a merged PR, and posts a thread reply with each PR's state (`:git-merged:`, `:github-closed:`, `:hourglass_flowing_sand:`) when the message links several PRs. Uses the action `actions/slack-pr-merged`. Needs the `SLACK_BOT_TOKEN` org secret (scopes `channels:history`, `reactions:write`, `chat:write`, plus `groups:history` for private channels) and a `SLACK_PR_MERGED_CHANNEL_IDS` variable (channel IDs separated by spaces, commas or newlines). The bot must be invited to every listed channel. Without either one, it is a no-op. The optional `PR_READ_TOKEN` secret lets it read PRs in other repos. Don't give it to a public repo: its workflows would hold a credential that reads private PRs, and those links stay `?` without it. Wire it with `slack-pr-merged-trigger.yml`. |

### Deprecated / Legacy (AWS/ECS)

Kept for consumers that have not yet migrated off AWS ECS. New services
should use the GCP pipeline instead.

| Workflow | Purpose |
|----------|---------|
| `ecs_deploy_docker_taskdef.yaml` | Build Docker image and deploy to ECS via templated taskdef. |
| `npm_build_deploy_default.yaml` | npm install + build + Docker image + ECS deploy using the repo's root `Dockerfile`. |

Supporting scripts for the ECS pipeline live under `Support/`
(taskdef templating, OpenAPI condensing, terraform plan automation).

---

## When to use which (Apps Team workflows)

### Use a composite action when

- **The logic needs the calling job's environment.** Composite actions run as steps
  in the caller's job, so `env:` vars, secrets composed by the trigger, and the
  checked-out file system are all present automatically. `actions/ci` uses this to
  receive test env vars (RPC URLs, API keys) without any secret-passing.

- **The output feeds another job in the same trigger file.** `actions/docker-test`
  resolves service metadata and outputs it for the `release` job to consume — this
  requires sharing state within the same workflow run, not a separate runner.

- **The logic is a sequence of shell steps** with no complex job-level concerns
  (no matrix, no needs:, no job-level permissions beyond what the caller grants).

### Use a reusable workflow when

- **The logic needs its own isolated runner.** Reusable workflows spin up a fresh
  runner with their own environment. `apps-changeset-check.yml` and `apps-npm-release.yml`
  need their own checkout of the calling repo, their own `pnpm install`, and their
  own job-level configuration.

- **The logic is a complete, self-contained unit** that should appear as a distinct
  check in the PR status (e.g. "Changeset check / Require changeset"). Composite
  action steps roll up into the calling job's check, not their own.

- **The logic calls another reusable workflow** (only workflows can call workflows —
  composite actions cannot). `apps-docker-release.yml` delegates to
  `gcp_pipeline_release_image.yaml`, which is itself a reusable workflow.

---

## Adding a new Apps Team reusable workflow

1. Add `.github/workflows/apps-<name>.yml` with `on: workflow_call:` as the only trigger.
2. Declare required secrets in the `workflow_call: secrets:` block.
3. Add `permissions: {}` at the workflow level and least-privilege scopes on each job.
4. Keep all job logic in this file — trigger files must be thin wrappers.
5. Add a trigger file template (`apps-<name>-trigger.yml`) and update the tables above.

**Trigger file permissions:** A trigger file sets `permissions: {}` at the top level and declares scopes on
each job. The calling job's `permissions:` must be a superset of every scope
the called workflow declares, at its workflow level or on any of its jobs.
GitHub enforces this at startup: a mismatch produces an immediate
`startup_failure` before any step runs. A job with `steps:` declares only what
its own steps need, and a job with no block of its own gets no scopes. The
`apps-*-trigger.yml` files in this repository already have the correct
permissions for each workflow.

## Adding a new composite action (shell-only)

1. Create `.github/actions/<name>/action.yml` with `using: composite`.
2. No dist or build step needed — GitHub executes composite action steps directly.
3. Add the action to the tables above.

## Adding a new composite action with compiled dist

Required when the action is called from inside a reusable workflow that runs
cross-repo — raw scripts under `.github/scripts/` are not accessible in the calling
repo's workspace.

1. Create `packages/<name>/` with `src/index.ts`, `package.json`, and `tsconfig.json`
   (see existing packages — the per-package tsconfig is required for ncc compatibility).
2. Create `.github/actions/<name>/action.yml` referencing `dist/index.js`.
3. Add `"build:<name>": "ncc build packages/<name>/src/index.ts -o .github/actions/<name>/dist"`
   to root `package.json`.
4. Run `pnpm run build:<name>` locally and commit the `dist/`.
5. Add `.github/actions/<name>/dist/** -diff linguist-generated=true` to `.gitattributes`.
6. Add a job to `apps-build-actions.yml` so the dist rebuilds automatically on `main`.
