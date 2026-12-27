# Learning from slow, flaky and missing tests

Read this in Step 2 when tests take too long, fail by chance, grow without end, or miss what they should catch.

## Where the evidence is

| To see | Where |
|---|---|
| Failed remote checks of a period, with the tests that failed | Call MCP tool: `failed_check_list`, with `since` and `until` |
| Whether the branch's review ran the failed test | `reviewTests` there: the failed tests by how each ended in the review, such as `not_in_run` or `passed`; `rest` is the ending of those not named, and `no_result` settles nothing: no review's tests ran on that commit, or one of them newly failed |
| Whether it failed by chance | Its `ending` there: `rerun` means the same commit passed later |
| Whether it came back elsewhere | Its `repeats` there |
| How long a close's checks took | Call MCP tool: `task_history`, for a few recent tasks: `durationMs` of each command |
| How long each test takes | The test runner's own report. tmb does not keep it |
| Which tests run at a close and at a review | Call MCP tool: `settings_get`: `checks` and `pr_tests` |

For how the suite grew, count the test files and lines at the first and the last commit of the time.

Then ask two questions of one recent slow run, in this order:
1. **Should these tests have run at all?** Compare the modules the change touched with the modules of the tests that ran. A run far outside the change costs more than any slow test in it.
2. **Of those that should, where does the time go?** Add the seconds up by test file and sort. Start with the few files at the top.

Look at the machine too: how many heavy programs ran beside the tests, and which of them you started yourself.

## What usually lies behind it

| Cause | How it shows | What can hold it |
|---|---|---|
| The remote is the first to run a test | The failed test is in no local command, and `reviewTests` has it as `not_in_run` | With the user's yes, quick ones join `checks` and slower ones `pr_tests`, best by the project's own script that picks the tests a change touches |
| One shared test helper changed | The run holds tests of modules the change never touched, all users of that helper | Keep a helper beside the tests of its module; share one only when several modules need it, and let a change to it run its users in the changed modules alone |
| Tests that try every order or input | A few tests take minutes each | Run them only when the code they are about changed |
| A busy machine | Tests that measure time, or that have a time limit, fail together and pass when run again | Stop what overloads it. A test that measures time compares amounts of work instead |
| A flaky test | It passes when the same commit is run again | Fix its cause: a fixed wait, a shared port or folder, an order. Never a rerun rule |
| The machine differs | It passes here and fails there, each time | Run it here as it runs there: an empty home folder, no personal settings, the same versions |
| A few tests take most of the time | A tenth of the tests take more than half of it | Make those cheaper: one prepared setup that each test copies, a smaller one in place of a whole system |
| Many tests prove one thing | A planted fault fails several of them alike | Keep the one that says it best; the others go, with the user's yes |
| Tests grow with each fix | One new test for each case of one rule | One test with a table of cases |

## How to try a change

- Tests that run earlier: take the second part's failures, and count those whose test the new command would have run on that commit. Run it on a few to be sure.
- A faster setup: time the same files three times before and after, on a quiet machine. A gain smaller than the spread is none.
- Removing a test: plant the faults it is there for, one at a time, in a copy of the code. It may go only when a test that stays fails on each. A line that is run is not a line that is checked.

## Do not learn the wrong thing

- When the local run holds every test the remote runs, look at what the remote still finds alone, such as a code scan: that is the next cause.
- Cutting many quick tests saves little. Look at the slowest first, and say the time saved, not the number cut.
- The same failure on several pull requests at once can be one broken base branch: one failure, not several.
- End-to-end tests are few and slow, and hold what no other test sees. Cut them last.
