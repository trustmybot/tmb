// Who a session is to a person reading its messages: the name its host shows and its model, and what tells it from another session of that name.
import { oneWordName, runCostOf, type Session, type Store, SYNTHETIC_MODEL, UNKNOWN_GROUP, vendorAndFamilyOf } from "../../engine/index.ts";
import { latestModel } from "./live-work.ts";

/**
 * A session as the page names it: by the name its host shows, else by its address, else by its host. `model` is in words, null when not known.
 * `told_by` is what tells it from the project's other sessions: its name, or beside it its model, or its address too.
 */
export type MessageSession = { address: string | null; host: string; name: string | null; model: string | null; told_by: "name" | "model" | "address" };

/** A model's name in words, such as "Opus 5.6" for `claude-opus-5-6`; the name as it is when its family is not known. */
export function modelWords(model: string): string {
  const name = model.slice(model.lastIndexOf("/") + 1).replace(/-\d{4}-?\d\d-?\d\d$/, "");
  const { vendor, family } = vendorAndFamilyOf(name);
  if (family === UNKNOWN_GROUP) return model;
  const familyWords = family.split(" ");
  const inWords = (part: string): string =>
    familyWords.find((word) => word.toLowerCase() === part.toLowerCase()) ?? (/^\p{L}+$/u.test(part) ? `${part[0]!.toUpperCase()}${part.slice(1)}` : part);
  return name
    .replace(vendor === "Anthropic" ? /^claude-/i : "", "")
    .replace(/(\d)-(?=\d)/g, "$1.")
    .split("-")
    .map(inWords)
    .join(" ");
}

const usedModels = (cost: unknown) => (runCostOf(cost) ?? []).filter(({ model }) => model !== SYNTHETIC_MODEL);

/** The model used last by the time `at`; null when the times the usage holds do not tell. */
function modelBy(cost: unknown, at: string): string | null {
  const used = usedModels(cost);
  if (used.some(({ firstUsedAt, lastUsedAt }) => firstUsedAt === undefined || lastUsedAt === undefined)) return null;
  const started = used.filter(({ firstUsedAt }) => firstUsedAt! <= at);
  const inUse = started.filter(({ lastUsedAt }) => lastUsedAt! > at);
  if (inUse.length === 0) return latestModel(started);
  const [current] = inUse;
  return inUse.length === 1 && started.every((usage) => usage === current || usage.lastUsedAt! < current!.firstUsedAt!) ? current!.model : null;
}

const inWordsOrNull = (model: string | null): string | null => (model === null ? null : modelWords(model));
const lastModel = ({ cost }: Session): string | null => inWordsOrNull(latestModel(usedModels(cost)));
/** The word that stands for a session's model: its host's when the model is not known. */
const modelOrHost = (model: string | null, host: string): string => model ?? `host ${host}`;

/** Two names that differ only in case, spaces or marks are one to a reader. */
function nameKey({ hostName, name, host }: Session): string {
  const shown = hostName ?? name ?? host;
  return oneWordName(shown) || shown;
}

export class MessageSessions {
  private readonly known = new Map<string, MessageSession>();
  private namesakes: ReadonlyMap<string, readonly Session[]> | null = null;

  constructor(private readonly store: Store) {}

  /** The session as it is now: the one that carries it on, once a clear ended it. */
  now(id: string): MessageSession {
    const newest = this.store.sessions.newestOf(id);
    const held = this.known.get(newest);
    if (held !== undefined) return held;
    const session = this.store.getSession(newest)!;
    const model = lastModel(session);
    const others = this.othersOf(session);
    const isModelShared = others.some((other) => modelOrHost(lastModel(other), other.host) === modelOrHost(model, session.host));
    const shown = this.shown(session, model, others, isModelShared);
    this.known.set(newest, shown);
    return shown;
  }

  /** The session as the writer of a message sent at `at`, with the model it used then where the record tells. */
  writerAt(id: string, at: string): MessageSession {
    const now = this.now(id);
    const writer = this.store.getSession(id)!;
    const model = inWordsOrNull(modelBy(writer.cost, at)) ?? lastModel(writer) ?? now.model;
    const session = this.store.getSession(this.store.sessions.newestOf(id))!;
    const others = this.othersOf(session);
    // A namesake may have written under any model it ever used.
    const isModelShared = others.some((other) => {
      const models = usedModels(other.cost).map((usage) => modelWords(usage.model));
      return (models.length === 0 ? [modelOrHost(null, other.host)] : models).includes(modelOrHost(model, session.host));
    });
    return this.shown(session, model, others, isModelShared);
  }

  private shown({ name, host, hostName }: Session, model: string | null, others: readonly Session[], isModelShared: boolean): MessageSession {
    return { address: name, host, name: hostName, model, told_by: others.length === 0 ? "name" : isModelShared ? "address" : "model" };
  }

  /** The project's other sessions of this name, each clear's chain as its newest one. */
  private othersOf(session: Session): readonly Session[] {
    if (this.namesakes === null) {
      const all = this.store.sessions.plannerSessions();
      const carriedOn = new Set(all.map(({ continuesId }) => continuesId));
      this.namesakes = Map.groupBy(all.filter(({ id }) => !carriedOn.has(id)), nameKey);
    }
    return (this.namesakes.get(nameKey(session)) ?? []).filter(({ id }) => id !== session.id);
  }
}
