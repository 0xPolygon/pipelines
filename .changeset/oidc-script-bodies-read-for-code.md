---
---

CI-only: the release workflow conformance check now reads the package scripts a publishing step calls for code in a job that holds `id-token: write`, as it already did for a job with an npm token; a script that does more than publish, or cannot be read, fails the check (empty changeset — no package ships).
