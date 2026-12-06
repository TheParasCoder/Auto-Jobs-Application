# syntax=docker/dockerfile:1
# deploy/Dockerfile - ONE application image, three commands (see deploy/compose.prod.yml):
#   node apps/api/dist/main.mjs       HTTP API
#   node apps/api/dist/cli.mjs ...    migrate | seed | boards:sync | grants:* | kill-switch:*
#   node apps/worker/dist/main.mjs    job runner (starts apps/worker/dist/cv-child.mjs itself)
#   node fixtures/dist/server.mjs     sample employer + fixture feeds (staging only)
#
# Build from the repository root:
#   docker buildx build -f deploy/Dockerfile --build-arg GIT_SHA=<sha> -t ghcr.io/<owner>/<repo>/app:<sha> .
#
# Dockerfiles have no inline comments: a `#` after an instruction becomes part of its arguments.

ARG NODE_VERSION=24.23.0
# Keep equal to "packageManager" in package.json (CI and release.sh pass it as a build argument).
ARG PNPM_VERSION=12.26.0

FROM ghcr.io/pnpm/pnpm:${PNPM_VERSION} AS pnpm

# ---------------------------------------------------------------- build
FROM node:${NODE_VERSION}-trixie-slim AS build
# The documented way to add pnpm (a native executable) to a Node image: copy /opt/pnpm from pnpm's own image.
COPY --from=pnpm /opt/pnpm /opt/pnpm
RUN for bin in pnpm pn pnpx pnx; do ln -s "/opt/pnpm/$bin" "/usr/local/bin/$bin"; done
ENV CI=true
WORKDIR /repo

# 1. Dependencies. Rebuilt only when the lockfile or the workspace settings change.
#    No BuildKit cache mount on purpose: `type=gha` layer caching does not keep cache mounts, and a cached
#    `pnpm fetch` layer with an empty store would make the offline install below fail.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch

# 2. Sources, offline install of the three server packages (and the workspace packages they use), bundles.
COPY . .
RUN pnpm install --offline --frozen-lockfile \
      --filter "@jaa/api..." --filter "@jaa/worker..." --filter "@jaa/fixtures..." \
 && pnpm --filter "@jaa/api" --filter "@jaa/worker" --filter "@jaa/fixtures" run build \
 && for f in apps/api/dist/main.mjs apps/api/dist/cli.mjs apps/worker/dist/main.mjs \
             apps/worker/dist/cv-child.mjs fixtures/dist/server.mjs; do \
      test -s "$f" || { echo "missing build output: $f" >&2; exit 1; }; \
    done \
 && test -d packages/db/migrations

# 3. The runtime tree, laid out like the repository so every bundle resolves /app/node_modules:
#      /app/node_modules              production dependencies of @jaa/api (a superset of the worker's) + EXTRA_EXTERNALS
#      /app/apps/api/dist             /app/apps/worker/dist             /app/fixtures/dist
#      /app/packages/db/migrations
#    Workspace packages are inlined into the bundles; only what the bundles keep external is installed.
#    EXTRA_EXTERNALS: dependency-free packages that only the fixtures server imports.
#    PGlite (the development and test database engine, 27 MB) is pulled in as an optional peer of drizzle-orm;
#    it is removed together with the links to it: production always talks to PostgreSQL.
ARG EXTRA_EXTERNALS="jose"
# No --offline here: pnpm checks the deployed lockfile against its supply-chain policy, which needs
# registry metadata that `pnpm fetch` does not cache. The tarballs still come from the local store.
RUN pnpm --filter "@jaa/api" --prod deploy /out/api \
 && mkdir -p /out/app/apps/api /out/app/apps/worker /out/app/fixtures /out/app/packages/db \
 && mv /out/api/node_modules /out/app/node_modules \
 && rm -rf /out/app/node_modules/.pnpm/@electric-sql+pglite@* \
 && find /out/app/node_modules -xtype l -delete \
 && for name in $EXTRA_EXTERNALS; do \
      test -e "/out/app/node_modules/$name" || cp -RL "fixtures/node_modules/$name" "/out/app/node_modules/$name"; \
    done \
 && cp -R apps/api/dist /out/app/apps/api/dist \
 && cp -R apps/worker/dist /out/app/apps/worker/dist \
 && cp -R fixtures/dist /out/app/fixtures/dist \
 && cp -R packages/db/migrations /out/app/packages/db/migrations \
 && printf '{"name":"jaa-app","private":true,"type":"module"}\n' > /out/app/package.json \
 && rm -rf /out/api \
 && node deploy/check-externals.mjs /out/app \
      apps/api/dist/main.mjs apps/api/dist/cli.mjs apps/worker/dist/main.mjs \
      apps/worker/dist/cv-child.mjs fixtures/dist/server.mjs

# ---------------------------------------------------------------- runtime
FROM node:${NODE_VERSION}-trixie-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
# Copied as root: the process (uid 1000 "node") can read but not change its own code.
COPY --from=build /out/app/ ./
USER node
ARG GIT_SHA=unknown
ENV GIT_SHA=${GIT_SHA} \
    PORT=8787
LABEL org.opencontainers.image.title="Job Application Assistant (api, worker, fixtures)" \
      org.opencontainers.image.revision="${GIT_SHA}"
EXPOSE 8787
# No HEALTHCHECK here: the three commands need different probes, so Compose defines them per service.
# Exec form + `init: true` in Compose (or `docker run --init`): node receives SIGTERM directly and zombies are reaped.
CMD ["node", "--enable-source-maps", "apps/api/dist/main.mjs"]
