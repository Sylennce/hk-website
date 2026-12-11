#!/bin/bash
# Download one mockup submission's files into a folder, e.g. for Portfolio Sites/sites/<slug>/source/.
# Usage: bin/pull-mockup.sh '<files link from the "Mockup material" email>' <dir>
# The link is private (it carries the k= key): don't paste it anywhere public.
set -euo pipefail
link=${1:?usage: pull-mockup.sh <files-link> <dir>}
dir=${2:?usage: pull-mockup.sh <files-link> <dir>}
case "$link" in
  https://harrisonkeen.tech/mockup/files/*|http://127.0.0.1:*/mockup/files/*|http://localhost:*/mockup/files/*) ;;
  *) echo "not a mockup files link: $link" >&2; exit 2 ;;
esac
origin=$(printf '%s' "$link" | sed -E 's#^(https?://[^/]+)/.*#\1#')
mkdir -p "$dir"
page=$(curl -fsS "$link") || { echo "files page didn't load (expired after 90 days, or a bad link)" >&2; exit 1; }
# Each file's download link: /mockup/files/<sid>/<n>?k=<key>
hrefs=$(printf '%s' "$page" | grep -oE 'href="/mockup/files/[A-Za-z0-9_-]+/[0-9]+\?k=[A-Za-z0-9_%-]+"' | sed -E 's/^href="//; s/"$//' | sort -u)
[ -n "$hrefs" ] || { echo "no files in that submission" >&2; exit 0; }
n=0
cd "$dir"
while IFS= read -r h; do
  curl -fsS -OJ "$origin$h" && n=$((n + 1))
done <<< "$hrefs"
echo "downloaded $n file(s) to $dir"
