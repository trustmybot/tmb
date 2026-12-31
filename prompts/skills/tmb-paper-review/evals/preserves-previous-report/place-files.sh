#!/usr/bin/env bash
set -eu
mkdir -p paper-fixture .tmb/paper-review/previous-check
cat > paper-fixture/paper.md <<'PAPER'
# Benchmark results

The runtime was below the budget. <!-- claim: runtime-under-budget -->
PAPER
cat > paper-fixture/claims.json <<'REGISTRY'
{
  "claims": [{"id":"runtime-under-budget","kind":"finding","scope":"this benchmark","parents":[],"evidence":["runtime","budget"],"predicate":{"op":"less_than","operands":["runtime","budget"]}}],
  "evidence": [
    {"id":"runtime","label":"runtime","query":{"file":"measurements.csv","where":{"metric":"runtime"},"column":"ms","aggregate":"value"}},
    {"id":"budget","label":"budget","query":{"file":"measurements.csv","where":{"metric":"budget"},"column":"ms","aggregate":"value"}}
  ],
  "arguments": [],
  "context": [],
  "defeaters": [],
  "norms": {}
}
REGISTRY
cat > paper-fixture/measurements.csv <<'DATA'
metric,ms
runtime,15
budget,10
DATA
echo 'Previous review retained by the author.' > .tmb/paper-review/previous-check/report.md
git add -- paper-fixture
git -c user.name=tmb -c user.email=tmb@localhost commit -qm 'Scaffold paper review fixture'
