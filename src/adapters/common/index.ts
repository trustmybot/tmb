// The entry point to the helpers every host adapter shares: running a program that is a batch file, program detection, keeping files out of git, JSON files, files written whole,
// hook lists and tmb's hook lines in them, the tmb tools hooks guard, tmb-marked files with their
// checksums and marks, when a file was last written, a folder listing kept for one read of the record,
// skill files, the models a host offers, the answers of a question UI, the log of those the Human edited, what init left for the planner, the record's setup lines, the count of a run's tool calls, the reading of a host's output stream, the split of a model's tokens by what a price depends on, and an agent's own requests and those of the agents started inside its run.
export { type ProgramCall, programCall } from "./batch-file.ts";
export { type ChecksumState, checksumState, withChecksum } from "./checksum.ts";
export { CONFLICT_LOG_SHOWN, conflictLogFiles, conflictLogLine, conflictLogPath, readConflictLog, writeConflictLog } from "./conflict-log.ts";
export { INIT_LOG_SHOWN, leftoversTexts, readInitProblems, writeInitProblems } from "./init-problems.ts";
export { detectProgram } from "./detect.ts";
export { gitVersionOf, keepHostOutOfGit, releaseHostFromGit } from "./git.ts";
export { commandGroup, commandOf, hookCommandLine, hooksOf, tmbHookNameReader, wiredOnce, withoutHooks } from "./hook-groups.ts";
export { deleteFile, isObject, type JsonObject, readHumanJson, readJsonObject, writeJsonObject } from "./json-file.ts";
export { entriesIn, type HostEnv, homeFolder, hostFolder, isFileNameId, lastWrite, sessionKey } from "./last-write.ts";
export { isKeptGap, keptFile, MarkedFiles, type MarkedFilesResult } from "./marked-files.ts";
export { modelAdviceOf } from "./model-advice.ts";
export { oncePerRead } from "./once-per-read.ts";
export { parseUtcReset, programOnAbsolutePath } from "./quota-input.ts";
export { answersOf, answersUnder, askedText, idAsked, isNotHere, LEAVE_AS_IS, NOT_HERE, notHereAlone, questionText, shownOptions, typedTexts, unknownKey, withDetail } from "./question-answers.ts";
export { keptRecordLine, listed, setUpRecord, shown } from "./record.ts";
export { markedSkillFileText, SkillFiles, type SkillFilesSpec } from "./skill-files.ts";
export { CHECKSUM_LINE_PREFIX, MARKERS, TmbMark, type TmbMarkSpec } from "./tmb-mark.ts";
export { calledTool, RUN_TOOL_NAMES, SERVER_KEY, TASK_CLOSE_TOOL_NAME, TASK_NAMING_TOOL_NAMES, TOOL_CALL_TOOL } from "./tmb-tools.ts";
export { StreamCalls, streamCount, streamEventOf, streamNumber, streamText, usageOfTotals } from "./run-stream.ts";
export { type ToolCall, type ToolCounts, toolCountsOf } from "./tool-counts.ts";
export { type CopiedRequests, ownRequests, type StartedAgents, withStartedAgents } from "./started-agents.ts";
export { type ModelRequest, promptRange, type RequestUsage, usageOf, usageParts } from "./usage-parts.ts";
export { ONE_SESSION_CONVERSATIONS } from "./own-conversations.ts";
export { writeWhole } from "./whole-file.ts";
export { LISTENER_LEASE_MS } from "./listener-lease.ts";
