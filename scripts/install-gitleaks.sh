#!/usr/bin/env bash
# Install a pinned, checksum-verified gitleaks binary (security doc 4.2: gitleaks pre-commit hook).
#
# Usage: scripts/install-gitleaks.sh            installs into ~/.local/bin
#        BIN_DIR=/some/dir scripts/install-gitleaks.sh
#
# To upgrade: change VERSION and every checksum below together, copying them from
# https://github.com/gitleaks/gitleaks/releases/download/v<VERSION>/gitleaks_<VERSION>_checksums.txt,
# and update GITLEAKS_VERSION in .github/workflows/ci.yml to match.
set -euo pipefail

VERSION=8.30.1

# From gitleaks_8.30.1_checksums.txt (that file's own sha256 is
# 061476c21adaf5441516f96f185c1a4706a83cd6329b9b38762271b3d4a52fae).
checksum_for() {
  case "$1" in
    linux_x64) echo 551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;;
    linux_arm64) echo e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080 ;;
    darwin_x64) echo dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709 ;;
    darwin_arm64) echo b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5 ;;
    *) return 1 ;;
  esac
}

if [ -n "${GITLEAKS_VERSION:-}" ] && [ "${GITLEAKS_VERSION}" != "$VERSION" ]; then
  echo "install-gitleaks: GITLEAKS_VERSION=${GITLEAKS_VERSION} but this script pins ${VERSION}." >&2
  echo "Update the version and checksums here and in .github/workflows/ci.yml together." >&2
  exit 1
fi

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) echo "install-gitleaks: unsupported OS $(uname -s); see https://github.com/gitleaks/gitleaks#installing" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) echo "install-gitleaks: unsupported CPU $(uname -m)" >&2; exit 1 ;;
esac

platform="${os}_${arch}"
sha=$(checksum_for "$platform") || { echo "install-gitleaks: no pinned checksum for $platform" >&2; exit 1; }

bin_dir=${BIN_DIR:-"$HOME/.local/bin"}
target="$bin_dir/gitleaks"

if [ -x "$target" ] && [ "$("$target" version 2>/dev/null || true)" = "$VERSION" ]; then
  echo "install-gitleaks: gitleaks $VERSION already installed at $target"
  exit 0
fi

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

archive="gitleaks_${VERSION}_${platform}.tar.gz"
"$here/fetch-verified.sh" \
  "https://github.com/gitleaks/gitleaks/releases/download/v${VERSION}/${archive}" \
  "$sha" "$work/$archive"

mkdir -p "$work/extract" "$bin_dir"
tar -xzf "$work/$archive" -C "$work/extract" gitleaks
install -m 0755 "$work/extract/gitleaks" "$target"
echo "install-gitleaks: installed gitleaks $("$target" version) at $target"

case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *) echo "install-gitleaks: add $bin_dir to your PATH so the pre-commit hook can find gitleaks." ;;
esac
