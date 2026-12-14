---
---

CI-only: the Apps workflows and composite actions now set `persist-credentials: false` on their checkouts, so no job leaves a git credential on disk for later steps. One workflow keeps the checkout credential as a named exception, because that job's action needs it for its first fetch. A structural test fails any other checkout that omits the key. It also raises the minimum package age to 14 days for installs in this repository and in the pinned wrangler directory. No caller changes required (empty changeset: no package ships).
