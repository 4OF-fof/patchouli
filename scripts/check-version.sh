#!/usr/bin/env bash
# master へ入れる変更で、版（core/Cargo.toml の [workspace.package] の version）が上がっているかを確かめる。
# 使い方: scripts/check-version.sh <比べる先の ref>（例: origin/master）
set -euo pipefail

base="${1:?比べる先の ref を渡す}"
git rev-parse -q --verify "$base^{commit}" >/dev/null || {
  echo "ref がない: $base" >&2
  exit 1
}
semver='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$'

new="$(node scripts/version.mjs)"
# 版をここに持つ前の ref には、読めるものがない
old="$(node scripts/version.mjs "$base" 2>/dev/null || echo '0.0.0')"

if ! [[ "$new" =~ $semver ]]; then
  echo "版が X.Y.Z か X.Y.Z-プレリリースの形ではない: '$new'" >&2
  exit 1
fi
if [[ "$new" == "$old" ]] || [[ "$(printf '%s\n%s\n' "$old" "$new" | sort -V | tail -n1)" != "$new" ]]; then
  echo "core/Cargo.toml の版を $old より上げる（今は $new）" >&2
  exit 1
fi
if git rev-parse -q --verify "refs/tags/v$new" >/dev/null; then
  echo "タグ v$new はもうある" >&2
  exit 1
fi
echo "v$old → v$new"
