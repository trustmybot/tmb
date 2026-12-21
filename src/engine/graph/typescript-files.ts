// The files of the TypeScript compiler's process script that a compiled tmb embeds: none here. A build
// that embeds them (scripts/build.ts, through scripts/typescript-script-plugin.ts) replaces this module
// with one importing the platform package's typescript-process.js and the *.wasm files beside it; any other
// run, such as a checkout, finds the script in node_modules, and the compiler's script is then not extracted.

/** The file names code-graph's TypeScript process needs on disk, each valued by the embedded file's path. */
const embeddedTypescriptFiles: Record<string, string> = {};
export default embeddedTypescriptFiles;
