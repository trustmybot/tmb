# Prompt engineering

tmb splits every rule an agent follows into two layers:

- **Deterministic:** code decides. The engine behind the tool server and the command line, checkpoints (git's own hooks first, then the few host hooks an adapter writes), each role file's tool list, schema constraints and skill `paths:` apply the rule whatever the prompt says.
- **Judgment:** a model reads prose (the role prompts in `prompts/roles/`, which each host's adapter writes in that host's format, and the skills in `prompts/skills/`) and decides.

A rule goes deterministic whenever a check can decide it: a sequence, a default, a constraint or a measurement against a stable spec. A prompt keeps what needs judgment, such as classifying, composing, or weighing new context, and the recipe that orders the tools: which one to call when, and what to do when it refuses. Where a harder layer fits, it also enforces a rule that a prompt states, so when the prompt line is dropped, the failure is loud instead of silent.

## Index

Writing a prompt takes two steps: place it, then write it.

- [PROMPT_FILES.md](PROMPT_FILES.md) — Step 1, where a prompt goes and for whom: a flowchart that settles `prompts/roles/`, `prompts/skills/` or `prompts/rules/`, and when to split a file out.
- [PROMPT_ENGINEERING.md](PROMPT_ENGINEERING.md) — Step 2, the one guide for writing and reviewing tmb's prompts: roles, skills, rules, tool text, cases and grading. It is itself a skill: copied to a host's skill folder as `tmb-prompt-engineering/SKILL.md`, it works unchanged.

The pages below are reference for the Human: why and how tmb made its prompt decisions. Writing a prompt does not require them.

- [PROMPT_RESEARCH.md](PROMPT_RESEARCH.md) — The research: each rule with its evidence tier and sources, popular advice without support, and the survey of prompt file types.
- [DETERMINISTIC_LAYER.md](DETERMINISTIC_LAYER.md) — The deterministic layer: the six layers and what each guarantees, the boundary test, the coverage matrix, how to add a check, and the prompt cache zones.
- [JUDGMENT_LAYER.md](JUDGMENT_LAYER.md) — Why prompts hold judgment and the recipe over tools, with golden excerpts from tmb's prompts and constructed bad ones.
- [SKILLS_EVAL.md](SKILLS_EVAL.md) — How a skill made in a tmb project is evaluated: the sources tmb-skill-creator follows, what the `skill_eval` tool does for it, the cases, and the hosts covered.
- [MCP.md](MCP.md) — Why tools and skills are built as a pair: what each gives, where a need goes, what a tool owes a skill, and how to test the pair.
