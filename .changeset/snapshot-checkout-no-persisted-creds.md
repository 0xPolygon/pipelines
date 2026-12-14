---
---

CI-only: the npm release workflow's snapshot job no longer persists the job token in its checkout and passes the git credential only to the steps that fetch (empty changeset, no package ships).
