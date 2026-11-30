// The door to the helpers every host adapter shares: program detection, git ignores, JSON files,
// tmb-marked files with their checksums and the record's setup lines.
export { type ChecksumState, checksumState, withChecksum } from "./checksum.ts";
export { detectProgram } from "./detect.ts";
export { ignoreInGit } from "./git.ts";
export { deleteFile, isObject, type JsonObject, readJsonObject, writeJsonObject } from "./json-file.ts";
export { MarkedFiles, type MarkedFilesResult } from "./marked-files.ts";
export { keptRecordLine, listed, setUpRecord, shown } from "./record.ts";
