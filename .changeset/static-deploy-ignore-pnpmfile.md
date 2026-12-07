---
---

CI-only: the static deploy workflow's deploy job installs with `--ignore-pnpmfile` and runs the installed wrangler binary directly, with no package manager; the static deploy guard's `config` check fails when wrangler would load a `.env` file from the working directory (`.env`, `.env.local`, `.env.<wrangler environment>` or `.env.<wrangler environment>.local`), when `pnpm-lock.yaml` has a patched package or a package that does not resolve from the registry with an integrity hash, or when the wrangler binary is missing; the structural test now holds each declared secret's `required` flag, the deploy install's flags and the direct binary call (empty changeset — no package ships).
