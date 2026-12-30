#!/usr/bin/env bash
set -euo pipefail

tag="${1:?Expected release tag}"
commit="${2:?Expected release commit}"
asset_dir="${3:?Expected release asset directory}"
repo="${REPO:?Expected GitHub repository}"
version_pattern='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'

[[ "$tag" =~ $version_pattern && "$commit" =~ ^[0-9a-f]{40}$ ]]
test "$repo" = AllenDEricDAlexander/SmartReader

verify_remote_tag() {
  local object type sha
  object=$(gh api "repos/$repo/git/ref/tags/$tag")
  type=$(jq -er '.object.type' <<< "$object")
  sha=$(jq -er '.object.sha' <<< "$object")
  # Follow annotated tags until the actual commit is resolved.
  for ((depth = 0; depth < 10; depth++)); do
    [[ "$sha" =~ ^[0-9a-f]{40}$ ]]
    case "$type" in
      commit) test "$sha" = "$commit"; return ;;
      tag)
        object=$(gh api "repos/$repo/git/tags/$sha")
        type=$(jq -er '.object.type' <<< "$object")
        sha=$(jq -er '.object.sha' <<< "$object")
        ;;
      *) echo 'Release tag does not point to a commit' >&2; return 1 ;;
    esac
  done
  echo 'Release tag annotation chain is too deep' >&2
  return 1
}

verify_forward_version() {
  local published published_tag newest
  published=$(gh api --paginate "repos/$repo/releases?per_page=100" \
    --jq '.[] | select(.draft == false and .prerelease == false) | .tag_name')
  while IFS= read -r published_tag; do
    if [[ "$published_tag" =~ $version_pattern ]]; then
      newest=$(printf '%s\n%s\n' "$tag" "$published_tag" | LC_ALL=C sort -V | tail -n 1)
      if [[ "$newest" != "$tag" ]]; then
        echo 'Release version is older than an existing published version' >&2
        return 1
      fi
    fi
  done <<< "$published"
}

verify_remote_tag
verify_forward_version
existing_tags=$(gh api --paginate "repos/$repo/releases?per_page=100" --jq '.[].tag_name')
if grep -Fxq "$tag" <<< "$existing_tags"; then
  echo 'This tag already has a GitHub Release or draft. Existing releases are immutable to this workflow.' >&2
  exit 1
fi

prefix="$asset_dir/SmartReader_$tag"
files=(
  "${prefix}_aarch64.dmg"
  "${prefix}_x86_64.dmg"
  "${prefix}_aarch64.app.tar.gz"
  "${prefix}_x86_64.app.tar.gz"
  "${prefix}_windows_x64-setup.exe"
  "${prefix}_linux_amd64.deb"
  "${prefix}_linux_x86_64.rpm"
  "$asset_dir/SHA256SUMS"
  "$asset_dir/latest.json"
)
for file in "${files[@]}"; do
  test -f "$file"
  test -s "$file"
  test ! -L "$file"
done
(cd "$asset_dir" && sha256sum -c SHA256SUMS)

# Upload the entire release as a draft. A failed upload leaves a draft invisible
# to updater clients. Only publish after all uploaded assets have been verified.
gh release create "$tag" "${files[@]}" \
  --repo "$repo" --verify-tag --draft --title "SmartReader $tag" --notes-file RELEASE_NOTES.md

release=$(gh release view "$tag" --repo "$repo" --json databaseId,isDraft,tagName)
release_id=$(jq -er --arg tag "$tag" 'select(.isDraft and .tagName == $tag) | .databaseId' <<< "$release")
[[ "$release_id" =~ ^[0-9]+$ ]]
remote_assets=$(gh api "repos/$repo/releases/$release_id/assets")
test "$(jq -er 'length' <<< "$remote_assets")" = "${#files[@]}"

for file in "${files[@]}"; do
  name=$(basename "$file")
  digest="sha256:$(sha256sum "$file" | awk '{print $1}')"
  size=$(wc -c < "$file" | tr -d '[:space:]')
  if ! jq -e --arg name "$name" --arg digest "$digest" --argjson size "$size" \
      'any(.[]; .name == $name and .digest == $digest and .size == $size and .state == "uploaded")' \
      <<< "$remote_assets" >/dev/null; then
    echo "Uploaded asset digest or size does not match: $name" >&2
    exit 1
  fi
done

verify_remote_tag
verify_forward_version
gh release edit "$tag" --repo "$repo" --verify-tag --draft=false --latest
