// tmb's own tools whose calls a host's hook turns into tmb events, by tmb's names for them; each
// adapter writes them as its host names a tool server's tools.

/** The tool a worker closes its task with: the one naming call the gate may deny. */
export const TASK_CLOSE_TOOL_NAME = "task_close";

/** The tools a worker names its task with; the first call tells tmb the worker's folder. */
export const TASK_NAMING_TOOL_NAMES = ["task_brief", TASK_CLOSE_TOOL_NAME] as const;

/**
 * The tools, beside the ones a worker names its task with, that need their caller's run open: a
 * resumed subagent's call of one reopens the run its earlier stop ended (trustmybot/tmb#736).
 */
export const RUN_TOOL_NAMES = ["feature_brief", "feature_review"] as const;

/** tmb's key among a host's tool servers. */
export const SERVER_KEY = "tmb";
