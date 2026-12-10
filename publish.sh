#!/usr/bin/env bash
# Pre-publish guard for the Mizan site.
# Usage: ./publish.sh <build-number>        (DRY=1 ./publish.sh <n>  checks only)
# Refuses to push if any file looks like the build-399 stub or a version stamp is out of step.
set -euo pipefail
N="${1:-}"
[ -n "$N" ] || { echo "usage: ./publish.sh <build-number>" >&2; exit 2; }
fail(){ echo "REFUSED: $*" >&2; exit 1; }

APP_SIZE=$(wc -c < app.js)
[ "$APP_SIZE" -ge 1500000 ] || fail "app.js is only $APP_SIZE bytes - that is the stub, restore the real file first"
node --check app.js || fail "app.js has a syntax error"

MB=$(grep -oE 'MIZAN_BUILD *= *"?[0-9]+' index.html | grep -oE '[0-9]+' | head -1 || true)
[ "$MB" = "$N" ] || fail "index.html MIZAN_BUILD is '${MB:-missing}', expected $N"

SW=$(grep -oE 'SW_VERSION *= *"[0-9]+"' sw.js | grep -oE '[0-9]+' | head -1 || true)
[ "$SW" = "$N" ] || fail "sw.js SW_VERSION is '${SW:-missing}', expected $N"

BAD=$(grep -oE '\?v=[0-9]+' index.html | sort -u | grep -v "?v=$N" || true)
[ -z "$BAD" ] || fail "index.html still carries stale cache stamps: $(echo "$BAD" | tr '\n' ' ')"

STAMPS=$(grep -oE "\?v=$N" index.html | wc -l)
[ "$STAMPS" -ge 5 ] || fail "index.html has only $STAMPS ?v=$N stamps (expected 5 or more)"

[ -z "$(git status --porcelain)" ] || fail "working tree is dirty - commit the changes before publishing"

# build 407: any file named after the build number must be tracked and identical to the committed
# version, so a forgotten file cannot slip through on the version stamps alone.
shift || true
for f in "$@"; do
  git ls-files --error-unmatch "$f" >/dev/null 2>&1 || fail "$f is not tracked by git"
  a=$(git hash-object "$f")
  b=$(git rev-parse "HEAD:$f" 2>/dev/null || true)
  [ "$a" = "$b" ] || fail "$f differs from the committed version"
  echo "in commit: $f $(echo "$a" | cut -c1-12)"
done

echo "checks passed: app.js $APP_SIZE bytes, build $N, SW_VERSION $SW, $STAMPS cache stamps"
if [ "${DRY:-0}" = "1" ]; then echo "dry run: nothing pushed"; exit 0; fi
ORIGIN=$(git config --get remote.origin.url)
SLUG=$(printf '%s' "$ORIGIN" | sed -E 's#^https://github.com/##; s#^ssh://git@github.com/##; s#^git@github.com:##; s#\.git$##')
# 🔑 كل ريبو وليه مفتاحه: MIZAN_SSH_KEY لو اتمرر، وإلا المفتاح حسب اسم الريبو.
case "$SLUG" in
  *mizan-desktop*) DEF_KEY="/downloads/mizan_desktop" ;;
  *pharma*) DEF_KEY="/downloads/mizan_pharma" ;;
  *)        DEF_KEY="/downloads/mizan_web" ;;
esac
KEY="${MIZAN_SSH_KEY:-$DEF_KEY}"
[ -f "$KEY" ] || { echo "REFUSED: no deploy key at $KEY" >&2; exit 1; }
GIT_SSH_COMMAND="ssh -i $KEY -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null" git push "git@github.com:$SLUG.git" main
