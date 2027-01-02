# Catalog service, January 2026 UTC

All six branches reached PR CI. Review verdicts and required CI runs appear oldest first. A dash means the initial record was lost. Each review approval ran lint. The review job also ran the catalog suite starting Jan 16, when we enabled it. PR CI required both all month.

| Jan | Branch | Lines changed | Review | Approved SHA | First PR SHA | CI |
|---|---|---:|---|---|---|---|
| 03 | filters | 24 | pass | a01 | a01 | fail, pass |
| 07 | labels | 31 | pass | b01 | b01 | pass |
| 11 | migration | 3200 | fail, pass | c02 | c02 | fail, pass |
| 17 | sort | 19 | fail, pass | d02 | d02 | pass |
| 21 | tags | 26 | pass | e01 | e02 | fail, pass |
| 27 | preview | 22 | —, pass | f02 | f02 | —, pass |

All three red runs failed catalog assertions. For tags, the suite passed at e01. The only subsequent edit inverted the tag predicate at e02 and reverting it fixed the failure. Filters and migration passed after code fixes. Migration needed a schema correction in review and sort needed a null guard.
