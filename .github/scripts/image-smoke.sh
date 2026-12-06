#!/usr/bin/env bash
# Checks a freshly built application image without starting the stack:
#   image-smoke.sh <image reference> <expected commit sha>
# It must run as a non-root user, contain the four bundles and the migrations, carry the commit id, and
# resolve the packages the bundles keep external.
set -euo pipefail
image="${1:?usage: image-smoke.sh <image> <sha>}"
sha="${2:?usage: image-smoke.sh <image> <sha>}"

run() {
  docker run --rm --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges "$image" "$@"
}

uid="$(run id -u)"
if [ "$uid" = "0" ]; then
  echo "the image runs as root" >&2
  exit 1
fi
echo "runs as uid $uid"

run sh -c '
  set -e
  for f in apps/api/dist/main.mjs apps/api/dist/cli.mjs apps/worker/dist/main.mjs \
           apps/worker/dist/cv-child.mjs fixtures/dist/server.mjs; do
    test -s "$f" || { echo "missing: $f" >&2; exit 1; }
  done
  test -d packages/db/migrations || { echo "missing: packages/db/migrations" >&2; exit 1; }
  ls packages/db/migrations | grep -q . || { echo "packages/db/migrations is empty" >&2; exit 1; }
  test ! -w apps/api/dist/main.mjs || { echo "the code is writable by the runtime user" >&2; exit 1; }
'
echo "bundles and migrations are present and read-only"

got="$(run node -p 'process.env.GIT_SHA')"
if [ "$got" != "$sha" ]; then
  echo "GIT_SHA in the image is '$got', expected '$sha'" >&2
  exit 1
fi

run node --input-type=module -e '
  const names = ["fastify", "pg", "drizzle-orm", "pino", "zod", "jose", "pdfjs-dist/package.json"];
  for (const name of names) {
    import.meta.resolve(name);
  }
  console.log(`node ${process.version}; external packages resolve: ${names.join(", ")}`);
'
