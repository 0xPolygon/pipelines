---
---

CI-only: the release workflow conformance check now fails a publishing job that makes a global install, other than an npm self-upgrade at an exact version or `corepack enable`, and fails `pnpm fetch` there too (empty changeset — no package ships).
