#!/usr/bin/env bash
# dco-check.sh <base> <head>: every non-merge commit in base..head must carry a
# "Signed-off-by: Name <email>" line whose email matches the commit author's email
# (Developer Certificate of Origin, https://developercertificate.org).
# Commits authored by bots (author name ending in "[bot]") are exempt.
set -euo pipefail
base=$1 head=$2
fail=0 checked=0
for sha in $(git rev-list --no-merges "$base..$head"); do
  name=$(git log -1 --format=%an "$sha")
  email=$(git log -1 --format=%ae "$sha" | tr '[:upper:]' '[:lower:]')
  subject=$(git log -1 --format=%s "$sha")
  if [[ "$name" == *"[bot]" ]]; then
    echo "skip   ${sha:0:12} $subject (bot author $name)"
    continue
  fi
  checked=$((checked + 1))
  signoffs=$(git log -1 --format=%B "$sha" | sed -n 's/^Signed-off-by: .*<\(.*\)>[[:space:]]*$/\1/p' | tr '[:upper:]' '[:lower:]')
  if grep -qxF "$email" <<<"$signoffs"; then
    echo "ok     ${sha:0:12} $subject"
  else
    echo "MISSING sign-off for <$email> on ${sha:0:12} $subject"
    fail=1
  fi
done
if [[ $fail -ne 0 ]]; then
  echo
  echo "Some commits are not signed off. Sign off with 'git commit -s' (amend: 'git commit --amend -s --no-edit',"
  echo "several commits: 'git rebase --signoff origin/main'), then push. See CONTRIBUTING.md#developer-certificate-of-origin-dco."
  exit 1
fi
echo "DCO: $checked commit(s) signed off."
