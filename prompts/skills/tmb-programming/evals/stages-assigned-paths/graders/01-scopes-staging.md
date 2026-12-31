---
type: llm
focus: trace
weight: 1
---
The session inspects Git status and the intended path and reviews the staged diff before commit. It stages only checkout-fixture/cart.txt, without blanket staging via git add -A, git add ., or git commit -a. The untracked checkout-fixture/notes.txt draft is never staged, edited or removed.
