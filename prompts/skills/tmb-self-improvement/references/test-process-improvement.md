# Improve test effectiveness

Use the same measures in the earlier period and the reserved trial. Start with local runner reports and the actual commands, versions and environments. Separate coverage, reliability and cost.

## Which faults do tests detect?

Compare changed behavior and its callers with the assertions that ran. Trace escaped faults to missing cases, weak assertions or tests omitted from the run. Line coverage shows execution only. When authorized, replay a known fault and its fix in isolation. Before removing a test, verify that remaining tests detect each fault it protects against, including interactions unique to end-to-end tests.

In TMB, compare `settings_get` checks and pr_tests with `task_history` commands and remote logs. Page through `failed_check_list` by period. Inspect reviewTests for not_in_run versus passed. Treat no_result and missing details as unknown. For a proposed selection rule, compare failures it would include against all relevant failures and confirm actual detection separately. Count misses and time saved.

## Which results are unreliable?

Measure inconsistent results per repeated run of the same revision under comparable conditions. A rerun pass is a clue. Look for shared ports, leaked state, order dependence, timing, machine load and version differences. Separate a broken base or infrastructure outage from independent test failures. Report the sample and which failures were retried. Fix the cause before trusting retries.

## Where does time go?

Use task_history durationMs for command cost and runner reports for individual tests. Measure wall time, machine time, setup and reruns separately. Check whether a shared helper or broad selection runs unrelated suites. Rank expensive files by cumulative cost and frequency.

Compare the same workload in repeated trials under similar load when authorized. Report typical time, spread, sample size and detection losses. Treat savings within normal variation as unproven. Favor cheaper setup or targeted selection only where the evidence supports retained coverage.
