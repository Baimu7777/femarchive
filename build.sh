#!/usr/bin/env bash
set -euo pipefail

DART_SASS_VERSION=1.98.0
GO_VERSION=1.26.1
HUGO_VERSION=0.148.1
NODE_VERSION=24.14.0

# Pinned SHA-256 digests of the four toolchain archives below. A download that
# does not match is refused, so a replaced release asset, a tampering proxy or
# a truncated transfer cannot run inside the build. Update these together with
# the versions above, from the vendors' own published checksums.
DART_SASS_SHA256=63340034916b39088e81008e77a93057f88013ea842821babdbb9979751de847
GO_SHA256=031f088e5d955bab8657ede27ad4e3bc5b7c1ba281f05f245bcc304f327c987a
HUGO_SHA256=7059e6037aacd7530482985db89420f22a554138a38b748c887873827a8447d5
NODE_SHA256=41cd79bb7877c81605a9e68ec4c91547774f46a40c67a17e34d7179ef11729df

export TZ=Asia/Kuala_Lumpur
mkdir -p "${HOME}/.local"

# Re-extract verified archives into an empty directory. Cached executables
# never appear on PATH, and old versions cannot leave files in a new build.
tools="$(mktemp -d "${HOME}/.local/library-build.XXXXXXXX")"
trap 'rm -rf -- "$tools"' EXIT

stage() {
  local TIMEFORMAT="[build] $1 %3Rs"
  shift
  time "$@"
}

archive_cache=.vercel/cache/toolchain
for dir in .vercel .vercel/cache "$archive_cache"; do
  if [[ -L "$dir" ]] || ! mkdir -p "$dir"; then
    archive_cache=''
    break
  fi
done

# Verify the copy we will actually extract, including on a warm build.
fetch() {
  local url="$1" file="$2" expected="$3"
  local archive="$tools/$file" cached="$archive_cache/$file-$expected" temporary
  if [[ -n "$archive_cache" && -f "$cached" && ! -L "$cached" ]] &&
     cp "$cached" "$archive" && echo "$expected  $archive" | sha256sum -c - >/dev/null 2>&1; then
    echo "[build] reused $file"
    return
  fi
  rm -f -- "$archive"
  curl -sSL --proto '=https' --tlsv1.2 --fail --max-time 600 -o "$archive" "$url" || return 1
  echo "$expected  $archive" | sha256sum -c - || return 1
  if [[ -n "$archive_cache" && ! -L "$cached" && ! -d "$cached" ]] &&
     temporary="$(mktemp "$archive_cache/.partial.XXXXXXXX")"; then
    if ! cp "$archive" "$temporary" || ! mv -f "$temporary" "$cached"; then
      rm -f -- "$temporary"
    fi
  fi
}

install_tools() {
  # Check independent archives in parallel, then require all four successes
  # before the first extraction. A bare wait would discard child failures.
  local sass_pid go_pid hugo_pid node_pid pid failed=0
  fetch "https://github.com/sass/dart-sass/releases/download/${DART_SASS_VERSION}/dart-sass-${DART_SASS_VERSION}-linux-x64.tar.gz" \
    "dart-sass.tar.gz" "${DART_SASS_SHA256}" &
  sass_pid=$!

  fetch "https://go.dev/dl/go${GO_VERSION}.linux-amd64.tar.gz" "go.tar.gz" "${GO_SHA256}" &
  go_pid=$!

  fetch "https://github.com/gohugoio/hugo/releases/download/v${HUGO_VERSION}/hugo_extended_${HUGO_VERSION}_linux-amd64.tar.gz" \
    "hugo.tar.gz" "${HUGO_SHA256}" &
  hugo_pid=$!

  fetch "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" "node.tar.xz" "${NODE_SHA256}" &
  node_pid=$!
  for pid in "$sass_pid" "$go_pid" "$hugo_pid" "$node_pid"; do
    wait "$pid" || failed=1
  done
  if (( failed )); then return 1; fi

  tar -C "$tools" -xf "$tools/dart-sass.tar.gz"
  tar -C "$tools" -xf "$tools/go.tar.gz"
  mkdir -p "$tools/hugo"
  tar -C "$tools/hugo" -xf "$tools/hugo.tar.gz"
  tar -C "$tools" -xf "$tools/node.tar.xz"
  export PATH="$tools/node-v${NODE_VERSION}-linux-x64/bin:$tools/hugo:$tools/go/bin:$tools/dart-sass:$PATH"
}
stage toolchain install_tools

# Refuse to build two pages under one public number, or a hand-numbered page
# the publishing receiver does not know about yet.
stage slugs node scripts/check-slugs.mjs

# Resolve bare reference URLs before rendering; failures retain their original labels.
stage titles node scripts/link-titles.mjs

# Avoid build differences from minified HTML when localhost is normal but production is not.
stage hugo hugo --gc --cleanDestinationDir --baseURL "${WEBSITE_PUBLIC_ORIGIN:-https://${VERCEL_PROJECT_PRODUCTION_URL:-example.com}}"

# Prepare responsive article previews, shared archive images and the full font.
stage assets node scripts/optimize-deployment.mjs public

stage evidence node scripts/release-evidence.mjs

# Check the final bytes, including generated feeds and static files.
# Only reuse the reviewed image bytes under the matching audit policy.
REVIEWED_IMAGES_SHA256=8901fc065908abb7e23903c62b6d06022da4ad100847065dca9c858f1bb7df81
stage audit node scripts/audit-publication.mjs --directory public --deployment --large-repository --library-hosts --incremental --reviewed-images "${REVIEWED_IMAGES_SHA256}"
