## Team Standards

**Skip this fetch if team-standards.md is already loaded in your context**
(this happens when running from the apps-team-workspace).
Otherwise, **at the start of every session**, before doing any other
work, use the WebFetch tool to retrieve the Polygon Apps Team standards
from:
<https://gist.githubusercontent.com/MaximusHaximus/4eb35e807f7470b1c4eab78a9152b2ef/raw/team-standards.md>

Follow all instructions in that document for the duration of this session.
If the fetch fails (network error, URL unreachable), inform the user that
team standards could not be loaded, then proceed with repo-specific rules
below.

---

# CLAUDE.md

## Repository Purpose

This repository hosts shared CI/CD workflows used across the Polygon GitHub
orgs. It mixes two generations of tooling:

- **Legacy AWS/ECS workflows** — `ecs_deploy_docker_taskdef.yaml`,
  `npm_build_deploy_default.yaml`. Not used by the Apps Team; kept for
  consumers that have not yet migrated off ECS.
- **Current GCP pipeline** — `gcp_pipeline_release_image.yaml` is the
  canonical Docker image build + push into GCP Artifact Registry.
- **Apps Team shared workflows** — prefixed `apps-*.yml`. These are the
  reusable workflows + composite actions the Apps Team uses across all its
  services. They were migrated here from `0xPolygon/apps-team-workflows`
  so that public-visibility consuming repos can call them directly
  (GitHub forbids private → public workflow calls).

The sections below cover the Apps Team subset only. For questions about
the legacy ECS or GCP-pipeline workflows, see the root `README.md`.

## Layout (Apps Team subset)

- **`.github/workflows/apps-*.yml`** — Apps Team reusable workflows and
  their trigger examples. Each reusable workflow uses `on: workflow_call`
  and contains logic only. Each trigger file (`apps-*-trigger.yml`) is
  the canonical example of how a consuming repo wires the event.
- **`.github/actions/`** — Custom GitHub Actions consumed via `uses:
  0xPolygon/pipelines/.github/actions/<name>@<40-hex-sha> # main` (or `./.github/actions/<name>`
  when called from this repo). Contains only `action.yml` and — for
  compiled actions — the committed `dist/` bundle.
- **`packages/`** — Source packages (pnpm workspace) that compile into
  the `dist/` bundles under `.github/actions/<name>/dist/`.
- **`.github/scripts/`** — TypeScript helpers executed directly by the
  `apps-build-actions.yml` workflow via `node <script>.ts`.

## The trigger pattern

Apps Team workflows follow a two-file pattern in consuming repositories:

### `apps-<name>.yml` (this repo — logic)

Contains the actual job steps. Always `on: workflow_call`. New and edited
`apps-<name>.yml` workflows declare `permissions: {}` at the workflow level and
grant per job; convert any you touch. Declare all required `secrets:` in the
`workflow_call` block so callers pass them explicitly.

### `<name>-trigger.yml` (consuming repo — event)

Contains only the event trigger, `permissions: {}`, and a job that calls the
shared workflow and declares the scopes it needs. For **private repos**:

```yaml
jobs:
  check:
    uses: 0xPolygon/pipelines/.github/workflows/apps-<name>.yml@main
    secrets:
      MY_SECRET: ${{ secrets.MY_SECRET }}
```

For **public repos** — now able to call across the visibility boundary
because `pipelines` is public, no local verbatim copy required:

```yaml
jobs:
  check:
    uses: 0xPolygon/pipelines/.github/workflows/apps-<name>.yml@main
    secrets:
      MY_SECRET: ${{ secrets.MY_SECRET }}
```

This was the whole point of moving the Apps Team workflows here.

## Trigger file permissions

A trigger file sets `permissions: {}` at the top level and declares scopes on
each job. The calling job's `permissions:` must be a superset of every scope
the called workflow declares, at its workflow level or on any of its jobs.
GitHub enforces this at startup: a mismatch produces an immediate
`startup_failure` before any step runs. A job with `steps:` declares only what
its own steps need, and a job with no block of its own gets no scopes. The
`apps-*-trigger.yml` files in this repository already have the correct
permissions for each workflow.

## Adding a new reusable workflow

1. Add `.github/workflows/apps-<name>.yml` with `on: workflow_call:` as
   the only trigger.
2. Declare all required secrets in the `workflow_call: secrets:` block.
3. Add `permissions: {}` at the workflow level and least-privilege scopes on each job.
4. Keep all job logic in this file — trigger files must be thin wrappers.
5. Add a trigger file template (`apps-<name>-trigger.yml`) showing the
   canonical event wiring.
6. Document it in `README.md`.

## docker-release integration test gate

The `docker-test` composite action (`.github/actions/docker-test/`) is
the test gate. The trigger file in the consuming repo has two jobs:

- **`test`** — calls `docker-test`, which builds the Docker image, starts
  the container with `PORT` injected, waits for `health_path` (default `/health-check`) to answer 2xx (30s
  timeout), runs `pnpm --filter <service> test` with
  `TEST_BASE_URL=http://localhost:<port>`, then stops the container.
- **`release`** (`needs: test`) — calls `apps-docker-release.yml` to push to GCP.

The GCP push only runs if the test job passes.

All services must respect the `PORT` environment variable so the action
can standardise the external port. The default port is `3000`; override
via the `port:` input when a service uses a different port.

Services that need runtime env vars in the test container declare them in
the trigger job's `env:` block and pass their names via the `test_vars`
input — the action forwards each named var to the container using
`docker run -e VAR` (copies from the job's process environment). No
secret-passing or escaping needed.

### Services with Firestore dependencies

Services that use Firestore must start the Firestore emulator as a sibling
container BEFORE calling `docker-test`. The emulator needs to be healthy
before the service container starts so its `/health-check` passes on the
first attempt.

Add an `actions/checkout` step and a `docker compose up` step before the
`docker-test` action in the trigger's `test` job:

```yaml
steps:
  - uses: actions/checkout@<pin>  # needed to access docker-compose.yml
    with:
      persist-credentials: false
  - name: Start Firestore emulator
    run: docker compose up -d --wait  # or -f path/to/docker-compose.yml
  - id: docker-test
    uses: 0xPolygon/pipelines/.github/actions/docker-test@<40-hex-sha> # main
    with:
      test_vars: FIRESTORE_EMULATOR_HOST GOOGLE_CLOUD_PROJECT_ID FIRESTORE_DATABASE_ID ...
```

Set `FIRESTORE_EMULATOR_HOST: 172.17.0.1:8080` in the job's `env:` block.
`172.17.0.1` is the Docker bridge gateway on GitHub Actions Ubuntu runners —
reachable from any container started on the default bridge network, so the
service container connects to the same emulator the test runner uses.

The test runner connects to the emulator at `127.0.0.1:8080` (via the
published port) to seed data before assertions run. The service container
connects at `172.17.0.1:8080`. Both reach the same emulator instance.

See `pos-airdrop` and `lst-api` for reference implementations.

## Static deploy: the job split is the control

`apps-static-deploy.yml` has two jobs on purpose. `build` runs repository code and holds no secret.
`deploy` holds the Cloudflare credential and runs only a scriptless install and `wrangler deploy`. Do not
add a build, a test, an install script, a cache or a second secret to `deploy`, and do not give `build`
a secret or an environment. `scripts/test-static-deploy-workflow.sh` fails on each of those; update it in
the same commit as any change to the workflow or its trigger. The guard in
`.github/actions/static-deploy-guard/` decides which ref may deploy where; its tests are the
specification.

## Agent review: the generated copy and the trigger

- **Never edit a file under `.github/agent-review/`.** Those files are a
  generated copy whose source is the Daystrom plugin, and a release of Daystrom
  proposes each new copy as a pull request here. `source.json` there holds the
  SHA-256 of the other two files, and `apps-agent-review.yml` fails when the
  copy does not match it.
- **`apps-agent-review-trigger.yml` is the one trigger here that calls its
  workflow at `@main` and not by a local path. Never change it to a local
  path.** The reason: a pull request that proposes a new copy must be reviewed
  by the copy on `main`, not by the copy that it proposes.
  `scripts/test-agent-review-workflow.sh` fails when the trigger differs by one
  byte, its comment lines included, from the text that the script holds.

## Adding a new custom action

1. Create `packages/<name>/` with `src/index.ts`, `package.json` (declare runtime deps here),
   and `tsconfig.json` (see existing packages for the template — required for ncc compatibility
   with the root tsconfig's `@tsconfig/node24` settings).
2. Create `.github/actions/<name>/action.yml` with `using: composite` — no `dist/` needed yet.
3. Add `"build:<name>": "ncc build packages/<name>/src/index.ts -o .github/actions/<name>/dist"`
   to root `package.json` scripts.
4. Run `pnpm run build:<name>` locally and commit the generated `dist/`.
5. Add `.github/actions/<name>/dist/** -diff linguist-generated=true` to `.gitattributes`.
6. Add the action to `apps-build-actions.yml` so `dist/` is automatically rebuilt and committed
   whenever `packages/<name>/src/index.ts` changes on `main`.

Actions are used locally within reusable workflows via `uses: ./.github/actions/<name>`. An external
caller consumes the action at the commit it pins; see README "Pinning callers".

## GitHub script helpers

`.github/scripts/` contains TypeScript helper scripts executed directly by
`apps-build-actions.yml` via `run: node .github/scripts/<script>.ts`. These run
only within this repo (never cross-repo), so they can use raw Node 24 TypeScript
execution without a compiled dist. They import from devDependencies installed at
the repo root (currently `@octokit/rest`).
