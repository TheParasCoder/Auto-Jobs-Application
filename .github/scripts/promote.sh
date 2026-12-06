#!/usr/bin/env bash
# Fast-forwards the branch `production` to the commit that just passed CI. The server polls that branch.
# Never forces: a push that is not a fast-forward is refused here and by GitHub.
set -euo pipefail
: "${GITHUB_SHA:?}"
target="${PROMOTE_BRANCH:-production}"

if git fetch --no-tags origin "+refs/heads/$target:refs/remotes/origin/$target" 2>/dev/null; then
  if git merge-base --is-ancestor "$GITHUB_SHA" "refs/remotes/origin/$target"; then
    echo "$target already contains $GITHUB_SHA - nothing to do"
    exit 0
  fi
  if ! git merge-base --is-ancestor "refs/remotes/origin/$target" "$GITHUB_SHA"; then
    echo "$target is not an ancestor of $GITHUB_SHA - refusing an update that is not a fast-forward" >&2
    exit 1
  fi
else
  echo "branch $target does not exist yet - creating it"
fi

git push origin "$GITHUB_SHA:refs/heads/$target"
echo "$target now points to $GITHUB_SHA"
