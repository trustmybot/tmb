# Settings files

The code graph's rules for settings files: each key is a `setting` node, named by its path in the file, with its line and no value ([CODE_GRAPH.md, "Settings keys"](../../../../../docs/architecture/CODE_GRAPH.md#settings-keys)).

## Layout

- [keys.ts](keys.ts) is the part every format shares. A format lists a file's keys, each as its path (outermost part first) and its line, and `settingsModule` turns them into nodes: the name is the path's parts joined by a dot, a part holding a dot or a quote written as a JSON string; the parent is the nearest key above it, else the file; a key written twice is one node at its first line; signature and doc are empty, the body hash comes from the name, and the file's own doc is emptied so its summary holds no value.
- One file per format, each one `LanguageModule` and one line in [registry.ts](../registry.ts). A new format adds a file here and changes nothing in keys.ts.
- [ini-reader.ts](ini-reader.ts) is the one INI reader, which the pytest module reads its config with too.

## What it reads

- **`.env`** ([dotenv.ts](dotenv.ts)), Linguist's Dotenv: tree-sitter's bash grammar, which tmb carries for bash. Each assignment at the file's top is a key, alone, several on one line, or after `export`. A line bash does not read as an assignment is none: `KEY = value`, `DOTTED.KEY=value`, `KEY: value`, `KEY=value command`, and an assignment inside an `if` or a function. Bun's own loader reads the first four as keys, and `A=1 B=2` as the one key `A`; the graph follows bash. A known gap of the grammar: a line of several assignments followed by the file's last line when that line starts with a word such as `export` is read as one command, and neither line gives a key.
- **INI** ([ini.ts](ini.ts)), Linguist's INI, and a `.cfg` file Linguist leaves both HAProxy and INI: each section is a key, each key in it `section.key`, and a key before any section is at the file's top. A head that does not close, or `[]`, is no section, and the keys under it are none. An indented line continues the key above, as pytest's iniconfig reads it, so an indented `key = value` is never a key. `[DEFAULT]` is a section like any other.

Each format has a coverage test against a second parser (tests/unit/engine/graph/settings-coverage.test.ts): Bun's `.env` loader and Python's configparser.
