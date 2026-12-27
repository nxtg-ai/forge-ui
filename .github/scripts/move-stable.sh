#!/usr/bin/env bash
# Move the branch `stable` to the commit of a public, full release. `git clone --branch stable` is the
# install line that names no version (GoPMO 1.18.7.7.16).
# Usage: move-stable.sh <version> [branch]   needs: a clone with the tags, gh, the right to push.
# It only goes forward. An older release leaves the branch where it is; that is no fault. Everything
# else that does not fit ends with 1 and moves nothing: the release itself is not touched.
set -euo pipefail
VERSION="${1:?usage: move-stable.sh <version> [branch]}"
BRANCH="${2:-stable}"
REPO="${GITHUB_REPOSITORY:-nxtg-ai/forge-ui}"
TAG="v$VERSION"
stop() { echo "::error::$BRANCH was not moved: $1"; exit 1; }

[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || stop "$VERSION is not the version of a full release"
state=$(gh api "repos/$REPO/releases/tags/$TAG" --jq '"draft=\(.draft) prerelease=\(.prerelease)"') || stop "there is no public release $TAG"
[ "$state" = "draft=false prerelease=false" ] || stop "$TAG is not a public full release ($state)"

git fetch --quiet origin "refs/tags/$TAG" || stop "the tag $TAG could not be fetched"
new=$(git rev-parse --verify --quiet 'FETCH_HEAD^{commit}') || stop "the tag $TAG has no commit"
old=$(git ls-remote origin "refs/heads/$BRANCH" | cut -f1) || stop "the branch could not be read"
if [ -n "$old" ]; then
  [ "$old" != "$new" ] || { echo "$BRANCH is already at $TAG ($new)"; exit 0; }
  git fetch --quiet origin "refs/heads/$BRANCH" || stop "the branch could not be fetched"
  if git merge-base --is-ancestor "$new" "$old"; then echo "$BRANCH stays at $old: $TAG is older"; exit 0; fi
  git merge-base --is-ancestor "$old" "$new" || stop "$TAG ($new) does not come after $old"
fi
# No force: when somebody moved the branch meanwhile, git refuses. GitHub also refuses the job's token
# when a workflow file of the release is on no branch any more, because main changed it meanwhile.
git push --quiet origin "$new:refs/heads/$BRANCH" ||
  stop "git refused the push (reason above). $TAG is released. A maintainer can move it: git push origin $new:refs/heads/$BRANCH"
[ "$(git ls-remote origin "refs/heads/$BRANCH" | cut -f1)" = "$new" ] || stop "it is not at $new after the push"
echo "$BRANCH is at $TAG ($new)"
