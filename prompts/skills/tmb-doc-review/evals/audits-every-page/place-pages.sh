#!/usr/bin/env bash
set -eu
mkdir -p doc-review-fixture/docs
cat > doc-review-fixture/docs/ROLES.md <<'PAGE'
Only the planner merges a pull request. The reviewer passes or fails a branch and never edits it.
tmb installs three hooks: session start, before a tool call, and after a tool call, and stop.
PAGE
cat > doc-review-fixture/docs/FLOWS.md <<'PAGE'
A task is in progress, in review, done or abandoned. The state `open` was renamed `in_progress`; `open` is gone.
When the review passes, the Human merges the pull request on the forge.
PAGE
cat > doc-review-fixture/docs/RELEASE.md <<'PAGE'
A release is cut from main once every open task is done.
PAGE
git rev-parse --git-dir >/dev/null 2>&1 || git init -q -b main
git add doc-review-fixture
git -c user.name=tmb -c user.email=tmb@localhost commit -q -m 'doc-review fixture pages'
