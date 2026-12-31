import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { configuredRoleModel, isSessionModel, mergedRoleModels, parseRoleModel, registerRoleModelFamily, resolveRoleModel, roleModelBounds, roleModelText, sameRoleModelPair, selectRoleModel, SESSION_MODEL } from "../../../../src/engine/index.ts";
import { startPair } from "../../../../src/engine/team/index.ts";
import type { CatalogModel, ModelCatalog, ModelSource } from "../../../../src/engine/workspace/index.ts";
import { setHostModelRulesForTest } from "../../../lib/host-model-rules.ts";

setDefaultTimeout(30_000);

describe("role model preferences", () => {
  const minimum = { model: "haiku", effort: "high" };
  const preferred = { model: "opus", effort: "medium" };
  const maximum = { model: "fable" };
  const choices = [minimum, preferred, maximum];
  const preference = { ...preferred, choices, billing: "api" as const, max_usd: 2.5 };

  test("uses the configured endpoints and selects exact in-range pairs", () => {
    expect(roleModelBounds(preference)).toEqual({ minimum, maximum });
    expect(selectRoleModel(preference)).toEqual(preference);
    expect(selectRoleModel(preference, minimum)).toEqual({ ...preference, ...minimum });
    expect(selectRoleModel(preference, maximum)).toEqual({ ...maximum, choices, billing: "api", max_usd: 2.5 });
    expect(selectRoleModel(preference, { model: "sonnet", effort: "medium" })).toBeUndefined();
    expect(selectRoleModel(preference, { model: preferred.model })).toBeUndefined();
    expect(selectRoleModel(preference, { ...minimum, effort: "low" })).toBeUndefined();
    expect(sameRoleModelPair(preference, preferred)).toBe(true);
  });

  test("exposes a fixed bound for single choices and preserves legacy single-pair selection", () => {
    const fixed = { ...preferred, choices: [preferred] };
    expect(roleModelBounds(fixed)).toEqual({ minimum: preferred, maximum: preferred });
    expect(selectRoleModel(fixed, minimum)).toBeUndefined();
    const legacy = { model: "qwen3:8b", effort: "low", server: "http://127.0.0.1:11434" };
    expect(roleModelBounds(legacy)).toEqual({ minimum: { model: "qwen3:8b", effort: "low" }, maximum: { model: "qwen3:8b", effort: "low" } });
    expect(selectRoleModel(legacy, { model: "llama3" })).toEqual({ model: "llama3", server: legacy.server });
  });
});

describe("a preference read from the user's host settings", () => {
  test("keeps an ID as it stands, with its qualifier and effort", () => {
    const model = "us.anthropic.claude-opus-4-1-20250805-v1:0[1m]";
    expect(configuredRoleModel(` ${model} `, "high")).toEqual({ model, effort: "high" });
    expect(configuredRoleModel(model, undefined)).toEqual({ model });
  });

  test("is none for a blank or missing model, or one shaped as a key", () => {
    for (const model of ["", "  ", undefined, 7, `sk-ant-${"a1".repeat(24)}`]) expect(configuredRoleModel(model, "high")).toBeUndefined();
  });
});

describe("the pair a start is judged on", () => {
  const HOST = "host-models";
  // A maker's IDs, as its adapter would read them: maker-<family>-<version> or maker-<version>-<family>.
  registerRoleModelFamily((model) => /^maker-(?:[\d.-]+-)?([a-z]+)(?:-|$)/.exec(model)?.[1]);
  const source: ModelSource = { projectDir: "/nowhere" };
  const entry = (id: string, over: Partial<CatalogModel> = {}): CatalogModel => ({ id, ...over });
  const catalogOf = (...models: CatalogModel[]): ModelCatalog => ({ provider: "maker", models });
  const withCatalog = (catalog: ModelCatalog | undefined) => setHostModelRulesForTest(HOST, { modelCatalog: () => catalog });
  const latest = (...models: CatalogModel[]) => {
    withCatalog(catalogOf(...models));
    const resolved = resolveRoleModel(HOST, { model: "opus" }, source);
    return "pair" in resolved ? resolved.pair.model : resolved.error;
  };

  test("a family's latest model is the one of the highest version, whatever date its ID ends in", () => {
    for (const models of [["maker-opus-4-20250514", "maker-opus-4-1"], ["maker-opus-4-1-20250805", "maker-opus-4-7"], ["maker-opus-4.6", "maker-opus-4-7"], ["maker-opus-4.9", "maker-opus-4.10"], ["maker-3-opus-20240229", "maker-opus-4"]]) {
      const [older, newer] = models.map((id) => entry(id)) as [CatalogModel, CatalogModel];
      expect([latest(older, newer), latest(newer, older)]).toEqual([newer.id, newer.id]);
    }
  });

  test("release dates order a family only when each of its models has one", () => {
    const [early, late] = [entry("maker-opus-4-7", { releasedAt: 1 }), entry("maker-opus-4-6", { releasedAt: 2 })];
    expect([latest(early, late), latest(late, early)]).toEqual([late.id, late.id]);
    const undated = entry("maker-opus-4-5");
    expect([latest(early, late, undated), latest(undated, late, early)]).toEqual([early.id, early.id]);
    expect(latest(entry("maker-opus-4-6", { releasedAt: 9 }), entry("maker-opus-4-7"))).toBe("maker-opus-4-7");
  });

  test("a model its provider does not offer is never a family's latest, and still starts by its ID", () => {
    const hidden = entry("maker-opus-9", { notOffered: true });
    expect(latest(hidden, entry("maker-opus-4-7"))).toBe("maker-opus-4-7");
    expect(resolveRoleModel(HOST, { model: hidden.id }, source)).toEqual({ pair: { model: hidden.id } });
  });

  test("an ID is refused by a catalog the user configured, and else is the host's to answer for", () => {
    const pair = { model: "maker-opus-4-7", effort: "high" };
    const models = [entry("maker-opus-4-6")];
    withCatalog({ provider: "maker", models, origin: "configured" });
    expect(resolveRoleModel(HOST, pair, source)).toEqual({ error: 'maker does not list the model "maker-opus-4-7" in its model catalog' });
    for (const catalog of [{ provider: "maker", models }, undefined]) {
      withCatalog(catalog);
      expect(resolveRoleModel(HOST, pair, source)).toEqual({ pair, unverified: true });
    }
  });

  test("an ID that carries its effort runs at that one, and is no choice at another", () => {
    setHostModelRulesForTest(HOST, { modelCatalog: () => undefined, modelVariantEffort: (model) => /-(low|high)$/.exec(model)?.[1] });
    const asked = { model: "maker-opus-4-low", effort: "high" };
    expect(startPair(HOST, "worker", asked, asked, source)).toEqual({ pair: { model: asked.model, effort: "low" }, unverified: true });
    const choice = { model: "opus", effort: "high" };
    expect(startPair(HOST, "worker", { ...choice, choices: [choice] }, asked, source)).toEqual({ error: expect.stringContaining("outside its allowed choices") });
  });

  test("a choice is judged as asked, and then refused only for a model known to be of another family", () => {
    const pair = { model: "opus", effort: "medium" };
    const preference = { ...pair, choices: [pair] };
    const start = (mapped: string, asked = pair) => {
      setHostModelRulesForTest(HOST, { modelAlias: (model) => (model === "opus" ? { model: mapped } : undefined) });
      return startPair(HOST, "worker", preference, asked, source);
    };
    for (const id of ["maker-opus-5-6", "cloud/maker-opus-5-6:0", "arn:cloud:profile/ab12cd", "team-large"]) {
      expect(start(id)).toEqual({ pair: { model: id, effort: "medium" } });
    }
    for (const id of ["maker-sonnet-5-6", "maker-3-5-sonnet-20241022"]) expect(start(id)).toEqual({ error: expect.stringContaining("outside its allowed choices") });
    expect(start("team-large", { model: "sonnet", effort: "medium" })).toEqual({ error: expect.stringContaining("outside its allowed choices") });
    expect(start("team-large", { model: "opus", effort: "high" })).toEqual({ error: expect.stringContaining("outside its allowed choices") });
    expect(start("team-large", { model: "maker-opus-5-6", effort: "medium" })).toMatchObject({ pair: { model: "maker-opus-5-6" } });
  });
});

describe("a role's model as typed", () => {
  test("the session word is a pair of its own, kept apart from no pair at all", () => {
    expect(parseRoleModel("session")).toEqual({ model: SESSION_MODEL });
    expect(parseRoleModel(" Session ")).toEqual({ model: SESSION_MODEL });
    expect(isSessionModel(parseRoleModel("session"))).toBe(true);
    expect(isSessionModel(parseRoleModel("opus"))).toBe(false);
    expect(mergedRoleModels({ "host-a": { worker: { model: "opus", effort: "high" } }, "host-b": { worker: { model: "m" } } }, "host-a", { worker: parseRoleModel("session") })).toEqual({ "host-a": { worker: { model: SESSION_MODEL } }, "host-b": { worker: { model: "m" } } });
  });

  test("the session takes no effort: it runs on the session's own", () => {
    expect(() => parseRoleModel("session:high")).toThrow(/takes no effort/);
  });

  test("reads back the text roleModelText writes, including a server and a model name holding a colon", () => {
    const pairs = [
      { model: "gpt-oss:20b" },
      { model: "gpt-oss:20b", effort: "medium" },
      { model: "gpt-oss:20b", server: "http://127.0.0.1:11434" },
      { model: "gpt-oss:20b", effort: "medium", server: "http://127.0.0.1:11434" },
      { model: "llama3", server: "https://ollama.local:8080/api" },
      { model: "llama3", effort: "low", server: "https://ollama.local:8080/api" },
    ];
    for (const pair of pairs) {
      expect(parseRoleModel(roleModelText(pair))).toEqual(pair);
    }
    expect(parseRoleModel("llama3.1:latest at http://127.0.0.1:11434")).toEqual({ model: "llama3.1:latest", server: "http://127.0.0.1:11434" });
    expect(parseRoleModel("gpt-oss:20b at https://127.0.0.1:11434/")).toEqual({ model: "gpt-oss:20b", server: "https://127.0.0.1:11434" });
  });

  test("each pair with a server reads back as itself, whatever its name and effort", () => {
    const server = "http://127.0.0.1:11434";
    const efforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "effort", "at", "Extra-High", "8"];
    const heads = ["phi3", "custom", "hf.co/org/name-GGUF", "a b", "a, b", "x at http://127.0.0.1:1", "session", "effort"];
    const tails = ["", ":", ":8b", ":latest", ...efforts.flatMap((word) => [`:${word}`, `:Q4_K_M:${word}`, `, ${word} effort`, `,${word} effort`]), ", effort", ", effort, effort"];
    const names = heads.flatMap((head) => tails.map((tail) => `${head}${tail}`)).filter((name) => name !== "session");
    const texts = new Set<string>();
    for (const model of names) {
      for (const pair of [{ model, server }, ...efforts.map((effort) => ({ model, effort, server }))]) {
        const text = roleModelText(pair);
        expect({ text, pair: parseRoleModel(text) }).toEqual({ text, pair });
        texts.add(text);
      }
    }
    expect(texts.size).toBe(names.length * (1 + efforts.length));
  });

  test("a colon starts no effort in a text that names a server, and still does in one that names none", () => {
    const server = "http://127.0.0.1:11434";
    expect(roleModelText({ model: "phi3:medium", effort: "high", server })).toBe(`phi3:medium, high effort at ${server}`);
    expect(parseRoleModel(`phi3:medium at ${server}`)).toEqual({ model: "phi3:medium", server });
    expect(parseRoleModel(` phi3:medium,high Effort at ${server}/ `)).toEqual({ model: "phi3:medium", effort: "high", server });
    expect(parseRoleModel("phi3:medium")).toEqual({ model: "phi3", effort: "medium" });
    expect(parseRoleModel("phi3, high effort")).toEqual({ model: "phi3, high effort" });
  });

  test("refuses a server beside session or an invalid server address", () => {
    expect(() => parseRoleModel("session at http://127.0.0.1:11434")).toThrow(/takes no server/);
    expect(() => parseRoleModel("session, high effort at http://127.0.0.1:11434")).toThrow(/takes no server/);
    expect(() => parseRoleModel("gpt-oss:20b at http://user:pass@127.0.0.1:11434")).toThrow(/user or password/);
    expect(() => parseRoleModel("gpt-oss:20b at http://127.0.0.1:11434?x=1")).toThrow(/query or hash/);
    expect(() => parseRoleModel("gpt-oss:20b at http://")).toThrow(/http or https address/);
    expect(() => parseRoleModel(", high effort at http://127.0.0.1:11434")).toThrow(/a model on a server is given as/);
    expect(() => parseRoleModel("gpt-oss:20b:")).toThrow(/a model is given as/);
  });

  test("a refused text that names a server is told the local form, and one that names none is not", () => {
    const refusalOf = (text: string): string => {
      try {
        parseRoleModel(text);
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error(`${text} was not refused`);
    };
    for (const text of ["qwen3:8b at localhost:", "qwen3:8b at http://", ", high effort at http://127.0.0.1:11434"]) {
      expect(refusalOf(text)).toContain("<model> at <server> or <model>, <effort> effort at <server>");
    }
    for (const text of ["", "qwen3:"]) expect(refusalOf(text)).not.toContain("<server>");
  });
});
