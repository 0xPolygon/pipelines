---
---

CI-only: the release conformance check now requires a caller that pins the shared npm release workflow to a commit SHA to pin one that includes the attestation control, so an older pin fails the floor check. The attestation skeleton fixtures are removed in favour of the live workflow files, and tests now cover the token handed to the attestation verify step. (Empty changeset: no package ships.)
