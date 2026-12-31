# Shared rules

Write one concrete standing instruction for the roles that need it on every run. For a shipped rule, use `prompts/rules/<name>/RULE.md`. With no header it applies to every role. A header can limit its reach to shipped roles:

```yaml
---
roles: worker, reviewer
---
```

For example, if the worker and reviewer should cite the file and line for a claim, use one rule scoped to both, then verify the instruction appears in both assembled prompts. Keep situational steps in a skill. Place a requirement that must always hold behind a deterministic gate and check that the gate covers the relevant callers before removing its prose safeguard.

Check the total rule budget and the resulting role prompts with the repository lint. Keep role names and section coverage current when the rule's audience changes.
