# Test code and databases

## Mark the test code
The code graph calls code test code when the tests area holds it, or when the language marks it, which it reads in Rust only: a function with a test attribute such as `#[test]`, and what stands inside an item under `#[cfg(test)]`, unless it is placed by name in another area. Everything else is production code. The area starts with the files the built-in rule matches, such as `tests/` folders and `*.test.*` files. Compare it with the map and judge three things:
- A folder of tests the rule misses, such as `qa/`: add its pattern to include.
- A file the rule matches that production code runs, such as fixtures a server loads: add it to exclude.
- Tests written inside a production file with no such mark, such as a Python test class beside the code: place each by name. Its file stays production code. Rust's marked tests need not be placed; the helpers in a file that `#[cfg(test)] mod checks;` loads do, or add that file to include.

Stop when the three are answered; a project whose tests the rule already finds needs no write.
Call MCP tool: `code_graph_area_set`
Parameters: name `tests`, purpose, include and exclude (all the patterns to add and to leave out: the write replaces the earlier ones), symbols (each in-file test's path and qualified name, as `code_graph_find` prints them)
Wait for: the area as written. Each file's and each function's answer then says its code type, `test` or `product`.

## Name the databases
A database is named by where the statements creating its tables are written, and each named database gets its own entity-relationship diagram. Until one is named, one diagram holds every table.
Call MCP tool: `code_graph_database_list`
Parameters: none
Wait for: the named databases with their table counts, and how many tables are in no named database.
Decide from the map and the folders' READMEs whether those tables are one database or several:
- No SQL tables, or one database: name nothing. One diagram of every table is already right.
- Several, each with its own folder of creating statements, such as one folder of migrations per service: name each.
- Stop there. A table the code only uses, with no creating statement in the repo, stays in no named database: the repo does not say where it lives.

Call MCP tool: `code_graph_database_set`
Parameters: name, purpose (one line), include (the path patterns of the files that hold its creating statements), exclude where needed; one call per database
Wait for: the database as written.
Call MCP tool: `code_graph_database_list`
Parameters: none
Wait for: no database marked as holding no creating statement; one so marked has wrong patterns, so write it again.
A database that is gone from the project: Call MCP tool: `code_graph_database_remove`, Parameters: name.

## Examples

Example 1: two databases in one repo
User says: "the shop and audit schemas are two databases"
Actions: `code_graph_database_list` shows 14 tables in no named database → the map shows `db/shop/migrations` and `db/audit/migrations` → `code_graph_database_set` for shop and for audit → `code_graph_database_list` shows 11 and 3 tables and none left over.
Result: `code_graph_database_diagram` answers each database's own diagram.

Example 2: tests the rule misses
User says: "the qa folder is tests too, and our Python tests live next to the code"
Actions: `code_graph_find` "TestMoney" lists the class `TestMoney` in `src/money.py` → `code_graph_area_set` name `tests`, include `qa/**`, symbols `src/money.py` with `TestMoney`.
Result: the files in `qa/` and the methods of that class answer code type `test`; `src/money.py` and its other functions answer `product`.

## Troubleshooting

Error: `the databases <one> and <other> would both hold <file>`
Cause: `code_graph_database_set` got patterns that match a file another database already holds; a statement belongs to one database.
Solution: narrow the include patterns, or leave the file out of one of them with exclude, and write it again.
