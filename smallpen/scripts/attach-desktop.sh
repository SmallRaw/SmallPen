#!/usr/bin/env bash
# Run in the artifact directory after this platform passed its smoke test.
set -euo pipefail
fail() {
  echo "::error::$1" >&2
  exit 1
}
case "$PLATFORM" in
  macOS) file=SmallPen-macOS-arm64-unsigned.zip ;;
  Windows) file=SmallPen-Windows-x64.zip ;;
  *) exit 2 ;;
esac
tag="v$VERSION"
api="repos/$GH_REPO"
[[ "$(tr -d '\r\n' < SOURCE_COMMIT)" == "$GITHUB_SHA" ]] || fail "Unexpected source commit"
[[ "$(gh api "$api/commits/refs/tags/$tag" --jq .sha)" == "$GITHUB_SHA" ]] || fail "Release tag points to another commit"
hash=$(sha256sum "$file" | cut -d' ' -f1)
[[ "$(tr -d '\r' < SHA256SUMS)" == "$hash  $file" ]] || fail "Invalid desktop checksum"

assets() {
  gh api "$api/releases/tags/$tag" | jq -ce 'select(.draft == false) | .assets'
}
existing=$(assets)
has() {
  jq -e --arg name "$1" 'any(.[]; .name == $name and .state == "uploaded")' <<< "$existing" >/dev/null
}

# Rebuilt ZIPs can have different timestamps. Never replace a published ZIP.
# If interrupted after upload, finish metadata from the pinned release asset.
if ! has "$file"; then
  gh release upload "$tag" "$file"
  existing=$(assets)
  jq -e --arg file "$file" --arg digest "sha256:$hash" \
    'any(.[]; .name == $file and .digest == $digest)' <<< "$existing" >/dev/null
fi
asset=$(jq -ce --arg file "$file" '.[] | select(.name == $file and .state == "uploaded")' <<< "$existing")
hash=$(jq -er '.digest | capture("^sha256:(?<hash>[a-f0-9]{64})$").hash' <<< "$asset")
printf '%s  %s\n' "$hash" "$file" > "$file.sha256"
if ! has "$file.sha256"; then gh release upload "$tag" "$file.sha256"; fi

# This is the readiness signal. Upload it last, including on a partial retry.
if [[ "$PLATFORM" == macOS ]] && ! has macos-arm64.json; then
  jq -e --arg version "$VERSION" --arg sha256 "$hash" --arg commit "$GITHUB_SHA" \
    'select(.size > 0) | {version:$version, commit:$commit, file:.name, size:.size, sha256:$sha256}' \
    <<< "$asset" > macos-arm64.json
  gh release upload "$tag" macos-arm64.json
fi
