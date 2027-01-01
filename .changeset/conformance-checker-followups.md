---
---

CI-only: the release workflow conformance check reads the scripts a local composite action runs in a job holding `id-token: write` for a registry runner, compares the names of `with:` inputs without regard to case, and has more tests. No package or bundle behaviour for consumers changes beyond that (empty changeset: no package ships).
