---
---

CI-only: the release workflow conformance check now accepts a caller pinned to a full commit SHA of the shared release workflow, provided the commit is on the default branch and no older than a required floor commit; a pin it cannot verify fails the check, and `@main` always passes. It ships no package.
