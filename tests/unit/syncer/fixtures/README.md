# Recorded answers for the syncer's reader

Each `.txt` is what `gh api --include` printed, trimmed to the headers and fields the reader uses.

- `issues`, `comments`, `review`, `pulls`, `ms`, `not-modified`, `not-found`: recorded from GitHub on 2026-11-26.
- `rate-limited-primary`, `rate-limited-secondary`: written from GitHub's rate limit docs, because a limit cannot be recorded on demand.

`list-fields.json` holds one item of each list as `gh api` gave it on 2026-12-23, trimmed to the fields the reader keeps, with each body and the diff hunk cut short.

`text-edits.json` is GitHub's GraphQL answer, on 2026-12-26, to the ask of `src/syncer/text-edits.ts` for an issue whose title and body were each edited once, a comment edited once and a comment never edited, in a test repository.
