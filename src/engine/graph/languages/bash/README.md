# bash and sh

The code graph's rules for the files GitHub Linguist's list and rules call Shell (trustmybot/tmb#154): `.sh`, `.bash`, `.zsh` and Linguist's other Shell endings and file names, and a file whose first line names a shell such as bash or sh. They are read through tree-sitter's bash grammar ([index.ts](index.ts)).

## What it reads

- Each function definition is one node, with the comment above it as its doc.
- Inside a function or at the top of the file, a command makes an edge as one of these:
  - a call of a function, unless it is a builtin or a common tool;
  - a run of another script;
  - a `source` of one.
- SQL held in a command's strings resolves to the tables it reads or writes, through the [SQL module](../sql/index.ts).

Every function as a node, with its fixtures and a coverage test of its own, comes with trustmybot/tmb#141.
