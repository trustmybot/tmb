// Small excerpts of each source's page, as the parsers see them; no network.
export const ANTHROPIC_PRICING = `# Pricing

## Model pricing

| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Claude Opus 5.6 | $4 / MTok | $5 / MTok | $8 / MTok | $0.20 / MTok<sup>2</sup> | $20 / MTok |
| Claude Opus 4.5 | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok |
| Claude Opus 4 ([retired, except on Claude Models on Google Cloud (Google managed)](https://x.test/deprecations)) | $15 / MTok | $18.75 / MTok | $30 / MTok | $1.50 / MTok | $75 / MTok |
| Claude Haiku 5.5 (for prompts up to 100,000 tokens) | $0.10 / MTok | $0.125 / MTok | $0.20 / MTok | $0.01 / MTok | $0.50 / MTok |
| Claude Haiku 5.5 (for prompts over 100,000 tokens) | $0.50 / MTok | $0.625 / MTok | $1 / MTok | $0.05 / MTok | $2.50 / MTok |
| Claude Mythos 5.2 ([limited availability](https://x.test/access)) | $8 / MTok | $10 / MTok | $16 / MTok | $0.20 / MTok<sup>1</sup> | $40 / MTok |

## Cloud platform pricing

| Concept | Details |
| ----- | ----- |
| Billing unit | CCU |

### Data residency pricing

For Claude 4.6 and later models, specifying US-only inference through the \`inference_geo\` parameter incurs a 1.1x multiplier on all token pricing categories. Global routing uses standard pricing.

### Fast mode pricing

| Model | Input | Output |
| ----- | ----- | ----- |
| Claude Opus 5.6 | $8 USD / MTok | $40 USD / MTok |

### Batch processing

| Model | Batch input | Batch output |
| :---- | :---- | :---- |
| Claude Opus 5.6 | $2 / MTok | $10 / MTok |
| Claude Opus 4.5 | $2.50 / MTok | $12.50 / MTok |
| Claude Opus 4 ([retired](https://x.test/d)) | $7.50 / MTok | $37.50 / MTok |
| Claude Haiku 5.5 (for prompts up to 100,000 tokens) | $0.05 / MTok | $0.25 / MTok |
| Claude Haiku 5.5 (for prompts over 100,000 tokens) | $0.25 / MTok | $1.25 / MTok |
| Claude Mythos 5.2 | $4 / MTok | $20 / MTok |
`;

export const ANTHROPIC_DEPRECATIONS = `# Model deprecations

## Model status

| API model name | Current state | Deprecated | Tentative retirement date |
| :---- | :---- | :---- | :---- |
| claude-mythos-5-2 | Active | N/A | Not sooner than November 9, 2027 |
| claude-opus-5-6 | Active | N/A | Not sooner than December 21, 2027 |
| claude-opus-4-5-20251101 | Deprecated | November 23, 2026 | January 22, 2027 |
| claude-opus-4-20250514 | Retired | April 14, 2026 | June 15, 2026 |
| claude-haiku-5-5 | Active | N/A | Not sooner than October 7, 2027 |
`;

/** Rows of the copy archived on 2026-11-21, whose fast mode table gives two models in one row. */
export const ANTHROPIC_PRICING_NOVEMBER = `## Model pricing

| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Claude Opus 5 | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok |
| Claude Opus 4.8 | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok |

### Data residency pricing

For Claude 4.6 and later models, specifying US-only inference through the \`inference_geo\` parameter incurs a 1.1x multiplier on all token pricing categories, including input tokens, output tokens, cache writes, and cache reads.

### Fast mode pricing

| Model | Input | Output |
| ----- | ----- | ----- |
| Claude Opus 5 / Claude Opus 4.8 | $10 USD / MTok | $50 USD / MTok |

### Batch processing

| Model | Batch input | Batch output |
| :---- | :---- | :---- |
| Claude Opus 5 | $2.50 / MTok | $12.50 / MTok |
| Claude Opus 4.8 | $2.50 / MTok | $12.50 / MTok |
`;

export const ANTHROPIC_DEPRECATIONS_NOVEMBER = `## Model status

| API model name | Current state | Deprecated | Tentative retirement date |
| :---- | :---- | :---- | :---- |
| claude-opus-5 | Active | N/A | Not sooner than July 24, 2027 |
| claude-opus-4-8 | Active | N/A | Not sooner than May 28, 2027 |
`;

const htmlCell = (text: string, caption = ""): string => `<td class="docs-nowrap"><div>${text.replace(" / MTok", "<!-- --> <small>/ MTok</small>")}${caption && `<small data-caption="">${caption}</small>`}</div></td>`;
const htmlName = (name: string, description: string, rows = 1): string =>
  `<td rowSpan="${rows}" data-featured=""><div><a class="cds-text-link" href="/docs/en/models/overview">${name}</a>${description && `<span class="text-caption">${description}</span>`}</div></td>`;

/** The first table of the HTML page archived on 2026-12-21 at 20:39, cut down to four models and the attributes that matter. */
export const ANTHROPIC_PRICING_HTML = `<!DOCTYPE html><html><body><h2>Model pricing</h2><table class="docs-table"><colgroup></colgroup><thead><tr><th scope="colgroup">Model</th><th scope="colgroup" colSpan="2">Base tokens</th><th scope="colgroup" colSpan="3">Prompt caching</th></tr><tr><th scope="col">Name</th><th scope="col">Input</th><th scope="col">Output</th><th scope="col"><button type="button">5m writes</button></th><th scope="col"><button type="button">1h writes</button></th><th scope="col"><button type="button">Hits and refreshes</button></th></tr></thead><tbody><tr>${[
  htmlName("Claude Opus 5.6", "For long-running agentic coding and knowledge work"),
  ...["$4 / MTok", "$20 / MTok", "$5 / MTok", "$8 / MTok", "<button type=\"button\">$0.20</button> / MTok"].map((c) => htmlCell(c)),
].join("")}</tr><tr>${[
  htmlName("Claude Haiku 5.5", "For high-volume, latency-sensitive tasks", 2),
  htmlCell("$0.10 / MTok", "for prompts up to 100,000 tokens"),
  ...["$0.50 / MTok", "$0.125 / MTok", "$0.20 / MTok", "$0.01 / MTok"].map((c) => htmlCell(c)),
].join("")}</tr><tr>${[
  htmlCell("$0.50 / MTok", "for prompts over 100,000 tokens"),
  ...["$2.50 / MTok", "$0.625 / MTok", "$1 / MTok", "$0.05 / MTok"].map((c) => htmlCell(c)),
].join("")}</tr></tbody><tbody><tr><th scope="rowgroup" colSpan="6"><button type="button">Additional models</button></th></tr><tr>${[
  htmlName("Claude Opus 4.5", ""),
  ...["$5 / MTok", "$25 / MTok", "$6.25 / MTok", "$10 / MTok", "$0.50 / MTok"].map((c) => htmlCell(c)),
].join("")}</tr></tbody></table><table><tr><td>Claude Opus 5.6</td><td>$99 / MTok</td></tr></table></body></html>`;

/** Two sections of the copy archived on 2026-10-04, whose tables are pipe tables under "### <tier>" headings. */
export const GOOGLE_PRICING_OCTOBER = `## Gemini 3.8 Flash

*[\`gemini-3.8-flash\`](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash)*


[Try it in Google AI Studio](https://aistudio.google.com/prompts/new_chat?model=gemini-3.8-flash)

### Standard

|   | Free Tier | Paid Tier, per 1M tokens in USD |
|---|---|---|
| Input price | Free of charge | $0.75 through December 31, 2026. $1.50 starting January 1, 2027. |
| Output price (including thinking tokens) | Free of charge | $3.75 through December 31, 2026. $7.50 starting January 1, 2027. |
| Context caching price | Free of charge | $0.075 through December 31, 2026. $0.15 starting January 1, 2027. $0.50 / 1,000,000 tokens per hour (storage price) through December 31, 2026. $1.00 / 1,000,000 tokens per hour (storage price) starting January 1, 2027. |
| Grounding with Google Search^\\*^ | Not available | 5,000 free search requests per month (shared across all Gemini 3.x models), then $14 per 1,000 requests. |

### Batch

|   | Free Tier | Paid Tier, per 1M tokens in USD |
|---|---|---|
| Input price | Not available | $0.375 through December 31, 2026. $0.75 starting January 1, 2027. |
| Output price (including thinking tokens) | Not available | $1.875 through December 31, 2026. $3.75 starting January 1, 2027. |

## Veo 3.1

*[\`veo-3.1-generate-preview\`](https://ai.google.dev/gemini-api/docs/models/veo)*

|   | Free Tier | Paid Tier, per second in USD |
|---|---|---|
| Input price | Not available | $0.40 |
`;

/** One table as the page's template writes it, in the tab of its tier. */
export function googleTemplateTab(tier: string, rows: [string, string][], header = "Paid Tier, per 1M tokens in USD"): string {
  const lines = [["Feature", "Free Tier", header], ...rows.map(([label, paid]) => [label, "Not available", paid])];
  const table = lines.map((cells) => cells.map((c) => `  * ${c}`).join("\n")).join("\n\n  ---\n\n");
  return `  {% tab title="${tier}" %}\n  {% table %}\n${table}\n  {% /table %}\n\n  {% /tab %}`;
}

/** Excerpts in the form of the copies archived from 2026-10-27 on: the page's own template. */
export const GOOGLE_PRICING_TEMPLATE = `# Gemini Developer API pricing

## Gemini 4 Argon  {% id="gemini-4-argon" %}

{% two-column-layout %}
  {% left-column class="center-vertically" %}
  *[\`gemini-4-argon\`](/docs/models/gemini-4-argon)*

  {% /left-column %}

  {% right-column class="center-vertically right-align" %}
  {% button href="https://aistudio.google.com/prompts/new_chat?model=gemini-4-argon" variant="ais" %}
  Try it in Google AI Studio

  {% /button %}

  {% /right-column %}

{% /two-column-layout %}

{% hr /%}

{% tabs %}
${googleTemplateTab("Standard", [
  ["Input price", "$2.00 through November 30, 2026.   \n  $4.00 starting December 1, 2026."],
  ["Output price (including thinking tokens)", "$10.00 through November 30, 2026.   \n  $20.00 starting December 1, 2026."],
  ["Grounding with Google Search{% sup %}*{% /sup %}", "5,000 free search requests per month,\n  then $14 per 1,000 requests."],
])}

${googleTemplateTab("Batch", [["Input price", "*Same as Standard*   \n  $1.00"], ["Output price", "$5.00"]])}

{% /tabs %}

## Gemini 3.1 Pro Preview  {% id="gemini-3.1-pro-preview" %}

{% two-column-layout %}
  {% left-column class="center-vertically" %}
  *[\`gemini-3.1-pro-preview\`](/docs/models/gemini-3.1-pro-preview) and
    [\`gemini-3.1-pro-preview-customtools\`](/docs/models/gemini-3.1-pro-preview#customtools)*{% sup %}1{% /sup %}

  {% /left-column %}

{% /two-column-layout %}

{% tabs %}
${googleTemplateTab("Priority", [
  ["Input price{% sup %}1{% /sup %}", "$2.00, prompts <= 200k tokens    \n  $4.00, prompts > 200k tokens"],
  ["Output price", "$12.00, prompts <= 200k tokens    \n  $18.00, prompts > 200k"],
], "Paid Tier, per 1M tokens in USD{% sup %}*{% /sup %}")}

{% /tabs %}

## Gemini 3.5 Live  {% id="gemini-3.5-live" %}

*[\`gemini-3.5-live\`](/docs/models/gemini-3.5-live)*

{% table %}
  * Feature
  * Free Tier
  * Paid Tier, per 1M tokens in USD

  ---

  * Input price
  * Not available
  * $3.00{% sup %}1{% /sup %}

  ---

  * Output price
  * Not available
  * $12.00 or $0.002/min{% sup %}*{% /sup %} (text)
{% /table %}

## Pricing for tools  {% id="pricing-for-tools" %}

{% table %}
  * Tool
  * Free Tier
  * Paid Tier, per request in USD

  ---

  * Input price
  * Not available
  * $0.014
{% /table %}
`;

export const OPENAI_PRICING = `# Pricing

Flagship models

For models and service tiers with **Long** rates, use **Short** for requests with up to 272,000 input tokens, including cached input. Above 272,000 input tokens, Long rates apply.

Standard

### Standard pricing data

| Model | Short context input | Short context output | Short context cached input | Short context 30m write | Short context 12h write | Long context input | Long context output | Long context cached input | Long context 30m write | Long context 12h write |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gpt-6.2-sol | $2.00 | $10.00 | $0.10 | $2.50 | $5.00 | $4.00 | $15.00 | $0.20 | $5.00 | $10.00 |
| gpt-5.5 (<272K context length) | $5.00 | $30.00 | $0.50 | - | - | $10.00 | $45.00 | $1.00 | - | - |
| gpt-5.5-pro (<272K context length) | $30.00 | $180.00 | - | - | - | - | - | - | - | - |

| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-4.1 | $2.00 | $8.00 | $0.50 |
| gpt-5.2-pro | $21.00 | $168.00 | - |

Fast

### Fast pricing data

| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-4.1 | $3.50 | $14.00 | $0.875 |

Ultrafast

| Model | Short context input | Short context output | Short context cached input | Short context 30m write | Short context 12h write | Long context input | Long context output | Long context cached input | Long context 30m write | Long context 12h write |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gpt-6.2-sol | $6.00 | $30.00 | $0.30 | $7.50 | $15.00 | $12.00 | $45.00 | $0.60 | $15.00 | $30.00 |

Batch

#### Batch

| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-4.1 | $1.00 | $4.00 | - |

#### Flex

| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-5.4-mini | $0.375 | $2.25 | $0.0375 |

Multimodal models

Standard

| Model | Modality | Input | Output | Cached input |
| --- | --- | --- | --- | --- |
| gpt-image-2 | Image | $8.00 | $30.00 | $2.00 |

Specialized models

Standard

| Category | Model | Input | Output | Cached input | 30m write | 12h write |
| --- | --- | --- | --- | --- | --- | --- |
| Cyber — Trusted Access: [Daybreak](https://openai.com/daybreak/) | gpt-6.2-cyber (short context) | $40.00 | $200.00 | $2.00 | $50.00 | $100.00 |
| Cyber — Trusted Access: [Daybreak](https://openai.com/daybreak/) | gpt-6.2-cyber (long context) | $80.00 | $300.00 | $4.00 | $100.00 | $200.00 |
| Cyber — Trusted Access: [Daybreak](https://openai.com/daybreak/) | gpt-5.6-cyber (long context) | - | - | - | - | - |
| Codex | gpt-5.3-codex | $1.75 | $14.00 | $0.175 | - | - |
| Embedding | text-embedding-3-small | $0.02 | - | - | - | - |
| Moderation | omni-moderation-latest | Free | - | - | - | - |

Fast

| Category | Model | Input | Output | Cached input |
| --- | --- | --- | --- | --- |
| Codex | gpt-5.3-codex | $3.50 | $28.00 | $0.35 |

Tools

| Tool | Details | Pricing |
| --- | --- | --- |
| Web search | Web search | $10.00 / 1k calls |
`;

const cell = (text: string, tag = "td"): string => `<${tag}>\n\n${text}\n\n</${tag}>`;
export function googleTable(rows: [string, string][], header = "Paid Tier, per 1M tokens in USD"): string {
  const head = ["Feature", "Free Tier", header].map((h) => cell(h, "th")).join("\n");
  const body = rows.map(([label, paid]) => `<tr>\n${cell(label)}\n${cell("Not available")}\n${cell(paid)}\n</tr>`).join("\n");
  return `<table>\n<thead>\n<tr>\n${head}\n</tr>\n</thead>\n<tbody>\n${body}\n</tbody>\n</table>`;
}

export const GOOGLE_PRICING = `# Gemini Developer API pricing

> **Warning:**
> 
> Starting January 12, 2027, cache writes on all Gemini 4 models cost 1.25x your service tier's base input rate. In exchange, caching is more predictable.

## Gemini Carbon {#gemini-4-carbon}

*[\`gemini-4-carbon\`](/docs/models/gemini-4-carbon)*

Standard

${googleTable([
  ["Input price", "$4.00"],
  ["Output price (including thinking tokens)", "$20.00"],
  ["Context caching price", "$0.20   \nImplicit caching only (explicit caching is not supported)."],
  ["Grounding with Google Search*", "5,000 free search requests per month, then $14 per 1,000 requests"],
])}

Batch

${googleTable([
  ["Input price", "*Same as Standard*   \n$2.00"],
  ["Output price (including thinking tokens)", "$10.00"],
  ["Context caching price", "$0.10"],
])}

## Gemini 3.8 Flash {#gemini-3.8-flash}

*[\`gemini-3.8-flash\`](/docs/models/gemini-3.8-flash),
[\`gemini-3.8-flash-preview\`](/docs/models/gemini-3.8-flash-preview)*

${googleTable([
  ["Input price (text, image, video)", "$0.75 through December 31, 2026.   \n$1.50 starting January 1, 2027."],
  ["Output price (including thinking tokens)", "$3.75 through December 31, 2026.   \n$7.50 starting January 1, 2027."],
  ["Context caching price", "$0.075 through December 31, 2026.   \n$0.15 starting January 1, 2027.   \n$0.50 / 1,000,000 tokens per hour (storage price) through December 31, 2026.   \n$1.00 / 1,000,000 tokens per hour (storage price) starting January 1, 2027."],
])}

## Gemini 3.1 Pro Preview {#gemini-3.1-pro-preview}

*[\`gemini-3.1-pro-preview\`](/docs/models/gemini-3.1-pro-preview)*

${googleTable([
  ["Input price", "$2.00, prompts <= 200k tokens   \n$4.00, prompts > 200k tokens"],
  ["Output price (including thinking tokens)", "$12.00, prompts <= 200k tokens   \n$18.00, prompts > 200k tokens"],
])}

Flex

${googleTable([
  ["Input price", "$1.00, prompts <= 200k tokens   \n$2.00, prompts > 200k tokens"],
  ["Output price (including thinking tokens)", "$6.00, prompts <= 200k tokens   \n$9.00, prompts > 200k tokens"],
])}

## Gemini 3.5 Flash Live {#gemini-3.5-live}

*[\`gemini-3.5-live\`](/docs/models/gemini-3.5-live)*

${googleTable([
  ["Input price", "$0.50 (text) $3.00 or $0.005/min (audio)"],
  ["Output price", "$2.00 (text) $12.00 (audio)"],
])}

## Gemini 3.5 Transcribe {#gemini-3.5-transcribe}

*[\`gemini-3.5-transcribe\`](/docs/models/gemini-3.5-transcribe)*

${googleTable([
  ["Input price", "$1.00 or $0.006/min (audio)"],
  ["Output price", "$2.50 (text)"],
])}

## Pricing for tools {#pricing-for-tools}

${googleTable([["Search", "$14 / 1,000 requests"]], "Paid Tier, per request in USD")}
`;

export function openRouterModels(models: Record<string, unknown>[]): string {
  const filler = Array.from({ length: 100 }, (_, i) => ({ id: `filler/m${i}`, pricing: { prompt: "0.000001", completion: "0.000002" } }));
  return JSON.stringify({ data: [...models, ...filler] });
}

export const OPENROUTER_MODELS = openRouterModels([
  { id: "openai/gpt-6.3-astra", pricing: { prompt: "0.000008", completion: "0.00004", input_cache_read: "0.0000004", input_cache_write: "0.00001", overrides: [{ min_prompt_tokens: 272000, prompt: "0.000016", completion: "0.00006" }] } },
  { id: "anthropic/claude-opus-5", pricing: { prompt: "0.000005", completion: "0.000025", input_cache_write: "0.00000625", input_cache_write_1h: "0.00001" } },
  { id: "google/gemini-helium:batch", pricing: { prompt: "0.00000075", completion: "0.00000375", web_search: "0.014" } },
  { id: "openrouter/auto", pricing: { prompt: "-1", completion: "-1" } },
  { id: "vendor/timed", pricing: { prompt: "0.000001", completion: "0.000002", overrides: [{ utc_start: "08:00", prompt: "0.000002" }] } },
]);

export const ECB_FEED = (date: string, usd = "1.0500", jpy = "160.50"): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01"><Cube><Cube time='${date}'><Cube currency='USD' rate='${usd}'/><Cube currency='JPY' rate='${jpy}'/><Cube currency='GBP' rate='0.8400'/></Cube></Cube></gesmes:Envelope>`;

export const DEEPSEEK_PRICING = `# Models & Pricing

## Model Details

| MODEL | MODEL | MODEL | deepseek-flash(1) | deepseek-v4-pro |
| --- | --- | --- | --- | --- |
| BASE URL (OpenAI Format) | BASE URL (OpenAI Format) | BASE URL (OpenAI Format) | <https://api.deepseek.com> | <https://api.deepseek.com> |
| MODEL VERSION | MODEL VERSION | MODEL VERSION | DeepSeek-V4.1-Flash-1214 | DeepSeek-V4-Pro-0813 |
| FEATURES | [Vision](https://x.test/vision.md) | [Vision](https://x.test/vision.md) | ✓ | Not supported |
| PRICING(2) | 1M INPUT TOKENS / (CACHE HIT) | OFF-PEAK | $0.003 | $0.022 |
| PRICING(2) | 1M INPUT TOKENS / (CACHE HIT) | PEAK | $0.006 | $0.044 |
| PRICING(2) | 1M INPUT TOKENS / (CACHE MISS) | OFF-PEAK | $0.15 | $0.66 |
| PRICING(2) | 1M INPUT TOKENS / (CACHE MISS) | PEAK | $0.3 | $1.32 |
| PRICING(2) | 1M OUTPUT TOKENS | OFF-PEAK | $0.6 | $1.98 |
| PRICING(2) | 1M OUTPUT TOKENS | PEAK | $1.2 | $3.96 |
| Concurrency Limit(3) | Concurrency Limit(3) | Concurrency Limit(3) | 2500 | 500 |

(1) Use \`deepseek-flash\` as the model name. The legacy names \`deepseek-v4-flash\` and \`deepseek-v4-flash-vision-exp\` are still accepted, but the corresponding models have been retired, their requests are served by the DeepSeek-V4.1-Flash-1214 model and billed at the Flash price.

## Search & Fetch API Pricing

| Item | Unit | Price |
| --- | --- | --- |
| Fetch API | Per 1,000 successful requests | $0.75 |
`;

export const XAI_PRICING = `# Pricing

### Text API Pricing

| Model | Context | Input / 1M tokens | Cached input / 1M tokens | Output / 1M tokens |
| --- | --- | --- | --- | --- |
| grok-4.7 (< 200k prompt tokens) | 500k | $2.00 | $0.50 | $6.00 |
| grok-4.7 (≥ 200k prompt tokens) | 500k | $4.00 | $1.00 | $12.00 |
| grok-4.20-0309-reasoning (< 200k prompt tokens) | 1M | $1.25 | $0.20 | $2.50 |
| grok-4.20-0309-reasoning (≥ 200k prompt tokens) | 1M | $2.50 | $0.40 | $5.00 |

### Image & Video Pricing

| Model | Cost |
| --- | --- |
| grok-imagine-image | $0.02 / image |

## Batch API pricing

| | Real-time API | Batch API |
|---|---|---|
| Token pricing | Standard rates | Discounted rates (varies by model) |

The batch discount applies to all token types — input tokens, output tokens, cached tokens, and reasoning tokens. Batch discounts by model:

**20% off standard rates**

- grok-4.7
- grok-4.6

Models not listed above have no batch discount.

## Priority processing pricing

[Priority Processing](/developers/priority) gives text requests higher scheduling priority for lower latency. Priority requests are billed at a **2x** premium over standard rates.

| | Standard | Priority |
|---|---|---|
| Token pricing | Standard rates | **2x** standard rates |

The 2x multiplier applies to all token types — input, output, cached, and reasoning. [Prompt caching](/developers/caching) discounts are applied before the multiplier.

## US regional endpoint pricing

| | Global endpoint | US regional endpoint |
|---|---|---|
| Token pricing | Standard rates | **1.1x** standard rates |
| Models | All models available to your team | Currently \`grok-4.7\` and \`grok-4.6\` only |

The 1.1x multiplier applies to input, output, and cached input tokens, including long-context rates.
`;

/** The page's HTML: a table with a row per model, and a discount's models as links side by side. */
export const XAI_PRICING_HTML = `<!DOCTYPE html><html><body><h3>Text API</h3><span>Prices per 1M tokens</span><table><thead><tr><th rowSpan="2">Model</th><th rowSpan="2">Context</th><th colSpan="3">Short context</th><th colSpan="3">Long context</th></tr><tr><th>Input</th><th>Cached</th><th>Output</th><th>Input</th><th>Cached</th><th>Output</th></tr></thead><tbody><tr><td><a href="/m">grok-4.7</a><div>Long context ≥ <!-- -->200k<!-- --> tokens</div></td><td>500k</td><td><span>$2.00</span></td><td>$0.50</td><td>$6.00</td><td>$4.00</td><td>$1.00</td><td>$12.00</td></tr></tbody></table>
<h2 id="batch"><a href="#batch">Batch API Pricing</a></h2><p>The batch discount applies to all token types — input tokens, output tokens, cached tokens, and reasoning tokens. Batch discounts by model:</p><table><thead><tr><th>Model</th><th>Batch discount</th></tr></thead><tbody><tr><td><div><a href="/m">grok-4.7</a><a href="/m">grok-4.6</a></div></td><td>20<!-- -->%</td></tr></tbody></table></body></html>`;

/** The page's HTML as it was until July 2026, with the prices of each place that serves a model in its data. */
export const XAI_PRICING_DATA = `<!DOCTYPE html><html><body><h3>Chat API</h3><script>self.__next_f.push([1,"[${["us-east-1", "eu-west-1"]
  .map((cluster) => `{\\"$typeName\\":\\"auth_mgmt.LanguageModel\\",\\"name\\":\\"grok-4.20-0309-reasoning\\",\\"promptTextTokenPrice\\":\\"$n12500\\",\\"promptTextTokenPriceLongContext\\":\\"$n25000\\",\\"cachedPromptTokenPrice\\":\\"$n2000\\",\\"cachedPromptTokenPriceLongContext\\":\\"$n4000\\",\\"completionTextTokenPrice\\":\\"$n25000\\",\\"completionTokenPriceLongContext\\":\\"$n50000\\",\\"cluster\\":\\"${cluster}\\",\\"longContextThreshold\\":\\"$n200000\\"}`)
  .join(",")}]"])</script></body></html>`;

export const ZAI_PRICING = `# Pricing

## Models

### Latest Models

| Model | Input | Cached Input | Cached Input Storage | Output |
| :- | :- | :- | :- | :- |
| GLM-5.4 | \\$1.4 | \\$0.26 | Limited-time Free | \\$4.4 |

### Text Models

| Model | Input | Cached Input | Cached Input Storage | Output |
| :- | :- | :- | :- | :- |
| GLM-5.3-FlashX-Legal | \\$0.37 | \\$0.075 | Limited-time Free | \\$1.25 |

### Built-in Tools

| Tool | Cost |
| :- | :- |
| Web Search | \\$0.01 / use |

> [accordion] Other Pricing
>
> ### Text Models
>
> | Model | Input | Cached Input | Cached Input Storage | Output |
> | :- | :- | :- | :- | :- |
> | GLM-4-32B-0414-128K | \\$0.1 | - | - | \\$0.1 |
> | GLM-4.7-Flash | Free | Free | Free | Free |
>
> ### Vision Models
>
> | Model | Input | Cached Input | Cached Input Storage | Output |
> | :- | :- | :- | :- | :- |
> | GLM-4.6V | \\$0.3 | \\$0.05 | Limited-time Free | \\$0.9 |
> | GLM-OCR | \\$0.03 | \\\\ | \\\\ | \\$0.03 |
>
> ### Audio Models
>
> | Model | Price |
> | :- | :- |
> | GLM-ASR-2512 | \\$0.03 / MTok |
`;

/** The API reference with these ids as the values of a request's model. */
export const zaiReference = (...ids: string[]): string => `            examples:
              Basic Example:
                value:
                  model: glm-0
      properties:
        model:
          type: string
          description: >-
            The model code to be called. GLM-5.4 is the latest.
          default: glm-5.4
          enum:
${ids.map((id) => `            - ${id}\n`).join("")}        messages:
          type: array
          items:
            properties:
              role:
                enum:
                  - user
`;
export const ZAI_REFERENCE = zaiReference("glm-5.4", "glm-5.3-flashx-legal");
/** The API reference's page on layout parsing. */
export const ZAI_LAYOUT_REFERENCE = zaiReference("glm-ocr");

export const MINIMAX_PRICING = `# Pricing Overview

## LLM

### Official Models

| **Model** | **Input** \\$ / M tokens | **Output** \\$ / M tokens | **Prompt caching Read** \\$ / M tokens |
| :- | :-: | :-: | :-: |
| **MiniMax-M4** | \\$0.80 | \\$3.10 | \\$0.05 |
| **MiniMax-M4** US Hosting (by partners) | \\$1.20 | \\$4.65 | \\$0.075 |

### Third-Party Models

| **Model** | **Input** \\$ / M tokens | **Output** \\$ / M tokens | **Prompt caching Read** \\$ / M tokens |
| :- | :-: | :-: | :-: |
| **DeepSeek-Flash** (Peak) | \\$0.30 | \\$1.20 | \\$0.006 |

> [accordion] Legacy Models
>
> > [tab] Standard
> >
> > | **Model** | **Input** \\$ / M tokens | **Output** \\$ / M tokens | **Prompt caching Read** \\$ / M tokens |
> > | :- | :-: | :-: | :-: |
> > | **MiniMax-M3** ≤ 512k input tokens Permanent 50% off | ~~\\$0.60~~ \\$0.30 | ~~\\$2.40~~ \\$1.20 | ~~\\$0.12~~ \\$0.06 |
> > | **MiniMax-M3** > 512k input tokens\\* Permanent 50% off | ~~\\$1.20~~ \\$0.60 | ~~\\$4.80~~ \\$2.40 | ~~\\$0.24~~ \\$0.12 |
>
> > [tab] Priority\\*
> >
> > | **Model** | **Input** \\$ / M tokens | **Output** \\$ / M tokens | **Prompt caching Read** \\$ / M tokens |
> > | :- | :-: | :-: | :-: |
> > | **MiniMax-M3** ≤ 512k input tokens Permanent 50% off | ~~\\$0.90~~ \\$0.45 | ~~\\$3.60~~ \\$1.80 | ~~\\$0.18~~ \\$0.09 |

## Video

| **Model / API** | **Input Price** per M tokens | **Output Price** per M tokens |
| :- | -: | -: |
| MiniMax-H3-Context-IR | \\$0.90 | \\$3.60 |
`;

export const FIREWORKS_PRICING = `# Serverless pricing

## Text and vision models

In each **Standard**, **Priority**, or **Spot** cell, prices are **input / cached input / output** (USD per 1M tokens), in that order.

| Model | Standard | Priority | Spot |
| - | - | - | - |
| [Kimi K3](https://app.fireworks.ai/models/fireworks/kimi-k3) | \\$3.00 / \\$0.30 / \\$15.00 | \\$3.75 / \\$0.375 / \\$18.75 | \\$1.50 / \\$0.15 / \\$7.50 |
| [Kimi K3 Fast](https://app.fireworks.ai/models/fireworks/kimi-k3) | \\$4.50 / \\$0.45 / \\$22.50 | — | — |
| [Kimi K3 (US)](https://app.fireworks.ai/models/fireworks/kimi-k3) | \\$4.50 / \\$0.45 / \\$22.50 | \\$5.625 / \\$0.5625 / \\$28.125 | \\$2.25 / \\$0.225 / \\$11.25 |
| [GLM 5.3 Flash](https://app.fireworks.ai/models/fireworks/glm-5p3-flash) | \\$0.15 / \\$0.03 / \\$0.50 | \\$0.1875 / \\$0.0375 / \\$0.625 | \\$0.075 / \\$0.015 / \\$0.25 |
| [GLM 5.3 Flash Flex](https://app.fireworks.ai/models/fireworks/glm-5p3-flash) | \\$0.075 / \\$0.015 / \\$0.25 | — | \\$0.0375 / \\$0.0075 / \\$0.125 |
| [GLM 5.3 Flash Ultra-fast (Preview)](https://app.fireworks.ai/models/fireworks/glm-5p3-flash) | \\$0.375 / \\$0.075 / \\$1.25 | — | — |
| [DeepSeek V4.1 Flash 1214 Ultra-fast (Preview)](https://app.fireworks.ai/models/fireworks/deepseek-v4p1-flash-1214) | \\$0.375 / \\$0.0075 / \\$1.50 | — | — |

## Decision models

| Model | Standard | Priority |
| - | - | - |
| [Rune 26B-A4B](https://app.fireworks.ai/models/fireworks/rune) | \\$0.042 / \\$0.0084 / \\$0.00 | — |
`;

/** How the page words the order of the prices for a table without a Spot column. Today it stands above its table of LoRA adapters. */
export const FIREWORKS_ORDER_TWO_TIERS = "In each **Standard** or **Priority** cell, prices are **input / cached input / output** (USD per 1M tokens), in that order.";

/** As archived on 2026-08-19, without the text above the table: no Spot column, US without parentheses, and another US price. */
export const FIREWORKS_PRICING_AUGUST = `# Serverless pricing

## Text and vision models

| Model                                                             | Standard                  | Priority                      |
| ----------------------------------------------------------------- | ------------------------- | ----------------------------- |
| [Kimi K3](https://app.fireworks.ai/models/fireworks/kimi-k3)      | \\$3.00 / \\$0.30 / \\$15.00 | \\$3.75 / \\$0.375 / \\$18.75    |
| [Kimi K3 Fast](https://app.fireworks.ai/models/fireworks/kimi-k3) | \\$4.50 / \\$0.45 / \\$22.50 | —                             |
| [Kimi K3 US](https://app.fireworks.ai/models/fireworks/kimi-k3)   | \\$3.30 / \\$0.33 / \\$16.50 | \\$4.125 / \\$0.4125 / \\$20.625 |
`;

export const FIREWORKS_MODES = `# Serverless modes

| Model | \`model\` ID |
| - | - |
| Kimi K3 Fast | \`accounts/fireworks/routers/kimi-k3-fast\` |
| GLM 5.3 Flash (Preview) | \`accounts/fireworks/routers/glm-5p3-flash-ultrafast\` |
| GLM 5.3 Flash Flex | \`accounts/fireworks/routers/glm-5p3-flash-flex\` |
`;

export const FIREWORKS_US = `# US-only Serverless

| Model | \`model\` ID |
| - | - |
| Kimi K3 | \`accounts/fireworks/routers/kimi-k3-us\` |
`;

export const FIREWORKS_SPOT = `# Spot Serverless

| Model | Model ID (with \`service_tier: "spot"\`) | Spot model ID |
| - | - | - |
| GLM 5.3 Flash | \`accounts/fireworks/models/glm-5p3-flash\` | \`accounts/fireworks/models/glm-5p3-flash-spot\` |
| Kimi K3 | \`accounts/fireworks/models/kimi-k3\` | \`accounts/fireworks/routers/kimi-k3-spot\` |

| Model | Spot model ID |
| - | - |
| Kimi K3 | \`accounts/fireworks/routers/kimi-k3-us-spot\` |
| GLM 5.3 Flash Flex | \`accounts/fireworks/routers/glm-5p3-flash-flex-spot\` |
`;

export const TOGETHER_MODELS = `# Available models

## Chat models

| Organization | Model name | API model string | Context length | Input pricing (per 1M tokens) | Cached input pricing (per 1M tokens) | Output pricing (per 1M tokens) | Quantization | Function calling | Structured outputs |
| :- | :- | :- | :- | :- | :- | :- | :- | :- | :- |
| DeepSeek | DeepSeek V4.1 Flash 1017 | deepseek-ai/DeepSeek-V4.1-Flash-1017 | 1000000 | \\$0.30 | \\$0.006 | \\$1.20 | FP8 | Yes | Yes |
| DeepSeek | DeepSeek V4.1 Flash 1017 Fast | deepseek-ai/DeepSeek-V4.1-Flash-1017-fast | 1000000 | \\$0.60 | \\$0.012 | \\$2.40 | FP8 | Yes | Yes |
| Prism ML | Ternary Bonsai 27B | Prism-ML/Ternary-Bonsai-27B | 262144 | Free | - | Free | - | Yes | Yes |
| Qwen | Qwen3.5 9B | Qwen/Qwen3.5-9B | 262144 | \\$0.17 | - | \\$0.25 | FP8 | Yes | Yes |

## US-only inference

| Model | Input | Cached input | Output |
| :- | -: | -: | -: |
| DeepSeek V4.1 Flash 1017 (US-only) | \\$0.375 | \\$0.0075 | \\$1.50 |

## Vision models

| Organization | Model name | API model string | Context length | Input pricing (per 1M tokens) | Output pricing (per 1M tokens) |
| :- | :- | :- | :- | :- | :- |
| Qwen | Qwen3.5 9B | Qwen/Qwen3.5-9B | 262144 | \\$0.17 | \\$0.25 |
| StepFun | StepFun Step 5 | stepfun-ai/Step-5 | 1048576 | \\$1.00 | \\$2.70 |
`;

const GROQ_HEADER = `| MODEL ID | SPEED (T/SEC) | PRICE PER 1M TOKENS | RATE LIMITS (DEVELOPER PLAN) | CONTEXT WINDOW (TOKENS) | MAX COMPLETION TOKENS | MAX FILE SIZE |
| -------- | ------------- | ------------------- | ---------------------------- | ----------------------- | --------------------- | ------------- |`;
export const GROQ_MODELS = `# Supported Models

## [Production Models](#production-models)

${GROQ_HEADER}
| [![Meta](https://console.groq.com/_next/image?url=%2FMeta_logo.png&w=48&q=75)Llama 3.1 8B](/docs/model/llama-3.1-8b-instant)Enterprisellama-3.1-8b-instant | 560 | ContactSales | ContactSales | 131,072 | 131,072 | \\- |
| [![OpenAI](https://console.groq.com/_next/static/media/openailogo.523c87a0.svg)GPT OSS 120B](/docs/model/openai/gpt-oss-120b)openai/gpt-oss-120b | 500 | $0.33 input$0.71 output | 250K TPM1K RPM | 131,072 | 65,536 | \\- |
| [![OpenAI](https://console.groq.com/_next/static/media/openailogo.523c87a0.svg)Whisper](/docs/model/whisper-large-v3)whisper-large-v3 | \\- | $0.111 per hour | 200K ASH300 RPM | \\- | \\- | 100 MB |

## [Preview Models](#preview-models)

${GROQ_HEADER}
| [![Canopy Labs](https://console.groq.com/_next/image?url=%2Fcanopylabs.png&w=48&q=75)Canopy Labs Orpheus V1 English](/docs/model/canopylabs/orpheus-v1-english)canopylabs/orpheus-v1-english | \\- | $22.00 per 1M characters | 50K TPM250 RPM | 4,000 | 50,000 | \\- |
| [![Alibaba Cloud](https://console.groq.com/_next/image?url=%2Fqwen_logo.png&w=48&q=75)Qwen/Qwen3.8-27B](/docs/model/qwen/qwen3.8-27b)qwen/qwen3.8-27b | 450 | $0.80 input$4.00 output | 250K TPM1K RPM | 131,072 | 16,384 | 20 MB |
`;

export const GROQ_CACHING = `# Prompt Caching

## [Supported Models](#supported-models)

Prompt caching is currently only supported for the following models:

| Model ID | Model |
| -------- | ----- |
| openai/gpt-oss-20b | [GPT-OSS 20B](https://console.groq.com/docs/model/openai/gpt-oss-20b) |
| openai/gpt-oss-120b | [GPT-OSS 120B](https://console.groq.com/docs/model/openai/gpt-oss-120b) |

## [Pricing](#pricing)

Prompt caching is provided at no additional cost. There is a 50% discount for cached input tokens.
`;

const groqHtmlRow = (id: string, name: string, price: string): string =>
  `<tr class="group"><td class="w-[30%]"><div id="${id}"><a class="underline" href="/docs/model/${id}"><img alt="Meta" src="/_next/image?url=%2FMeta_logo.png&amp;w=48"/>${name}</a><span class="font-mono">${id}</span></div><button type="button"><svg><path d="M4 16"></path></svg></button></td><td><div>500</div></td><td><div>${price}</div></td><td><div><span>250K<!-- --> <span>TPM</span></span></div></td><td><div>131,072</div></td><td><div>65,536</div></td><td><div>-</div></td></tr>`;
const groqHtmlPrice = (input: string, output: string): string => `<span>$${input}<!-- --> <span class="text-xs">input</span></span><span>$${output}<!-- --> <span class="text-xs">output</span></span>`;
/** Groq's model page as archived: the prices of gpt-oss-120b as given, and other models. */
export const groqHtml = (input: string, output: string): string => `<!DOCTYPE html><html><body><h2>Production Models</h2><table><thead><tr>${["MODEL ID", "SPEED<br/>(T/SEC)", "PRICE PER<br/>1M TOKENS", "RATE LIMITS<br/>(DEVELOPER PLAN)", "CONTEXT WINDOW<br/>(TOKENS)", "MAX<br/>COMPLETION TOKENS", "MAX FILE<br/>SIZE"].map((h) => `<th><div>${h}</div></th>`).join("")}</tr></thead><tbody>${groqHtmlRow("openai/gpt-oss-120b", "GPT OSS 120B", groqHtmlPrice(input, output))}${groqHtmlRow("whisper-large-v3", "Whisper", "<span>$0.111<!-- --> <span>per hour</span></span>")}${groqHtmlRow("llama-3.1-8b-instant", "Llama 3.1 8B", "<span>Contact</span><span>Sales</span>")}${groqHtmlRow("groq/compound", "Compound", "-").replace("/docs/model/groq", "/docs/compound/systems")}</tbody></table></body></html>`;

export const CEREBRAS_CACHING = `# Prompt Caching

> [accordion] How are cached tokens priced?
>
> There is no additional fee for using prompt caching. Input tokens, whether served from the cache or processed fresh, are billed at the standard input token rate for the respective model.
`;

export const CEREBRAS_CATALOG = `# Model Catalog

## Available Models

| Model Name | Model ID | Parameters | Context (free / paid) | Speed (tokens/s) |
| :- | :- | :- | :- | :- |
| [Inkling 2 Small](https://inference-docs.cerebras.ai/models/inkling-2-small.md) **Preview** | \`inkling-2-small\` | 594 billion (17 billion active) | 64K / 262K | \\~1,500 |
| [OpenAI GPT OSS](https://inference-docs.cerebras.ai/models/openai-oss.md) | \`gpt-oss-120b\` | 120 billion | 65k / 131k | \\~3000 |
`;

export const cerebrasModel = (id: string, input: string, output: string): string => `# A model

Model ID

\`${id}\`

[Try in Playground](https://cloud.cerebras.ai)

### Pricing

per million tokens

Input

\\$${input}

Output

\\$${output}

Developer pricing. For volume discounts and enterprise features, see our
[pricing page](https://www.cerebras.ai/pricing)
.
`;

/** One entry of DeepInfra's list; its price fields are null unless given. */
export const deepInfraModel = (model_name: string, pricing: Record<string, unknown>, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  model_name,
  type: "text-generation",
  deprecated: null,
  pricing: {
    type: "tokens", discount: null, discount_ends_at: null, short: null, full: null, table: null, rate_per_input_token_cached: null, rate_per_input_token_cache_write: null,
    rate_per_service_tier_priority: null, rate_per_service_tier_flex: null, service_tier_flex_prices: null, rate_per_explicit_cache_write_token: null, explicit_cache_granularity_tokens: null, ...pricing,
  },
  ...over,
});
export const DEEPINFRA_MODELS = JSON.stringify([
  deepInfraModel("zai-org/GLM-5.2", { cents_per_input_token: 5.625e-5, cents_per_output_token: 0.00018, rate_per_input_token_cached: 0.18666667, rate_per_service_tier_priority: 1.5, rate_per_service_tier_flex: 0.8, rate_per_explicit_cache_write_token: { "5m": 1.25, "1h": 2.0 }, explicit_cache_granularity_tokens: 1024 }),
  deepInfraModel("moonshotai/Kimi-K3.1-Pro", { discount: 0.05, cents_per_input_token: 0.0002, cents_per_output_token: 0.001, rate_per_input_token_cached: 0.1, rate_per_service_tier_priority: 1.5, rate_per_service_tier_flex: 1.0 }),
  deepInfraModel("Qwen/Qwen3.7-Max", { short: "$2.50 in $7.50 out $0.50 cached / 1M tokens", full: "$2.50 in $7.50 out $0.50 cached <= 32K, $5.0 in $15 out $1.0 cached <= 128K", cents_per_input_token: 0.00025, cents_per_output_token: 0.00075 }),
  deepInfraModel("microsoft/phi-4", { cents_per_input_token: 7e-6, cents_per_output_token: 1.4e-5 }, { deprecated: 1798754061 }),
  deepInfraModel("Qwen/Qwen3-Max", { cents_per_input_token: 0.00012, cents_per_output_token: 0.0006 }, { deprecated: 1791590400 }),
  { model_name: "BAAI/bge-m3", type: "embeddings", deprecated: null, pricing: { type: "input_tokens", cents_per_input_token: 1e-6 } },
]);

/** A model page of Mistral's documentation; `pricing` is the text under its "Pricing" heading, or null when it has none. */
export const mistralPage = (name: string, ids: string | null, pricing: string | null, modalities: [string, string] | null = ["Text, Image", "Reasoning, Text"]): string => `# ${name}

Source: /models/a-page

> What the model is for.

## Overview

- **Version:** \`v26.10\`
- **Status:** GA
${ids === null ? "" : `- **API model IDs:** ${ids}\n- **Aliases:** \`a-page\`\n`}- **Released:** 2026-10-05
${modalities === null ? "" : `- **Input modalities:** ${modalities[0]}\n- **Output modalities:** ${modalities[1]}\n`}${pricing === null ? "" : `\n## Pricing\n\n${pricing}\n`}
## Features

- Structured Outputs
`;
export const mistralPrices = (...rows: string[]): string => `| Type | USD | EUR | Unit |
| --- | --- | --- | --- |
${rows.join("\n")}`;

export const MISTRAL_MODELS = `# Models

Source: /models

## Featured models

- [Mistral Large 4](/models/mistral-large-4-0.md) (v26.10 · \`mistral-large-4\`, \`mistral-large-latest\` · 1M context): Our most capable model.
- [Mistral Small 4](/models/mistral-small-4-0-26-03.md) (v26.03 · \`mistral-small-2603\` · 256K context): Hybrid model.

## Generalist models

- [Mistral Large 4](/models/mistral-large-4-0.md) (v26.10 · \`mistral-large-4\`, \`mistral-large-latest\` · 1M context): Our most capable model.
- [GLM-5.4](/models/zai-glm-5-4.md) (v5.4 · \`zai-glm-5-4\` · 1M context): A third-party model from Z.ai.
- [Mistral 7B](/models/mistral-7b.md): A 7B transformer model.

## Embedding models

- [Codestral Embed](/models/codestral-embed-25-05.md) (v25.05 · \`codestral-embed\`): Embeddings for code.

## Deprecated & retired models

| Model | Version | API | Deprecation | Retirement | Alternative |
| --- | --- | --- | --- | --- | --- |
| [Mistral Saba](/models/mistral-saba-25-02.md) | \`25.02\` | \`mistral-saba-2502\` | 2025-06-10 | 2025-09-30 | [Mistral Small 4](/models/mistral-small-4-0-26-03.md) |
`;
const MISTRAL_MODEL = "https://docs.mistral.ai/models";
export const MISTRAL_LARGE_URL = `${MISTRAL_MODEL}/mistral-large-4-0.md`;
export const MISTRAL_SMALL_URL = `${MISTRAL_MODEL}/mistral-small-4-0-26-03.md`;
export const MISTRAL_LARGE = mistralPage("Mistral Large 4", "`mistral-large-4`, `mistral-large-latest`", mistralPrices("| Input | $0.7 | 0.595€ | /M Tokens |", "| Cached input | $0.07 | 0.0595€ | /M Tokens |", "| Output | $2.1 | 1.785€ | /M Tokens |"));
export const MISTRAL_PAGES: Record<string, string> = {
  "https://docs.mistral.ai/models.md": MISTRAL_MODELS,
  [MISTRAL_LARGE_URL]: MISTRAL_LARGE,
  [MISTRAL_SMALL_URL]: mistralPage("Mistral Small 4", "`mistral-small-2603`", mistralPrices("| Input | $0.15 | 0.1275€ | /M Tokens |", "| Output | $0.6 | 0.51€ | /M Tokens |")),
  [`${MISTRAL_MODEL}/zai-glm-5-4.md`]: mistralPage("GLM-5.4", "`zai-glm-5-4`", mistralPrices("| Input | $1.4 | 1.19€ | /M Tokens |", "| Cached | $0.18 | 0.153€ | /M Tokens |", "| Output | $4.4 | 3.74€ | /M Tokens |")),
  [`${MISTRAL_MODEL}/mistral-7b.md`]: mistralPage("Mistral 7B", null, mistralPrices("| Input (/M tokens) | $0.25 | 0.2€ | /M Tokens |", "| Output (/M tokens) | $0.25 | 0.2€ | /M Tokens |"), null),
  [`${MISTRAL_MODEL}/codestral-embed-25-05.md`]: mistralPage("Codestral Embed", "`codestral-embed`", mistralPrices("| Input | $0.15 | 0.1275€ | /M Tokens |"), ["Text", "Embeddings"]),
  [`${MISTRAL_MODEL}/mistral-saba-25-02.md`]: mistralPage("Mistral Saba", "`mistral-saba-2502`", null, ["Text", "Text"]),
};

/** An excerpt of Alibaba's page: a table of each shape, with the attributes that matter. The page also spreads a cell over several lines. */
export const ALIBABA_PRICING = `# Model invocation price

## Tiered billing rules <span id="d3be061317ozi" />

In billing ranges, K indicates 1,000 and M indicates 1,000,000.

## Text Generation - Qwen <span id="52500fd0880my" />

### Qwen Plus <span id="3ca9f7fa60u88" />

<Tabs>
  <Tab title="Singapore">
    <table style={{ display: "table", width: "100%" }}>
      <colgroup>
        <col style={{ width: "14.285714%" }} />
      </colgroup>

      <thead>
        <tr>
          <th rowSpan={2} style={{ verticalAlign: "top" }}>
            <strong>Model ID</strong>
          </th>

          <th rowSpan={2}><strong>Service Deployment Scope</strong></th>
          <th rowSpan={2}><strong>Input token range per request</strong></th>
          <th rowSpan={2}><strong>Input unit price (per million tokens)</strong></th>
          <th colSpan={2}><strong>Output unit price (per million tokens)</strong></th>
          <th rowSpan={2}>
            <strong>Free quota</strong>[(Note)](/help/en/model-studio/new-free-quota)

            <sup>Validity: within 90 days</sup>
          </th>
        </tr>

        <tr>
          <th><strong>Non-thinking mode</strong></th>
          <th><strong>Thinking mode (chain-of-thought + response)</strong></th>
        </tr>
      </thead>

      <tbody>
        <tr>
          <td rowSpan={2} style={{ verticalAlign: "top" }}>
            qwen3.7-plus

            > The current capabilities are equivalent to qwen3.7-plus-2026-05-26

            > [Context cache](/help/en/model-studio/context-cache) enjoys discounts
          </td>

          <td rowSpan={2}>
            International
          </td>

          <td>
            0\\<Token≤256K
          </td>

          <td>
            Original \\$0.4<strong>(limited-time 20% discount)</strong>
          </td>

          <td>Original \\$1.6<strong>(limited-time 20% discount)</strong></td>
          <td>Original \\$1.6<strong>(limited-time 20% discount)</strong></td>
          <td rowSpan={2}><p>No free quota</p></td>
        </tr>

        <tr>
          <td>256K\\<Token≤1M</td>
          <td>\\$1.2</td>
          <td>\\$4.8</td>
          <td>\\$4.8</td>
        </tr>

        <tr><td>qwen3.7-plus</td><td>Global</td><td>0\\<Token≤256K</td><td>\\$0.276</td><td>\\$1.101</td><td>\\$1.101</td><td>-</td></tr>
        <tr><td rowSpan={2}>qwen-plus</td><td rowSpan={2}>International</td><td>0\\<Token≤256K</td><td>\\$0.4</td><td>\\$1.2</td><td>\\$1.2</td><td rowSpan={2}><p>None</p></td></tr>
        <tr><td>256K\\<Token≤1M</td><td>\\$1.2</td><td>\\$3.6</td><td>\\$12</td></tr>
        <tr><td>qwen-plus-2025-01-25</td><td>International</td><td>No tiered pricing</td><td>\\$0.4</td><td>\\$1.2</td><td>-</td><td>1 million tokens</td></tr>
      </tbody>
    </table>
  </Tab>

  <Tab title="China (Beijing)">
    <table><thead><tr><th>Model ID</th><th>Input unit price (per million tokens)</th></tr></thead><tbody><tr><td>qwen3.7-plus</td><td>\\$0.276</td></tr></tbody></table>
  </Tab>

  <Tab title="United States (Virginia)">
    <table><thead><tr><th>Model ID</th><th>Service Deployment Scope</th><th>Mode</th><th>Number of input tokens per request</th><th>Input unit price (per million tokens)</th><th><strong>Output unit price (per million tokens)</strong>

            > <strong>Chain-of-thought + response</strong></th></tr></thead><tbody>
        <tr><td>qwen3.8-max</td><td>United States</td><td>Non-thinking and thinking modes</td><td>0\\<Token≤1M</td><td>\\$2</td><td>\\$6</td></tr>
        <tr><td>qwen4-max</td><td>Virginia</td><td>Non-thinking and thinking modes</td><td>0\\<Token≤1M</td><td>\\$1.5</td><td>\\$4.5</td></tr></tbody></table>
  </Tab>
</Tabs>

### Qwen Flash <span id="abf36317c47td" />

<Tabs>
  <Tab title="Singapore">
    <table><thead><tr><th>Model ID</th><th>Service Deployment Scope</th><th>Input token range per request</th><th>Input unit price (per million tokens)</th><th>Output unit price (per million tokens)</th></tr></thead><tbody>
        <tr><td>
            qwen3.7-flash

            > [Batch calls](/help/en/model-studio/batch) at half price
          </td><td>International</td><td>0\\<Token≤32K</td><td>\\$0.030</td><td>\\$0.130</td></tr></tbody></table>
  </Tab>
</Tabs>

### Qwen Omni <span id="ea2cc071fdn3e" />

<Tabs>
  <Tab title="Singapore">
| **Model ID**         | **Service Deployment Scope** | **Input unit price (per million tokens)** | **Cache hit input unit price (per million tokens)** | **Output unit price (per million tokens)** | **Free quota**[(note)](/help)<br /><sup>Validity</sup> |
| -------------------- | ---------------------------- | ----------------------------------------- | --------------------------------------------------- | ------------------------------------------ | --- |
| \`qwen3.8-omni-flash\` | International                | \\$0.15                                    | \\$0.016                                             | \\$0.47                                     | 1 million tokens |

    <table><thead><tr><th rowSpan={2}>Model ID</th><th rowSpan={2}>Service Deployment Scope</th><th colSpan={2}>Input unit price (per million tokens)</th><th>Output unit price (per million tokens)</th></tr><tr><th>Text/Image/Video</th><th>Audio</th><th>Text</th></tr></thead><tbody>
        <tr><td>qwen3.5-omni-plus</td><td>International</td><td>\\$1.4</td><td>\\$11</td><td>\\$8.3</td></tr></tbody></table>
  </Tab>
</Tabs>

## Text Generation-Qwen-Open Source Edition <span id="bf0cd1659fhye" />

### Qwen4 <span id="qwen4-open-source" />

<Tabs>
  <Tab title="Singapore">
    <table><thead><tr><th>Model ID</th><th>Service Deployment Scope</th><th>Input unit price (per million tokens)</th><th>Output unit price (per million tokens)</th></tr></thead><tbody>
        <tr><td><p>qwen4-35b-a3b</p></td><td><p>International</p></td><td><p>\\$0.06</p></td><td><p>\\$0.36</p></td></tr></tbody></table>
  </Tab>
</Tabs>

## Text Generation-Third-Party Models <span id="9d81c3caebvd7" />

### DeepSeek <span id="c0a8e2d7ces76" />

<Tabs>
  <Tab title="Singapore">
    <table><thead><tr><th>Model ID</th><th>Service Deployment Scope</th><th>Input unit price (per million tokens)</th><th>Output unit price (per million tokens)</th></tr></thead><tbody>
        <tr><td>deepseek-v4.1-flash</td><td>International</td><td>
            Peak \\$0.3

            Off-peak \\$0.15
          </td><td>
            Peak \\$1.2

            Off-peak \\$0.6
          </td></tr>
        <tr><td>glm-5.3</td><td>International</td><td>\\$1.4</td><td>\\$4.4</td></tr>
        <tr><td>kimi-k3.1-pro</td><td>International</td><td>
            \\$2

            Cache hit input: \\$0.2
          </td><td>\\$10</td></tr></tbody></table>
  </Tab>
</Tabs>

## Image Generation <span id="bd4fe01684jgj" />

<table><tr><th>Model ID</th><th>Price per image</th></tr><tr><td>qwen-image</td><td>\\$0.03</td></tr></table>
`;

/** An excerpt of Alibaba's page on context caching. */
export const ALIBABA_CACHE = `# Context Cache

- [Implicit Cache](/help/en/model-studio/context-cache#2317ea09cfxok): billing is typically at 20% of the standard unit price of Input Tokens.

## Explicit Cache <span id="825f201c5fy6o" />

### Supported models <span id="29f4500309mmr" />

<Tabs>
  <Tab title="Singapore">
    > The following models are all within the international deployment scope.

    Qwen Plus: qwen3.7-plus, qwen3.6-plus

    Qwen open-source models: qwen4-35b-a3b

    Kimi:kimi-k3.1-pro, kimi-k3
  </Tab>

  <Tab title="United States (Virginia)">
    Different service deployment scopes support different models.

    - <strong>United States deployment scope:</strong>

      Qwen Max: qwen4-max, qwen3.8-max

      - Kimi: kimi-k3
    - <strong>Global service deployment scope:</strong>

      GLM:glm-5.1
  </Tab>

  <Tab title="China (Beijing)">
    Qwen Doc: qwen-doc-turbo
  </Tab>
</Tabs>

### How billing works <span id="904e3da8aatwp" />

- <strong>Cache creation</strong>: Newly created cache content is billed at 125% of the standard input unit price.
- <strong>Cache hit</strong>: Billed at 10% of the standard input unit price.
- <strong>Exceptions</strong>: The Explicit Cache unit prices of the following models do not follow the general ratios above. For specific prices, see the Bailian console.

  - qwen4-max, qwen4-35b-a3b: The Explicit Cache creation and hit prices do not follow the general ratios above. For specific prices, see the Bailian console.
  - qwen3.8-max: Cache creation is billed at 125% of the standard input unit price, but the cache hit price is not 10% of the standard input unit price.
  - kimi-k3.1-pro, kimi-k3: The cache validity period can be 5 minutes or 1 hour. Cache hits are billed at 10% of the standard input unit price; cache creation is billed at 100% of the standard input unit price for 5 minutes and 200% for 1 hour.
  - Macaron (MindLab deployment): Cache creation and cache hits for mindlab/macaron-v1-tall, and mindlab/macaron-v1.1-venti are all billed at fixed unit prices that do not follow the general ratios above. For specific prices, see the Bailian console.

## Implicit Cache <span id="2317ea09cfxok" />

### Supported models <span id="3a87ca9564291" />

<Tabs>
  <Tab title="Singapore">
    > The following models are all within the international deployment scope.

    - <strong>Full-modal models</strong>

      - Qwen Omni: \`qwen3.8-omni-flash\`
    - <strong>Text generation models</strong>

      - Qwen Plus: qwen3.7-plus
      - Qwen open-source: qwen4-35b-a3b
      - DeepSeek: deepseek-v4.1-flash, deepseek-v4-flash-0731
      - GLM (deployed on Alibaba Cloud Model Studio): glm-5.4, glm-5.3, glm-5.1
      - Kimi: kimi-k3.1-pro, kimi-k3, kimi-k2.7-code
  </Tab>

  <Tab title="United States (Virginia)">
    Different service deployment scopes support different models.

    - <strong>Global service deployment scope:</strong>

      - Text generation models

        - Kimi: kimi-k2.5
    - <strong>United States service deployment scope:</strong>

      - Text generation models

        - GLM (deployed on Alibaba Cloud Model Studio): glm-5.4, glm-5.3
  </Tab>
</Tabs>

### Billing <span id="7768a4362ailr" />

When a request hits the cache, the cache-hit input tokens are billed as \`cached_token\`, with discount ratios varying by model.

- Models other than deepseek-v4.1-flash, deepseek-v4-flash-0731, qwen4-35b-a3b, qwen3.8-omni-flash: the unit price of \`cached_token\` is <strong>20%</strong> of the unit price of \`input_token\`
- qwen3.8-omni-flash: cache-hit input tokens are billed at a fixed unit price; for the unit price in each region, see [Model Price](/help/en/model-studio/model-pricing#ea2cc071fdn3e).
- deepseek-v4.1-flash: \`cached_token\` is billed at a fixed unit price, which is \\$0.003 (off-peak) and \\$0.006 (peak) per million tokens in all regions.
- deepseek-v4-flash-0731: the unit price of \`cached_token\` is <strong>10%</strong> of the unit price of \`input_token\`
- qwen4-35b-a3b: the unit price of \`cached_token\` is not 20% of the unit price of \`input_token\`; for the specific prices, see the Bailian console
- GLM (deployed on Alibaba Cloud Model Studio): the \`cached_token\` unit price ratio varies by region; for the specific prices, see the Model Studio console. For glm-5.3, the ratio is <strong>20%</strong> for the International deployment scope in Singapore and the US deployment scope in US (Virginia). It is <strong>25%</strong> in all other cases, including the Global deployment scope. For glm-5.1, the ratio is <strong>18.57%</strong> in Singapore and <strong>20%</strong> in other regions; glm-5 is <strong>20%</strong>; glm-5.4 is <strong>20%</strong> in Singapore and <strong>25%</strong> in other regions

Example: A request contains 10,000 input tokens, of which 5,000 hit the cache. The fee is calculated as follows:

- Cache-miss tokens (5,000): billed at 100% of the unit price

## FAQ <span id="b7552d704f6zp" />
`;

/** The tables of Moonshot's page as its compiled source writes them. */
export const MOONSHOT_SOURCE = [
  "\"use strict\";const DocTable=({columns,rows})=>_jsx(`table`,{children:rows});",
  "_jsxs(_components.p,{children:[_jsx(_components.strong,{children:_jsx(_components.a,{href:`/pricing/batch`,children:`Batch API Inference`})}),`: `,_jsx(_components.code,{children:`kimi-k3`}),` support batch inference for large-scale tasks that do not require real-time responses, billed at 60% of the standard price.`]}),",
  "_jsx(DocTable,{className:`doc-table-bordered`,corner:{top:`Model`,bottom:`Name`},groups:[{title:`Base tokens`,span:2},{title:`Prompt caching`,span:3}],",
  "columns:[{title:`Model`,width:`25%`},{title:`Input`,width:`15%`},{title:`Output`,width:`15%`},{title:_jsx(Tooltip,{tip:`Each hit refreshes the entry's TTL.`,children:`Cached Input`}),width:`15%`},{title:_jsx(Tooltip,{tip:`5 minutes.`,children:`5m writes`}),width:`15%`},{title:_jsx(Tooltip,{tip:`1 hour.`,children:`1h writes`}),width:`15%`}],",
  "rows:[[_jsx(_components.a,{href:`/guide/kimi-k3-quickstart`,children:`kimi-k3`}),`$3.00 / MTok`,`$15.00 / MTok`,`$0.30 / MTok`,`$3.00 / MTok`,`$6.00 / MTok`]]}),`\\n`,",
  "_jsx(DocTable,{columns:[{title:`Model`},{title:`Input`},{title:`Output`},{title:`Cached Input`}],rows:[[`kimi-k2.6`,`$0.95 / MTok`,`$4.00 / MTok`,`$0.16 / MTok`]]})",
].join("");
/** The page around that source, which it carries twice. */
export const moonshotPage = (source: string): string => `<!DOCTYPE html><title>Pricing</title><script type="application/json">{"mdx":{"mdxSource":{"compiledSource":${JSON.stringify(source)}}},"panel":{"compiledSource":"const a=1;"},"again":{"compiledSource":${JSON.stringify(source)}}}</script>`;
export const MOONSHOT_PRICING = moonshotPage(MOONSHOT_SOURCE);
/** The form of the copies archived in September and October 2026: longer headers, a unit column, and the source in a chunk its framework streams, beside one with no rows. */
export const MOONSHOT_PRICING_SEPTEMBER = `<!DOCTYPE html><title>Pricing</title><script>self.__next_f.push([1,${JSON.stringify(
  [
    "57:T1234,_jsx(DocTable,{columns:[{title:`Model`,width:`12%`},{title:`Unit`,width:`10%`},{title:`Cache Write Price (TTL 5min)`},{title:`Cache Write Price (TTL 1h)`},{title:`Cached Input Price`},{title:`Input Price`},{title:`Output Price`},{title:`Context Window`}],",
    "rows:[[`kimi-k3`,`1M tokens`,_jsxs(_Fragment,{children:[`$`,`3.00`]}),_jsxs(_Fragment,{children:[`$`,`6.00`]}),_jsxs(_Fragment,{children:[`$`,`0.30`]}),_jsxs(_Fragment,{children:[`$`,`3.00`]}),_jsxs(_Fragment,{children:[`$`,`15.00`]}),`1,048,576 tokens`]]}),",
    "_jsx(DocTable,{columns:[{title:`Model`},{title:`Unit`},{title:`Input Price (Cache Hit)`},{title:`Input Price (Cache Miss)`},{title:`Output Price`},{title:`Context Window`}],rows:[[`kimi-k2.6`,`1M tokens`,_jsxs(_Fragment,{children:[`$`,`0.16`]}),_jsxs(_Fragment,{children:[`$`,`0.80`]}),_jsxs(_Fragment,{children:[`$`,`4.00`]}),`262,144 tokens`]]})",
  ].join(""),
)}])</script><script>self.__next_f.push([1,"58:T99,_jsx(DocTable,{columns:[{title:\`Model\`},{title:\`Unit\`}]})"])</script>`;

/** Every page the daily read asks for, by address. */
export const SAVED_PAGES: Record<string, string> = {
  "https://www.alibabacloud.com/help/en/model-studio/model-pricing.md": ALIBABA_PRICING,
  "https://www.alibabacloud.com/help/en/model-studio/context-cache.md": ALIBABA_CACHE,
  "https://platform.claude.com/docs/en/about-claude/pricing.md": ANTHROPIC_PRICING,
  "https://platform.claude.com/docs/en/about-claude/model-deprecations.md": ANTHROPIC_DEPRECATIONS,
  "https://inference-docs.cerebras.ai/models/overview.md": CEREBRAS_CATALOG,
  "https://inference-docs.cerebras.ai/models/inkling-2-small.md": cerebrasModel("inkling-2-small", "0.19", "1.50"),
  "https://inference-docs.cerebras.ai/models/openai-oss.md": cerebrasModel("gpt-oss-120b", "0.35", "0.75"),
  "https://inference-docs.cerebras.ai/capabilities/prompt-caching.md": CEREBRAS_CACHING,
  "https://api.deepinfra.com/models/list": DEEPINFRA_MODELS,
  "https://api-docs.deepseek.com/quick_start/pricing.md": DEEPSEEK_PRICING,
  "https://docs.fireworks.ai/serverless/pricing.md": FIREWORKS_PRICING,
  "https://docs.fireworks.ai/serverless/serverless-modes.md": FIREWORKS_MODES,
  "https://docs.fireworks.ai/serverless/us-only-serverless.md": FIREWORKS_US,
  "https://docs.fireworks.ai/guides/spot-serverless.md": FIREWORKS_SPOT,
  "https://aistudio.google.com/docs/pricing.md": GOOGLE_PRICING,
  "https://console.groq.com/docs/models.md": GROQ_MODELS,
  "https://console.groq.com/docs/prompt-caching.md": GROQ_CACHING,
  "https://platform.minimax.io/docs/pricing/overview.md": MINIMAX_PRICING,
  ...MISTRAL_PAGES,
  "https://platform.kimi.ai/docs/pricing/chat": MOONSHOT_PRICING,
  "https://developers.openai.com/api/docs/pricing.md": OPENAI_PRICING,
  "https://openrouter.ai/api/v1/models": OPENROUTER_MODELS,
  "https://docs.together.ai/docs/serverless/models.md": TOGETHER_MODELS,
  "https://docs.x.ai/developers/pricing.md": XAI_PRICING,
  "https://docs.z.ai/guides/overview/pricing.md": ZAI_PRICING,
  "https://docs.z.ai/api-reference/llm/chat-completion.md": ZAI_REFERENCE,
  "https://docs.z.ai/api-reference/tools/layout-parsing.md": ZAI_LAYOUT_REFERENCE,
  "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml": ECB_FEED("2026-12-19"),
};
