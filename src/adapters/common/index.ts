// The entry point to the helpers every host adapter shares: program detection, git ignores, JSON files,
// tmb-marked files with their checksums, the log of those the Human edited, and the record's setup lines.
export { type ChecksumState, checksumState, withChecksum } from "./checksum.ts";
export { CONFLICT_LOG_SHOWN, conflictLogFiles, conflictLogLine, conflictLogPath, writeConflictLog } from "./conflict-log.ts";
export { detectProgram } from "./detect.ts";
export { ignoreInGit } from "./git.ts";
export { deleteFile, isObject, type JsonObject, readJsonObject, writeJsonObject } from "./json-file.ts";
export { MarkedFiles, type MarkedFilesResult } from "./marked-files.ts";
export { keptRecordLine, listed, setUpRecord, shown } from "./record.ts";
