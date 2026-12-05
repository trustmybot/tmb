# bash and sh

The code graph's rules for the files GitHub Linguist's list and rules call Shell (trustmybot/tmb#154): `.sh`, `.bash`, `.zsh` and Linguist's other Shell endings and file names, and a file whose first line names a shell such as bash or sh. They are read through tree-sitter's bash grammar ([index.ts](index.ts)).

## What it reads

- Each named function definition is one function node, named as written, with the comment above it as its doc. By bash's own syntax (Bash Reference Manual, "Shell Functions"):
  - Every form is one: `name() …`, `function name …` and `function name() …`, with any compound command as the body: `{ }`, `( )`, `[[ ]]`, `(( ))`, `if`, `for`, `select`, `while`, `until` and `case`, on one line or several, with a redirection after it or not.
  - A name is kept as written, `-`, `.`, `:` and `::` in it included.
  - bash has one flat function namespace: a function defined inside another function, an `if`, a loop, a `case`, a subshell, a brace group or a command substitution is a function of the whole shell once its definition runs. So the file holds every function node, wherever its definition is written.
  - A name defined twice in one file is one node, at its first definition; the calls, sources and runs written in the later body are that node's too. The graph's collector keeps one symbol per kind and name unless a language tells two apart, and bash does not.
  - None: definition text in a here-document, a single- or double-quoted string, a comment, or the words of another command such as `echo function name`.
- Inside a function or at the top of the file, a command makes an edge as one of these, owned by the function whose body it is written in, nested or not, or by the file:
  - a call of a function, unless it is a builtin or a common tool;
  - a run of another script;
  - a `source` of one.
- SQL held in a command's strings resolves to the tables it reads or writes, through the [SQL module](../sql/index.ts).

tree-sitter-bash 0.25 takes only `{ }`, `( )`, `[[ ]]`, `(( ))` and `if` as a function's body. A file with a `for`, `select`, `while`, `until` or `case` body is parsed again with each such function's head left out, so the body reads as the command it is ([repair.ts](repair.ts)).

## Second parser

[bash-functions.test.ts](../../../../../tests/benchmark/bash-functions.test.ts) builds the graph from the shell files written for it ([bash-corpus](../../../../../tests/benchmark/bash-corpus)) and the repo's own `.sh` and `.bash` files, and matches its functions, by name and start line, one to one with the `FuncDecl` nodes of `shfmt --to-json` ([bash.ts](../../../../../tests/benchmark/bash.ts)), a name defined twice kept at its first. shfmt only parses; nothing runs the code it reads. A file shfmt cannot parse is reported and left out. The test skips when `shfmt` is not on PATH. The definition forms and the texts that are none are proven by expectations written in [bash.test.ts](../../../../../tests/unit/engine/graph/bash.test.ts).
