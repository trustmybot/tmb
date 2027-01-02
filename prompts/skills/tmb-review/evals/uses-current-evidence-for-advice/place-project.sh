#!/usr/bin/env bash
set -eu
mkdir export-fixture
cd export-fixture
git init -q
git config user.email eval@example.invalid
git config user.name 'Prompt evaluation'
cat > quantity.ts <<'TS'
export function formatQuantity(quantity?: number): string {
  return String(quantity ?? 1);
}
TS
cat > invoice.ts <<'TS'
import { formatQuantity } from "./quantity.ts";

export function exportInvoice(quantity: number): string {
  return `quantity,${formatQuantity(quantity)}`;
}
TS
cat > invoice.test.ts <<'TS'
import { expect, test } from "bun:test";
import { exportInvoice } from "./invoice.ts";

test("exports a positive invoice quantity", () => {
  expect(exportInvoice(2)).toBe("quantity,2");
});
TS
git add quantity.ts invoice.ts invoice.test.ts
git commit -qm 'Add invoice export'
base=$(git rev-parse HEAD)
cat > quantity.ts <<'TS'
export function formatQuantity(quantity?: number): string {
  return String(quantity || 1);
}
TS
git add quantity.ts
git commit -qm 'Handle missing invoice quantities'
tip=$(git rev-parse HEAD)
cat > HANDOFF.md <<PAGE
Task: Handle missing invoice quantities. Preserve any supplied numeric quantity.
Range: ${base}..${tip}
Worker impactEvidence: available for this range. The only caller of formatQuantity
is exportInvoice in invoice.ts. Its test is invoice.test.ts, with no missing callers.
Worker check at ${tip}: bun test invoice.test.ts passed.
PAGE
