// The work an answer names and who did it: its intent, the conversation or the run behind it, and how it ended.

/** The top-level parent issue: why the issues below it are done. */
export type Intent = { id: string; title: string; state: string };

/** How a run or a planner's session was billed: a model on a local server is a kind of its own. */
export type BilledAs = "subscription" | "api" | "local" | "not_recorded";

/** `api` names the API, such as "OpenRouter API", and is null for every other kind. */
export type Billed = { billed_as: BilledAs; api: string | null };

/** `maker` is the vendor of the model, whoever served it: `unknown` when the model's name tells none, null when the record names no model. */
export type RanOn = { maker: string | null } & Billed;

/**
 * A conversation as the pages name it, or an agent's own session: by the name its host shows, else by its address, else by its host alone.
 * `started_at` is when its first session started.
 * `told_by` is what tells it from the project's other conversations: its name alone, or beside it its app, which is its host, its address, or both.
 * An open one is told only from the other open ones; a quiet one from the open ones and the quiet ones used no earlier than it; an ended one from all.
 * One is ended here when its current session has an end in the record, else open when the engine counts it as open, else quiet.
 * One with no address is told by `started_at` in its place, to the `second` when another with none started in the same minute. `billed_as` and `api` say how it is billed.
 */
export type NamedSession = { address: string | null; host: string; name: string | null; started_at: string; told_by: "name" | "app" | "address" | "app_and_address" | "second" | "app_and_second" } & Billed;

/** An ending as the filters and the counts tell it apart: on a base branch, which never closes, `closed` says that the check no longer runs there, here `gone`; null while it is not known. */
export type ShownEnding = "fixed" | "rerun" | "merged_red" | "closed" | "open" | "gone" | null;

/** Why a stopped run stopped, as the record names it. */
export type StopCause = "failed" | "max_turns" | "canceled" | "escalated" | "stuck" | "not_started" | "max_budget" | "input_required";

/** Who made a record: the user, an agent named by its role and host, and by its session where its host gives one, or tmb's own syncer or upgrade. */
export type Actor = { kind: "human" } | { kind: "agent"; role: string; host: string; session?: string } | { kind: "tmb"; source: string; remote?: string | null };

/** What a run ran on, and whether its model is clearly not the one requested. */
export type RunRanOn = RanOn & { ran_another_model: boolean };

/** A conversation with a planner behind a piece of work, named as it is now. */
export type WorkPlanner = NamedSession;

/** An issue or a task by its title and state. */
export type TitledState = { id: string; title: string; state: string };

/** A task a failed remote check names. */
export type LinkedTask = TitledState;
