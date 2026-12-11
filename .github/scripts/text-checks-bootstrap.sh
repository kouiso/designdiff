#!/usr/bin/env bash
set -eu

caller=.github/scripts/text-checks-caller.cjs
workflow=.github/workflows/text-checks.yml

if [ -f "$caller" ]; then
  echo "skip=false" >> "$GITHUB_OUTPUT"
  exit 0
fi
if [ ! -f "$workflow" ]; then
  echo "::notice::既定ブランチに text checks が無い導入PRなので、このworkflow自身の検査だけはマージ後から有効になります"
  echo "skip=true" >> "$GITHUB_OUTPUT"
  exit 0
fi

echo "::error::text checks の workflow は既定ブランチにあるのに caller がありません"
exit 1
