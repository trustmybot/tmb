// The model IDs the runs and sessions name, the exact builds of the local ones, and what is known of each run a local server served.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { ModelUsage, Store } from "../../../../src/engine/record/index.ts";
import { PLANNER, WORKER, dbPath, eventCount, expectRebuildEqual, openTestStore, peek, raw, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const usage = (model: string): ModelUsage => ({ model, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 });
const ids = (s: Store): string[] => s.models.list().map(({ id }) => id);
const newRun = (s: Store): string => s.appendRun(PLANNER, { role: "worker" });

describe("a model ID gets its row", () => {
  test("from a run's model and each entry of its cost, once, spelled as the run holds it", () => {
    const s = (store = openTestStore());
    const run = newRun(s);
    expect(ids(s)).toEqual([]);
    s.endRun(WORKER, run, { model: "claude-opus-5-6", cost: [usage("claude-opus-5-6"), usage("anthropic/claude-haiku-4-5-20251001"), usage("mystery-1")] });
    expect(s.models.list()).toEqual([
      { id: "anthropic/claude-haiku-4-5-20251001", family: "Claude", model: "Haiku", version: "4.5" },
      { id: "claude-opus-5-6", family: "Claude", model: "Opus", version: "5.6" },
      { id: "mystery-1", family: null, model: null, version: null },
    ]);
    s.endRun(WORKER, newRun(s), { model: "claude-opus-5-6" });
    expect(ids(s)).toHaveLength(3);
  });

  test("from a session's cost", () => {
    const s = (store = openTestStore());
    s.openSession({ host: "host-a", hostSessionId: "S1", role: "planner" });
    s.endSession("host-a", "S1", [usage("gpt-6-luna")]);
    expect(s.models.get("gpt-6-luna")).toEqual({ id: "gpt-6-luna", family: "GPT", model: "Luna", version: "6" });
  });

  test("from a flat cost that names a model, and not from one that names none", () => {
    const s = (store = openTestStore());
    s.appendRun(PLANNER, { role: "worker", cost: { tokens_in: 1, tokens_out: 1, model: "claude-fable-5" } });
    s.appendRun(PLANNER, { role: "worker", cost: { tokens_in: 1, tokens_out: 1 } });
    expect(ids(s)).toEqual(["claude-fable-5"]);
  });

  test("but <synthetic> gets none", () => {
    const s = (store = openTestStore());
    s.endRun(WORKER, newRun(s), { cost: [usage("<synthetic>"), usage("gpt-6-luna")] });
    expect(ids(s)).toEqual(["gpt-6-luna"]);
  });

  test("in the event's own transaction, so both go when it rolls back", () => {
    const s = (store = openTestStore());
    const run = newRun(s);
    const roll = () =>
      s.transaction(() => {
        s.endRun(WORKER, run, { model: "gpt-6-luna" });
        expect(ids(s)).toEqual(["gpt-6-luna"]);
        throw new Error("rolled back");
      });
    expect(roll).toThrow("rolled back");
    expect(ids(s)).toEqual([]);
  });
});

describe("an open", () => {
  test("fills the parts that are NULL and keeps each part that is set", () => {
    openTestStore().close();
    raw("INSERT INTO models VALUES ('claude-opus-5-6', NULL, 'Set by another build', NULL), ('gpt-6-luna', NULL, NULL, NULL), ('mystery-1', NULL, 'Known later', NULL)");
    const s = (store = openTestStore());
    expect(s.models.list()).toEqual([
      { id: "claude-opus-5-6", family: "Claude", model: "Set by another build", version: "5.6" },
      { id: "gpt-6-luna", family: "GPT", model: "Luna", version: "6" },
      { id: "mystery-1", family: null, model: "Known later", version: null },
    ]);
  });

  test("still succeeds on a record it cannot write names to, and the next one fills them", () => {
    openTestStore().close();
    raw("INSERT INTO models (id) VALUES ('gpt-6-luna')");
    const holder = new Database(dbPath);
    try {
      holder.run("BEGIN IMMEDIATE");
      const s = openTestStore();
      expect(s.models.get("gpt-6-luna")?.family).toBeNull();
      s.close();
      holder.run("ROLLBACK");
    } finally {
      holder.close();
    }
    store = openTestStore();
    expect(store.models.get("gpt-6-luna")?.family).toBe("GPT");
  });
});

const BUILD = { modelId: "gpt-oss:20b", digest: "sha256:aa", quantization: "MXFP4", format: "gguf", sizeBytes: 13_000_000_000, parameterSize: "20.9B", architecture: "gptoss", maxContext: 131_072 };

describe("a build of a local model", () => {
  test("is found again when every value is the same, and its model has a row", () => {
    const s = (store = openTestStore());
    const id = s.models.findOrAddBuild(BUILD);
    expect(s.models.findOrAddBuild({ ...BUILD })).toBe(id);
    expect(s.models.getBuild(id)).toEqual({ id, ...BUILD });
    expect(s.models.get("gpt-oss:20b")).toMatchObject({ family: "GPT", model: "OSS" });
  });

  test("without a digest is another row when any one value differs, a known one from an unknown one too", () => {
    const s = (store = openTestStore());
    const others = [{ quantization: "Q8_0" }, { format: "safetensors" }, { sizeBytes: 1 }, { parameterSize: "21B" }, { architecture: "other" }, { maxContext: null }];
    const added = [{}, ...others].map((change) => ({ ...BUILD, digest: null, ...change })).map((build) => s.models.findOrAddBuild(build));
    expect(new Set(added).size).toBe(7);
    expect(s.models.buildsOf("gpt-oss:20b").map(({ id }) => id)).toEqual(added);
  });

  test("with a digest is one row whose unknown values later answers fill and whose set values stay", () => {
    const s = (store = openTestStore());
    const id = s.models.findOrAddBuild({ ...BUILD, architecture: null, maxContext: null });
    expect(s.models.findOrAddBuild({ modelId: BUILD.modelId, digest: BUILD.digest })).toBe(id);
    expect(s.models.findOrAddBuild({ ...BUILD, quantization: "another" })).toBe(id);
    expect(s.models.buildsOf(BUILD.modelId)).toEqual([{ id, ...BUILD }]);
  });

  test("is another row under another digest, another model or no digest, however alike the rest", () => {
    const s = (store = openTestStore());
    const added = [BUILD, { ...BUILD, digest: "sha256:bb" }, { ...BUILD, modelId: "copy:20b" }, { ...BUILD, digest: null }].map((build) => s.models.findOrAddBuild(build));
    expect(new Set(added).size).toBe(4);
    expect(s.models.buildsOf(BUILD.modelId)).toHaveLength(3);
  });

  test("with unknown values equals one with the same unknown values", () => {
    const s = (store = openTestStore());
    const id = s.models.findOrAddBuild({ modelId: "qwen3.8:27b", digest: "sha256:cc" });
    expect(s.models.findOrAddBuild({ modelId: "qwen3.8:27b", digest: "sha256:cc", format: null })).toBe(id);
    expect(s.models.getBuild(id)).toMatchObject({ digest: "sha256:cc", format: null, sizeBytes: null });
  });

  test.each(["", " ", "<synthetic>"])("is refused for %j, which is no model", (modelId) => {
    const s = (store = openTestStore());
    expect(() => s.models.findOrAddBuild({ modelId })).toThrow("must be a model ID");
  });
});

describe("a run a local server served", () => {
  const NOTHING_KNOWN = { buildId: null, server: null, serverVersion: null, serverEngine: null, serverAddress: null, contextWindow: null, sampling: null, gpuShare: null, chip: null, memoryBytes: null, os: null, readTokensPerSecond: null, writeTokensPerSecond: null, loadMs: null, serverAnswer: null };

  test("keeps every detail as given, and its events and builds rebuild to the same rows", () => {
    const s = (store = openTestStore());
    const run = newRun(s);
    s.endRun(WORKER, run, { model: "gpt-oss:20b", cost: [usage("gpt-oss:20b")] });
    const details = {
      buildId: s.models.findOrAddBuild(BUILD), server: "Ollama", serverVersion: "0.12.1", serverEngine: "llama.cpp", serverAddress: "http://localhost:11434", contextWindow: 32_768,
      sampling: { temperature: 0.7, stop: ["END"] }, gpuShare: 0.85, chip: "Chip 1", memoryBytes: 68_719_476_736, os: "macOS 27", readTokensPerSecond: 812.5, writeTokensPerSecond: 48.25, loadMs: 1200, serverAnswer: { ps: { models: [] }, show: null },
    };
    s.localRuns.record(WORKER, run, details);
    s.localRuns.record(WORKER, run, { server: "vLLM" });
    expect(s.localRuns.get(run)).toEqual({ runId: run, ...details, server: "vLLM" });

    const reference = () => peek((db) => ["models", "model_builds"].map((table) => db.query(`SELECT * FROM ${table} ORDER BY id`).all()));
    const before = reference();
    expectRebuildEqual(s);
    expect(reference()).toEqual(before);
    expect(s.localRuns.get(run)).toEqual({ runId: run, ...details, server: "vLLM" });
  });

  test("written twice takes the values the later write knows and keeps the others", () => {
    const s = (store = openTestStore());
    const run = newRun(s);
    s.localRuns.record(WORKER, run, { server: "Ollama", gpuShare: 0, sampling: { temperature: 1, top_k: 5 } });
    s.localRuns.record(WORKER, run, { server: null, loadMs: 0, sampling: { temperature: 0 } });
    expect(s.localRuns.get(run)).toEqual({ ...NOTHING_KNOWN, runId: run, server: "Ollama", gpuShare: 0, loadMs: 0, sampling: { temperature: 0 } });
  });

  test("of which nothing is known has a row all the same, and a run with none reads as null", () => {
    const s = (store = openTestStore());
    const [local, cloud] = [newRun(s), newRun(s)];
    s.localRuns.record(WORKER, local, {});
    expect(s.localRuns.get(local)).toEqual({ ...NOTHING_KNOWN, runId: local });
    expect(s.localRuns.get(cloud)).toBeNull();
  });

  test("is refused for an unknown run or a share over 1, and nothing is written", () => {
    const s = (store = openTestStore());
    const run = newRun(s);
    const before = eventCount();
    expect(() => s.localRuns.record(WORKER, "01MAFG9WFZ5FGJYHVSPT5Q06W4", { server: "Ollama" })).toThrow("no run");
    expect(() => s.localRuns.record(WORKER, run, { gpuShare: 1.5 })).toThrow("CHECK constraint failed");
    expect(eventCount()).toBe(before);
    expect(s.localRuns.get(run)).toBeNull();
  });
});
