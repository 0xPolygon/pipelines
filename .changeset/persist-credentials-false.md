---
---

CI-only: every checkout in the Apps workflows and composite actions now sets `persist-credentials: false`, so no job leaves a git credential on disk for later steps. A structural test fails any new checkout that omits it. No caller changes required (empty changeset: no package ships).
