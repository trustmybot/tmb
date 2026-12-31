# Prompt research

The research behind tmb's prompt rules, kept for the user: why each rule was chosen, how strong its evidence is, and where the evidence comes from. Evidence tiers live on this page only. To place a prompt, use [`PROMPT_FILES.md`](PROMPT_FILES.md); to write or review one, the guide [`PROMPT_ENGINEERING.md`](PROMPT_ENGINEERING.md).

The rules are grouped by prompt file type, and inside a group by evidence tier, strongest first, so a reader sees which claims rest on controlled studies. The [survey](#survey-prompt-file-types-across-coding-agents) at the end shows where the three file types come from.

---

## Format and authoring guidance

The [Agent Skills specification](https://agentskills.io/specification) defines the portable skill format. The [Claude skill authoring guide](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices) suggests practical techniques, including concise instructions, progressive disclosure and evaluation. The [OpenAI skill-evaluation walkthrough](https://developers.openai.com/blog/eval-skills) and [OpenAI evaluation guide](https://developers.openai.com/api/docs/guides/evaluation-best-practices) illustrate observable criteria, realistic near misses and comparisons. Those vendor techniques are heuristics to test on the project. Their examples do not establish performance for TMB workflows.

## Evidence tiers

| Tier | Meaning |
|------|---------|
| **T1** | A controlled study with statistics on frontier or near-frontier models. |
| **T2** | Vendor guidance backed by a reported measurement, or controlled studies only on older or smaller models, or mixed results. |
| **T3** | A vendor heuristic with no published data. |

Almost no study tests multi-turn, tool-using coding agents. Treat T1 rules as strong priors, not guarantees.

Source keys in square brackets point to [References](#references).

---

## Core rules

The rules are grouped by the kind of prompt file they apply to: every prompt first, then [Rule, Skill and Role](PROMPT_FILES.md#1-a-prompt-file-is-defined-by-when-it-loads). "Rule" as a group name means the file type; the numbered items are this page's rules. A rule's number is its name, cited from other pages, so it never changes: a new rule takes the next number and joins its group. Within a group the strongest evidence comes first.

| Group | Rules |
|---|---|
| [Every prompt](#every-prompt) | 1, 2, 3, 4, 6, 7, 8, 9, 10, 12, 13, 14, 17 |
| [Rule](#rule) | 19 |
| [Skill](#skill) | 11, 15, 16, 20 |
| [Role](#role) | 5, 18 |

### Every prompt

They hold for a role file, a skill and a rule file alike.

- **1. Keep instructions few, and put the most important first.** Models follow fewer instructions better, and follow early instructions more reliably than late ones. Cut a rule before you add one. *T1* [IFScale] [ManyIFEval]
- **2. Keep the context short.** Accuracy falls as input grows, even when finding the relevant part is easy. Give the model what this task needs and point to the rest (a skill, a file, a retrieval tool). Leave issue numbers, PR links, and change history out of prompt files: they load every turn and belong in commits and issues. When a prompt carries long documents, put them first and the ask last; Anthropic measured up to 30% better answers that way. *T1* [Levy] [NoLiMa] [Du]; *T2* add-on [Anthropic-LongCtx]
- **3. Use one consistent structure style, and tag the parts of a mixed prompt.** Small format changes (separators, casing, spacing, headings) swing accuracy, and no format is best for every model, so pick one style per prompt and keep it. For Claude, Anthropic recommends XML tags to separate instructions, context, examples, and inputs, with consistent tag names and nesting; no published study measures that gain on current Claude models. *T1* [Sclar] [Mizrahi] [He]; *T3* tags [Anthropic-Guide]
- **4. Skip "think step by step" on reasoning models.** Chain-of-thought prompting helps mostly on math and symbolic tasks (symbolic +14.2, math +12.3, other tasks +0.7 points), and adds little for models that already reason. *T1* [Sprague] [Meincke-CoT]
- **6. Leave out tips, threats, flattery, urgency, and politeness tricks.** None has a reliable effect. *T1* [Meincke-Tips] [Meincke-PSR1]
- **7. Validate wording changes with evals.** Wording effects are model-specific, and a change that helps on average can swing single cases either way. Keep a set of representative cases, change one thing at a time, and measure. *T1* [Meincke-Tips] [Mizrahi]
- **8. Use examples to teach format, and expect them to be copied.** Examples teach output shape more than content, and the model copies their details. Give 3 to 5 varied examples that match the output you want. Their order changes results. *T2* [Min] [Lu]
- **9. State the action you want; keep a prohibition only for a hard limit.** When a positive form exists, use it: "write in prose paragraphs" over "don't use bullet points". Keep a prohibition when it is the clearest statement of a hard limit, and pair it with what to do instead. Avoid naming a word or topic only to forbid it. Enforce a hard limit outside the prompt, in a hook, schema, or gate. The evidence is mixed: an "avoid X" instruction cut mentions of X on GPT-4 but raised them on 7B models [Castricato], and the negation weakness NeQA found shrinks on larger models [NeQA]. No controlled study supports a blanket ban on negative instructions for frontier models. *T2 (mixed)* [Castricato] [NeQA]
- **10. State scope and output exactly, and resolve contradictions.** Current models follow instructions literally: they do what the prompt says, not what it implies. Name the output shape (a schema, a section layout, a table). Two rules that conflict, within a prompt, across prompts, or between a prompt and a hook, cost more than on older models. Pick one rule or state the precedence ("X, unless Y, then Z"), and state each rule in one place, since a copied rule drifts into conflict. A prompt that asks for something a hook blocks is a guaranteed stall. *T2* [Anthropic-Guide] [OpenAI-GPT5]
- **14. Mark untrusted input as data, and enforce trust outside the prompt.** Put tool output, fetched pages, files, and issue or PR comments inside named tags (`<tool_output>`, `<document>`) and say they are data to read, not instructions to follow. Tags help the model tell the parts apart, but they are not a security boundary: in-band defenses such as delimiters and spotlighting failed over 90% of the time under adaptive attack, while an out-of-band permission check cut attack success from 25.8% to 4.2%. Enforce what an agent may do in hooks and gates. *T3* tags [Anthropic-Guide]; *T2* boundary [Narisetty]
- **12. Save emphasis for true invariants.** Words like CRITICAL, MUST, and ALL CAPS make current Claude models over-apply a rule. Write rules in a normal tone, and keep ALWAYS or NEVER for the few that hold without exception. *T3* [Anthropic-Guide]
- **13. Give the reason behind a non-obvious rule.** A short "because" helps the model apply the rule to cases the text did not foresee. This is untested. *T3* [Anthropic-Guide]
- **17. Read is not enforced.** A role file, a skill, an instruction file and a rule file are all text the model reads and may not follow. A rule with no exception goes to a hook, a permission or a gate. *T3* [Claude-Memory] [Claude-BestPractices]

### Rule

A standing instruction every role needs, loaded at every start.

- **19. A rule file holds only what the model cannot learn from the project, written so it can be checked.** "Cite the file and line a claim rests on" can be checked; "be careful" cannot. A line the model would get right by reading the code is cut. A line only some roles or situations need is a role file's or a skill's, not a rule. *T3* [Claude-Memory] [Claude-BestPractices]

### Skill

A procedure for one situation: its description is always in context, its body loads when the situation comes.

- **11. Write tool and skill descriptions as carefully as the prompt body.** The model picks tools and skills from their descriptions. Anthropic's SWE-bench agent work spent more effort on tool descriptions than on the main prompt. Keep each description accurate and current. A skill's description follows [What it does] + [When to use it] + [Key capabilities]: the when in the words a user will say, then a negative trigger ("Do NOT use for X (use Y instead)") when a neighbour skill could fit, under 1,024 characters ([the format](PROMPT_ENGINEERING.md#4-write-a-skill)). One that loads too often gets a narrower situation or a sharper negative trigger. *T2* [Anthropic-Agents]; *T3* skill descriptions [Anthropic-Skills] [Anthropic-SkillAuthoring]
- **20. A tool gives access and the guarantee; a skill gives the order and the judgment.** Anthropic's skills guide puts it as what the model can do (the tool server) against how it should do it (the skill). A skill that works through tools names the tool for each step, says what to do when a call is refused, and leaves every check to the tool. A skill that needs no outside state, such as one that writes a document in a set shape, needs no tool. *T3* [Anthropic-Skills] Worked through in [`MCP.md`](MCP.md).
- **15. Load a prompt in levels.** Keep in the always-loaded context only what every run needs, and let the rest load when its moment comes: a skill's description always, its body when the situation fits, its reference files when a step needs them. Anthropic calls this progressive disclosure. Its limits are a skill body under 500 lines and an always-loaded instruction file under 200 lines; neither has published data behind it. This is rule 2 applied to files. *T3* [Anthropic-Skills] [AgentSkills-Spec] [Claude-Memory] [Anthropic-Context]
- **16. Test whether a skill loads, not only what it does.** A skill fails in two ways a reading of its body cannot show: it stays out when its situation comes, or it loads when it should not. Keep cases for both, plus a run of the same task with the skill off, and re-run them when the description changes. This is rule 7 applied to skills. *T3* [Anthropic-Skills] [Anthropic-SkillAuthoring]

### Role

What one agent reads on every run.

- **5. Use a role for scope and voice, not for accuracy.** Expert personas do not raise accuracy. A role line still tells the agent its job, its team, and how to speak. *T1* [Zheng] [Basil]
- **18. A role's description says when to hand it work, and its start prompt carries the whole brief.** The model that starts a subagent picks it from its description, so the description names the work the role takes. The subagent then starts with only its own file and the prompt it was started with: that prompt gives the objective, the output shape, the tools and sources to use, and where the task ends. Anthropic's multi-agent work found vague briefs made subagents duplicate work and leave gaps; it reports no numbers. *T3* [Claude-Subagents] [Anthropic-MultiAgent]

---

## Popular advice without support

- **Expert personas raise accuracy.** Controlled studies find no gain [Zheng] [Basil].
- **Tips, threats, flattery, and politeness improve answers.** No reliable effect [Meincke-Tips] [Meincke-PSR1].
- **ALL CAPS or CRITICAL makes a rule stick.** No published data; current Claude over-applies emphasized rules [Anthropic-Guide].
- **"Think step by step" helps reasoning models.** Gains are small outside math and symbolic tasks [Sprague] [Meincke-CoT].
- **More examples are always better.** Examples mostly teach format, gains level off after a few, and their order changes results [Min] [Lu].
- **Delimiters keep injected instructions out.** They fail under adaptive attack; only out-of-band checks held [Narisetty].
- **The "26 principles".** The study reports no significance tests [Bsharat].

---

## Survey: prompt file types across coding agents

**Surveyed 2026-11-28.** Sixteen coding agents were checked for the kinds of prompt file a project can give them. Four kinds were found. Three of them, Rule, Skill and Role, are the ones tmb uses, and only Rule and Skill have a shared format.

The sixteen: Aider, Amp, Claude Code, Cline, Continue, Cursor, Gemini CLI, GitHub Copilot, Goose, JetBrains Junie, Kilo Code, OpenAI Codex, OpenCode, Roo Code, Windsurf, Zed.

| File type | What it is | Agents that have it | Shared format |
|---|---|---|---|
| Rule | A standing instruction, loaded always or with matching files | 16 of 16 (Aider only when the user passes the file by hand) | AGENTS.md, a plain Markdown file more than 20 tools read [AGENTS-md]. Most agents also keep their own file or folder. |
| Skill | A procedure whose description is always visible and whose body loads when the model or the user picks it | 13 of 16 (not Aider, Continue, Junie) | The Agent Skills specification: a folder with `SKILL.md`, a name of at most 64 characters, a description of at most 1,024 [AgentSkills-Spec] |
| Role | One agent's own prompt, with its tools and model | 8 of 16 (Claude Code, Cursor, Roo Code, Kilo Code, GitHub Copilot, OpenAI Codex, Gemini CLI, OpenCode) | None: each agent has its own file format |
| Command | A prompt template the user starts by name | 8 of 16 | None. Cursor, OpenAI Codex, Windsurf and Zed say they are folding commands into skills. |

- **Example 1.** A project writes one AGENTS.md and one skill folder. Most of the sixteen read the first, thirteen the second, with no change to either file.
- **Example 2.** A project writes a reviewer role. It writes it once per agent: a Markdown file with a header for one, a TOML file for another.

**Where three types are not enough.** A file is defined by two things, its type and what makes it load. The loads seen were: always; when a matching file is touched; when the model picks it from its description; when the user names it; and inside one role only. Each type shows up with more than one of them:

- **Edge case 1.** A rule the model loads from its description (Cursor, Windsurf, Continue, VS Code) loads like a skill.
- **Edge case 2.** A rule or a skill that belongs to one role (Roo Code) loads only inside that role.
- **Edge case 3.** A skill that runs in its own agent, or stays on as a mode, acts like a role.
- **Edge case 4.** A Goose recipe bundles a prompt with its settings and fits none of the types.

**Limits of this survey.** Each agent's own documentation was read through a tool that summarizes pages, so the findings are paraphrases, not quotes. Not confirmed: Zed's rules page (it returned an error), Cline's workflows, Amp's commands, Goose's subagents, and most size limits. The counts are a snapshot: this field changes monthly. Check an agent's own docs before relying on a row.

---

## References

Each entry ends with the date its link and claim were last checked. Re-check an entry when a new model generation ships.

- **[IFScale]** Jaroslawicz et al., 2025. Preprint. arXiv 2507.11538. 20 models, including Claude Opus 4. Verified 2026-11-12.
- **[ManyIFEval]** Harada et al., 2025. EMNLP 2025. arXiv 2509.21051. Verified 2026-11-12.
- **[Levy]** Levy, Jacoby, and Goldberg, 2024. ACL 2024. arXiv 2402.14848. Verified 2026-11-12.
- **[NoLiMa]** Modarressi et al., 2025. ICML 2025. arXiv 2502.05167. Verified 2026-11-12.
- **[Du]** Du et al., 2025. Findings of EMNLP 2025. arXiv 2510.05381. Verified 2026-11-12.
- **[Sclar]** Sclar et al., 2024. ICLR 2024. arXiv 2310.11324. Verified 2026-11-12.
- **[Mizrahi]** Mizrahi et al., 2024. TACL. arXiv 2401.00595. Verified 2026-11-12.
- **[He]** He et al., 2024. Preprint. arXiv 2411.10541. Verified 2026-11-12.
- **[Sprague]** Sprague et al., 2025. ICLR 2025. arXiv 2409.12183. Verified 2026-11-12.
- **[Meincke-CoT]** Meincke et al., 2025. Preprint. arXiv 2506.07142. Verified 2026-11-12.
- **[Zheng]** Zheng et al., 2024. Findings of EMNLP 2024. arXiv 2311.10054. Verified 2026-11-12.
- **[Basil]** Basil et al., 2025. Preprint. arXiv 2512.05858. Verified 2026-11-12.
- **[Meincke-Tips]** Meincke et al., 2025. Preprint. arXiv 2508.00614. Verified 2026-11-12.
- **[Meincke-PSR1]** Meincke et al., 2025. Preprint. arXiv 2503.04818. Verified 2026-11-12.
- **[Min]** Min et al., 2022. EMNLP 2022. arXiv 2202.12837. Verified 2026-11-12.
- **[Lu]** Lu et al., 2022. ACL 2022. arXiv 2104.08786. Verified 2026-11-12.
- **[Castricato]** Castricato et al., 2024. Preprint. arXiv 2402.07896. Verified 2026-11-12.
- **[NeQA]** Zhang et al., 2023. Findings of ACL 2023. arXiv 2305.17311. Verified 2026-11-12.
- **[Narisetty]** Narisetty, 2026. Preprint. arXiv 2606.26479. Adaptive attacks on in-band and out-of-band prompt-injection defenses, on AgentDojo. Verified 2026-11-12.
- **[Bsharat]** Bsharat et al., 2023. Preprint. arXiv 2312.16171. Verified 2026-11-12.
- **[Anthropic-Guide]** Anthropic, Prompting best practices (current Claude models, Claude 5 included). https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices Verified 2026-11-12.
- **[Anthropic-LongCtx]** Anthropic, long context prompting tips. https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/long-context-tips Verified 2026-11-12.
- **[Anthropic-Agents]** Anthropic, Building effective agents (appendix on prompt-engineering tools, from the SWE-bench agent work). https://www.anthropic.com/engineering/building-effective-agents Verified 2026-11-12.
- **[Anthropic-Skills]** Anthropic, The Complete Guide to Building Skills for Claude (PDF): skill structure, the three loading levels, descriptions, testing, troubleshooting. https://resources.anthropic.com/hubfs/The-Complete-Guide-to-Building-Skill-for-Claude.pdf Verified 2026-11-28.
- **[Anthropic-SkillCreator]** Anthropic, the skill-creator skill (Anthropic's skills plugin): explain why instead of all-caps MUSTs, descriptions generous against undertriggering, test prompts and a run with the skill off. Read 2026-11-28 from the skill as installed in Claude Code.
- **[Anthropic-SkillAuthoring]** Anthropic, Skill authoring best practices: description and body checklists, reference files, evals. https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices Verified 2026-11-28.
- **[AgentSkills-Spec]** Agent Skills specification: the skill folder, name and description limits, the three levels. https://agentskills.io/specification Verified 2026-11-28.
- **[Google-Review]** Google, Engineering Practices, What to look for in a code review: design, functionality, complexity ("can't be understood quickly"), tests, naming, comments that say why. https://google.github.io/eng-practices/review/reviewer/looking-for.html Verified 2026-11-28.
- **[Ousterhout]** John Ousterhout, A Philosophy of Software Design, 2nd edition, 2021: deep modules, information hiding. Book; not re-checked online.
- **[AGENTS-md]** AGENTS.md, the shared instruction file format for coding agents. https://agents.md Verified 2026-11-28 from a summary of the page.
- **[Anthropic-MultiAgent]** Anthropic, How we built our multi-agent research system: what a subagent's brief must carry. https://www.anthropic.com/engineering/multi-agent-research-system Verified 2026-11-28 from a summary of the page, not its full text.
- **[Claude-Subagents]** Anthropic, Claude Code docs, Subagents: a subagent file's fields, its description as the reason to delegate, its body as the system prompt. A reference page, not a guide. https://code.claude.com/docs/en/sub-agents Verified 2026-11-28, except the page's last part.
- **[Claude-Memory]** Anthropic, Claude Code docs, Memory: instruction files and rule files, when each loads, path-scoped rules, size targets. A reference page, not a guide. https://code.claude.com/docs/en/memory Verified 2026-11-28.
- **[Claude-BestPractices]** Anthropic, Best practices for Claude Code: what belongs in an instruction file, and what must be enforced outside it. https://code.claude.com/docs/en/best-practices Verified 2026-11-28.
- **[Anthropic-Context]** Anthropic, Effective context engineering for AI agents: a small always-loaded context, the rest just in time. https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents Verified 2026-11-28 from a summary of the page, not its full text.
- **[OpenAI-GPT5]** OpenAI, GPT-5 prompting guide. https://cookbook.openai.com/examples/gpt-5/gpt-5_prompting_guide Verified 2026-11-12.
