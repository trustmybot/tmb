// The door to the helpers every host adapter shares: program detection, git ignores, JSON files,
// tmb-marked files and the record's setup lines.
export { detectProgram } from "./detect.ts";
export { ignoreInGit } from "./git.ts";
export { deleteFile, isObject, type JsonObject, readJsonObject, writeJsonObject } from "./json-file.ts";
export { MarkedFiles, type MarkedFilesResult } from "./marked-files.ts";
export { keptRecordLine, listed, setUpRecord, shown } from "./record.ts";
