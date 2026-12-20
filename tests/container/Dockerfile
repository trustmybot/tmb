# The Linux machine the whole `bun test` suite runs in: bun, git and sqlite3, and tmb's Linux
# dependencies installed at /work. python3, make and g++ build the tree-sitter grammars that ship
# no prebuilt binary for this CPU. No Claude Code: the suite uses no model.
#   bun tests/container/suite.ts    builds this image and runs the suite in it
# The build context is package.json and bun.lock alone, so the install layer stays cached until
# one of them changes.
FROM oven/bun:1.4

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git sqlite3 python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /work
COPY package.json bun.lock ./
# The suite runs as the calling user's uid, so /work and its node_modules are writable by anyone.
RUN bun install --frozen-lockfile \
 && chmod -R a+rwX /work
