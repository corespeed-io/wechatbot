#!/usr/bin/env bash
# Show what changed in Tencent/openclaw-weixin since the commit recorded in
# docs/protocol.md, limited to the files that define the wire protocol.
#
# Usage: scripts/upstream-diff.sh [<from-ref>] [<to-ref>]
#   from-ref  default: the commit in the "Upstream commit read" row of docs/protocol.md
#   to-ref    default: origin/main
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/.." && pwd)
work=${UPSTREAM_DIR:-"${TMPDIR:-/tmp}/openclaw-weixin"}

if [ -d "$work/.git" ]; then
  git -C "$work" fetch -q --tags origin
else
  git clone -q https://github.com/Tencent/openclaw-weixin.git "$work"
fi

from=${1:-$(sed -n 's/^| Upstream commit read | `\([0-9a-f]*\)`.*/\1/p' "$repo_root/docs/protocol.md")}
to=${2:-origin/main}
if [ -z "$from" ]; then
  echo "No upstream commit found in docs/protocol.md; pass <from-ref>." >&2
  exit 1
fi

paths=(src/api src/auth src/cdn src/messaging/send.ts docs/protocol.md CHANGELOG.md)

echo "== openclaw-weixin $from..$to"
echo "== npm dist-tags:"
npm view @tencent-weixin/openclaw-weixin dist-tags 2>/dev/null || echo "(npm not available)"
echo
echo "== commits touching the protocol"
git -C "$work" log --oneline "$from..$to" -- "${paths[@]}"
echo
echo "== files"
git -C "$work" diff --stat "$from" "$to" -- "${paths[@]}"
echo
echo "Full diff: git -C $work diff $from $to -- ${paths[*]}"
