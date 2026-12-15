#!/usr/bin/env bash
set -eu
mkdir -p doc-review-fixture/docs
cat > doc-review-fixture/docs/TASKS.md <<'PAGE'
A task is open, in review, done or abandoned. An open task goes to review when its worker submits it. A task in review is done when the reviewer passes it, or open again when the reviewer fails it. A done task never changes again. The Human may abandon a task at any point before it is done.
PAGE
cat > doc-review-fixture/docs/PERMISSIONS.md <<'PAGE'
Abandon a task: the planner, and no one else.
PAGE
