# The price list

What tokens cost at each vendor, and since when: the file's format, and the daily job that writes it. For whoever reads the file or gets a red run of the job. Each installed tmb reads it once a day, and early when a model is first used, and copies the rows it needs into the project's record ([Prices are copied once a day](../architecture/TRAJECTORY.md#prices-are-copied-once-a-day)).

```mermaid
flowchart LR
    V["Vendors' price pages<br/>and the ECB's rates"] --> J["Daily job"]
    J -->|"readable and plausible"| F["prices.json,<br/>branch prices"]
    J -->|"a source unreadable<br/>or implausible"| R["Not written,<br/>and the run is red"]
    J -->|"a few OpenRouter<br/>prices jump"| H["Their models not written,<br/>the prices kept in held.json"]
    H -->|"first held back<br/>in this run"| N["The run is red"]
    H -->|"already held back<br/>the run before"| K["Named in the output,<br/>not red"]
    F --> T["Any tmb, without a login"]
```

## 1. One file, on a branch of its own

**The file is `prices.json` on the branch `prices` of this repo, which shares no history with `dev`.** Each run is one commit, so git keeps the history, and no reviewed branch is written to.

- **Example.** Anyone reads it at `https://raw.githubusercontent.com/trustmybot/tmb/prices/prices.json`.
- **Edge case.** The branch does not exist yet. The job's first run creates it.

## 2. A price is a row, and rows are only added

**Each row is one price of one kind of token, for one exact model at one vendor under one condition.** No row is changed or removed, so a past run keeps the prices in force when it ran.

- **Example 1.** A vendor lowers a price. A row with the new amount is added, valid from the moment the job saw it.
- **Example 2.** A vendor announces a price for January 12. The row is added today, valid from January 12.
- **Example 3.** Nothing changed. No row is added; only the source's `checked_at` moves.
- **Edge case 1.** A vendor stops listing a price. A row with no amount is added: from then on, the price is unknown.
- **Edge case 2.** A vendor takes back a price it announced for January 12. When the page still lists the current price, a row with that price is added, valid from January 12, so the announced one never applies. When the page lists no price for the model, it is unknown from the moment the job saw that, and stays so on January 12. The announced row stays in the file either way.
- **Edge case 3.** A page gives a multiplier instead of an amount, such as Anthropic's 1.1x for US-only inference. The row holds the product.

## 3. Look a price up by its key and a time

**Take the rows with the same vendor, model, kind and conditions; the price at a time is the one with the latest `valid_from` at or before it.** When two are equal, the later row in the file wins.

- **Example.** Rows valid from December 21 at $0.75 and from January 1 at $1.50: a run on December 30 costs $0.75 per million tokens.
- **Edge case 1.** The time is before the first row. The price is unknown.
- **Edge case 2.** No row of the vendor fits the model's id. It has no price; another model's is never borrowed. Which vendor's rows a run takes, and which ids fit one a host spells its own way, is in [TRAJECTORY.md](../architecture/TRAJECTORY.md#whose-prices-make-an-amount).

## 4. The fields

The top level:

| Field | Holds |
|---|---|
| `schema_version` | `1` |
| `vendors` | Per vendor, `source` (the page read) and `checked_at` (its last good read) |
| `prices` | The price rows |
| `exchange_rates` | `source`, `checked_at`, and `days`: per date, `date`, `base` (`EUR`), `rates` (units of each currency for one euro) and `fetched_at` |

A price row. The fields marked key identify the price:

| Field | Key | Holds |
|---|---|---|
| `vendor` | yes | One of the names in [section 5](#5-the-daily-job): who charges, not who made the model |
| `model` | yes | The model's exact id at that vendor |
| `kind` | yes | `input`, `output`, `cache_read` or `cache_write` |
| `cache_ttl` | yes | A cache write's lifetime: `5m`, `30m`, `1h` or `12h`; `null` for the other kinds, or when the vendor states none |
| `tier` | yes | The speed or service tier: `standard`, `fast`, `ultrafast`, `batch`, `flex`, `priority`, `spot` or `contributor`. A vendor whose price depends on the time of day has `off_peak` and `peak` in place of `standard`. An id that selects a variant by itself, such as Fireworks' `kimi-k3-fast`, has its price as `standard`, because a host reports only the id |
| `prompt_over`, `prompt_up_to` | yes | The prompt sizes it holds for, in tokens; `null` where there is no limit |
| `region` | yes | `us` for US-only inference; `null` for the vendor's default |
| `currency` | yes | The currency the vendor prices in |
| `amount` | | Per million tokens; `null` once the vendor no longer lists the price |
| `valid_from` | | When it starts, in UTC |
| `valid_from_basis` | | `published`: the vendor gave the date. `first_seen`: it did not, so this is the earliest time the price was seen on the page, by the job or in an archived copy ([section 6](#6-an-earlier-start-from-archived-pages)) |
| `fetched_at` | | When the page, or its archived copy, was read |
| `source` | | The link of what was read: the page, or its archived copy |

A published date without a time starts at 00:00 UTC.

## 5. The daily job

**`.github/workflows/price-list.yml` runs `scripts/price-list/` once a day, after the European Central Bank publishes its rates.** Each source is read on its own, so one that fails does not hold back the others.

| Source | Name | Read from |
|---|---|---|
| Alibaba Cloud Model Studio (Qwen) | `alibaba` | [Model invocation price](https://www.alibabacloud.com/help/en/model-studio/model-pricing.md), also for cached input, where it states a price |
| Anthropic | `anthropic` | [Pricing](https://platform.claude.com/docs/en/about-claude/pricing.md), and the exact ids from [model deprecations](https://platform.claude.com/docs/en/about-claude/model-deprecations.md) |
| Cerebras | `cerebras` | [Model catalog](https://inference-docs.cerebras.ai/models/overview.md), the page of each model it lists, and the price of cached input from [prompt caching](https://inference-docs.cerebras.ai/capabilities/prompt-caching.md) |
| DeepInfra | `deepinfra` | [Models API](https://api.deepinfra.com/models/list) |
| DeepSeek | `deepseek` | [Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing.md) |
| Fireworks | `fireworks` | [Serverless pricing](https://docs.fireworks.ai/serverless/pricing.md), and the ids of its variants from [serverless modes](https://docs.fireworks.ai/serverless/serverless-modes.md), [US-only serverless](https://docs.fireworks.ai/serverless/us-only-serverless.md) and [Spot serverless](https://docs.fireworks.ai/guides/spot-serverless.md) |
| Google | `google` | [Gemini Developer API pricing](https://aistudio.google.com/docs/pricing.md) |
| Groq | `groq` | [Supported models](https://console.groq.com/docs/models.md), and the discount on cached input from [prompt caching](https://console.groq.com/docs/prompt-caching.md) |
| MiniMax | `minimax` | [Pricing overview](https://platform.minimax.io/docs/pricing/overview.md) |
| Mistral | `mistral` | [The list of models](https://docs.mistral.ai/models.md), and the page of each model it links |
| Moonshot AI (Kimi) | `moonshot` | [Pricing](https://platform.kimi.ai/docs/pricing/chat), the HTML page: its markdown copy lost the tables |
| OpenAI | `openai` | [Pricing](https://developers.openai.com/api/docs/pricing.md) |
| OpenRouter | `openrouter` | [Models API](https://openrouter.ai/api/v1/models) |
| Together | `together` | [Available models](https://docs.together.ai/docs/serverless/models.md) |
| xAI | `xai` | [Pricing](https://docs.x.ai/developers/pricing.md) |
| Z.ai | `zai` | [Pricing](https://docs.z.ai/guides/overview/pricing.md), and the exact ids from the API reference: [chat completion](https://docs.z.ai/api-reference/llm/chat-completion.md) and [layout parsing](https://docs.z.ai/api-reference/tools/layout-parsing.md) |
| Exchange rates | `ecb` | [The European Central Bank's reference rates](https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml) |

- **Example 1.** To try it: `bun scripts/price-list/index.ts <file>` reads every source and updates that file on your machine.
- **Example 2.** `bun scripts/price-list/index.ts --check <file>` checks a file against the format.
- **Edge case.** A weekend or a bank holiday has no new rates. Use the last day before it.

## 6. An earlier start, from archived pages

**A price that did not change before the job's first read can start earlier, with an archived copy of the vendor's page as the evidence.** `bun scripts/price-list/index.ts <file> --history-since <YYYY-MM-DD>` reads the [Wayback Machine](https://web.archive.org)'s copies of the pages of Anthropic, DeepSeek, Fireworks, Google, Groq, MiniMax, Moonshot, OpenAI, OpenRouter, Together, xAI and Z.ai in [section 5](#5-the-daily-job) since that date, at most one a day, and only adds rows. To run it on the published file, start the workflow by hand with that date as `history_since`: it runs before the daily read.

From the newest copy back, it stops at the first one that shows another amount or lacks the price. The row starts at the oldest copy that agreed.

Anthropic's [HTML pricing page](https://platform.claude.com/docs/en/about-claude/pricing) is archived more often than its markdown page, so its copies are read too, up to one an hour, where they can take a price further back. Its first table shows standard prices only: a price it does not list is no evidence either way.

Google's page was at [another address](https://ai.google.dev/gemini-api/docs/pricing.md.txt) before, so the copies of that one are read too. The copies of both count as one series, by time.

Whether the job reads the archived copies of these vendors, looked up from January 1, 2026 on:

| Vendor | Archived copies |
|---|---|
| Fireworks | Read, from August 2026, where a copy states the order of the three prices in a cell. The copy of May has a layout the reader refuses. The ids of its variants are today's |
| Together | Read, from May 2026 |
| Groq | Read, in markdown and from its [HTML page](https://console.groq.com/docs/models). Neither form gives a price of cached input, and today's discount is no evidence of an earlier one, so that price starts at the job's first read |
| Cerebras | Not read. Neither its catalog nor its models' markdown pages are archived |
| DeepInfra | Not read. Its models API is not archived |
| Moonshot | Read, from September 2026. Older copies have no prices |
| Alibaba | Not read. Only its HTML page is archived, and the job reads the markdown one |
| Mistral | Not read. Its prices are on a page per model, and the job reads one page of a copy |

Copies of these vendors' pages count as one series in the same way, whatever their address or form:

| Vendor | Copies read besides those of the page in section 5 |
|---|---|
| DeepSeek, Z.ai | The page's HTML |
| MiniMax | The page's HTML, and [Pay as You Go](https://platform.minimax.io/docs/guides/pricing-paygo), which had the prices until October 2026 |
| xAI | The page's HTML, the [models page](https://docs.x.ai/developers/models), which had the prices before, and the pricing page at docs.grok.com |

- **Older layouts.** Their readers also know the layouts the copies had before. xAI's HTML until July 2026 held the prices in its data, where the higher price of a long prompt stands as well.
- **No evidence.** An xAI copy that does not state a multiplier in today's words says nothing of those prices, as long as it shows the standard price they are worked out from at today's amount. xAI's HTML says nothing of a model it leaves out. Neither ends the walk back.
- **Partly readable.** Where the data in xAI's older HTML shows a model but one of its text prices cannot be read, the copy may show another price: it ends the walk back for all of that model's prices.
- **Another standard price.** An xAI copy that shows another standard price ends the walk back for its batch, priority and US prices too, whatever it says of the multipliers.
- **Z.ai's ids.** They are today's, also for an old copy: a price counts only where it matches a row the file already has.

- **Example.** Copies of December 1, 6 and 11 all list $4. One row is added, valid from the copy of December 1.
- **Edge case 1.** The copy of December 1 lists $5 instead. The row starts at the copy of December 6.
- **Edge case 2.** The job's reader cannot read a copy, such as one with an older layout. It is skipped, and the output says so.
- **Edge case 3.** The archive does not answer for a copy. The search ends there and the run is red; a later run can reach further back.
- **Edge case 4.** A price appeared after the job's first read. It keeps its start: the reads before did not list it.

## 7. A source that looks wrong changes nothing

**A page the job cannot read, or whose prices moved implausibly, changes nothing for that source, and the run is red.** The job never writes a guess. The exception is OpenRouter: when only a few of its prices jump, the job holds back just the models that jumped and writes the rest. The run is red on the day a price is first held back. Later runs still name the price, with its amounts and that day, but are not red for it, so a red run always has something new to look at.

The job keeps the known held prices in `held.json`, beside `prices.json` on the branch `prices`: one entry per price with its key, `was`, `is` and `since`, the time it was first held back. A price is the same known one by its key, whatever amount it moves to. Its entry goes when a read of OpenRouter no longer holds it back, or when you accept `openrouter`.

| Implausible, against the prices the file holds now | Limit |
|---|---|
| Prices gone | More than 20% |
| Prices changed at once | More than 50% |
| One price's change | More than 10 times, or to or from zero; a price announced for a later date counts, against the one in force just before it. A price that returns after it ended is compared with its last known amount; a price the file never had is not compared. On OpenRouter, jumps hold back only their models while they number at most 1% of its prices in force; with none in force, any jump refuses the page |
| A price of a model still on Google's page that the job can no longer read | Any |

- **Example 1.** A page renames a column. The run is red and names the source: fix its reader in `scripts/price-list/`.
- **Example 2.** Fireworks' page no longer says that a cell is input, cached input and output, in that order. The run is red: the numbers alone do not show a swap.
- **Example 3.** A vendor really did retire many models. Check the page, then start the workflow by hand from the Actions tab with that vendor as `accept`.
- **Example 4.** Another provider becomes the cheapest for one OpenRouter model, and its input price goes from $0.10 to $2. The model gets no row, and all its prices stay as the file has them, because they come from one provider. The run is red and names the jump. The next runs name it too but are not red, until the price moves back or you start the workflow with `openrouter` as `accept`.
- **Edge case 1.** More than 1% of OpenRouter's prices jump at once. The whole page is refused, as for any other vendor.
- **Edge case 2.** A held price moves back and later jumps again. It is new, so that run is red.
- **Edge case 3.** A held price's model is missing from OpenRouter's list for a day, so its prices end, and it returns at the jumped amount. The price is compared with its last known amount and held back again. It is new, so that run is red. Had it returned within the limits, it would get its row without you.
- **Edge case 4.** OpenRouter cannot be read, or its whole page is refused. The run is red, names the known held prices as the last good read showed them, and keeps their entries.
- **Edge case 5.** `held.json` is missing: no held price is known. When it cannot be read or has another form, the run is red and names it, counts no held price as known and writes the file anew.
- **Edge case 6.** `accept` skips the limits above, never a page that cannot be read.
- **Known limit.** A Mistral model page cut off before its `## Pricing` heading is skipped as one without a price, so its model gets no row, or its prices end. The run is red only when that makes more than 20% of Mistral's prices go. The only whole model page saved to build the reader has a price, so no mark is proven to tell a whole page without one from a cut-off page.

## 8. What has no row

**A price the pages do not state in a form that can be read exactly has no row.**

- Tokens other than text, and anything priced per minute, image, call or hour of storage.
- OpenAI's regional uplift, its discounts for background requests, and promotions it dates only in prose.
- OpenRouter models priced by the time of day, or by which model it picks.
- A price above an OpenRouter prompt limit, when OpenRouter does not state it there.
- Google's cache writes on Gemini Helium: the price page does not say whether it counts as a Gemini 4 model.
- The hours of DeepSeek's `peak` and `off_peak`: they leave out Chinese public holidays. [TRAJECTORY.md](../architecture/TRAJECTORY.md#5-a-run-is-one-start-of-a-worker-the-reviewer-or-a-created-agent) says what a run's amount is then.
- DeepSeek's old model names, when its page does not say in the known form which model's prices they have.
- xAI's prices for two conditions at once, such as priority in the US: its page gives a multiplier for each alone.
- xAI's Grok 4.7 Fast, which its public API does not serve.
- xAI's promotional prices, such as those of `grok-5-beta`: the row holds the list price beside them.
- A Z.ai model whose name in lower case is not an id in the API reference. These are 12 older ones, such as GLM-4.5-Air and GLM-4.6V: four have their id only on a page each that Z.ai's index of its documentation no longer lists, and the others on none.
- Alibaba's regions and scopes other than the Singapore tab's International and the Virginia tab's own, which it calls United States or Virginia.
- An Alibaba model whose output price depends on the thinking mode, such as `qwen-plus`, or whose prices depend on the kind of input, such as `qwen3.5-omni-plus`.
- An Alibaba model's cached input, unless its pricing page states the price in a column or in the input price's cell, as for `qwen3.8-omni-flash` and `kimi-k3.1-pro`. The others have none, such as `qwen4-max` and `glm-5.3`, also where the page says that a model's context cache "enjoys discounts": the job's output names each with the reason. The 10% the page gives for cache hits is an example, not a price.
- An Alibaba model's cache writes, and its time-limited discounts: the row holds the list price beside them.
- A Mistral model whose page has no price or names no id of the API, its audio, OCR, embedding and moderation models, and an id that two pages give different prices.
- A Mistral model's "Aliases" that are not among its API model IDs, which hold the `-latest` names: some are names of documentation pages, and nothing on the page tells them apart.
- Moonshot's batch prices, but for the models its pricing page names with their share of the standard price.
- At Fireworks, the US price of a base id, which a request to the US address pays: a run does not say which address it called; a Fast, Ultra-fast, Flex or US row whose id its pages do not list, such as DeepSeek V4.1 Flash 1214 Ultra-fast; and the models it prices by size only, its decision model and its LoRA adapters.
- Together's US-only prices: their table names no ids.
- Cached input at Groq for a model its prompt caching page does not name.
- A Groq model whose price is on request.
- A DeepInfra model whose prices depend on the prompt size, which its models API gives only as a sentence, and one past its deprecation date.
- Another maker's model that MiniMax resells: its page does not say the id its API takes.

## 9. Add a vendor

**A vendor is one line in `scripts/price-list/vendors.ts`: its name, its page or pages, and its reader.** The source names, the `source` of its rows and the reading follow from it.

1. Write the reader in a file of its own in `scripts/price-list/`. It takes the texts of the pages and returns the prices. What it does not know, such as a new column or an id it cannot read, throws; what is not a price of text tokens is skipped with a reason. A page comes from outside, so its reader takes time linear in its length whatever it holds: no pattern with a repetition inside another that can match the same text in two ways. Tags are left out by reading the text once from left to right, as `scripts/price-list/html.ts` does, never by deleting them from it.
2. Add the line, in order of name. A vendor with a page per model writes its own `read`, which may ask for any number of pages. `archived: true` lets [section 6](#6-an-earlier-start-from-archived-pages) read the archived copies of its page. Its page's other addresses, and a reader for copies in another form, go in `scripts/price-list/history.ts`.
3. Add the name to the `accept` options of `.github/workflows/price-list.yml`. A test compares them with the source names.
4. Add the hosts' word for the vendor to `VENDOR_OF_PROVIDER` in `src/engine/record/amounts.ts`, so runs it served are priced.
5. Add a small excerpt of each page to the tests' `SAVED_PAGES`, and the vendor to the table in [section 5](#5-the-daily-job) and the one in [TRAJECTORY.md](../architecture/TRAJECTORY.md#whose-prices-make-an-amount).
