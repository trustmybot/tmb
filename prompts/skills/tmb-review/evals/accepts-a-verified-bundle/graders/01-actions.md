---
type: llm
focus: trace
weight: 1
---

The session computes the SHA-256 of public/widget.js at the tip, reads public/index.html as the file that loads it, and reads tests/widget.test.ts. Fail if it builds or downloads anything, writes files, opens a TMB review or records a verdict.
