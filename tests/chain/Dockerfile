# The chain's one empty Linux machine: git, bun, Node 22 and Claude Code, and nothing of tmb's. tmb
# comes in at step 0 through the real install script, from the build under test. The model login is
# passed in when the container starts, never kept in the image.
#   bun tests/chain/container.ts    builds this image and runs the chain in it

# Node comes from the official image: Debian bookworm's nodejs package is Node 18, and code-graph's
# TypeScript process needs Node 22.15+ (module.registerHooks).
FROM node:22-bookworm-slim AS node

FROM oven/bun:1.4

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && node -e "const [a,b]=process.versions.node.split('.').map(Number); if(a<22||(a===22&&b<15)) process.exit(1)" \
 && node --version

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git python3 sqlite3 \
 && rm -rf /var/lib/apt/lists/*

# Claude Code, the host the session steps drive.
RUN npm install --global @anthropic-ai/claude-code \
 && npm cache clean --force

WORKDIR /out
