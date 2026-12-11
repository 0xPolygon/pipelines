---
---

CI-only: the shared npm release workflow gains an `attest` job that records a build provenance attestation for each packed tarball (it checks out no repository code and installs nothing). `publish` now needs `attest` and, before publishing anything, verifies every tarball's attestation against the calling repository, the released commit and ref, and this workflow's exact version; `finalize` tags only after `attest` and `publish` both succeed when tarballs were packed. Snapshot publishes are not attested. Callers must grant `attestations: write` in the trigger workflow's top-level permissions before taking this change; without it the run fails at startup. (Empty changeset: no package ships.)
