---
---

CI-only: the shared CI composite action, the changeset check and the codegen drift check skip the release bot's own changeset-release/* pull requests in the same repository, and run for every other pull request. A structural test pins the condition in all three files. No caller changes required (empty changeset: no package ships).
