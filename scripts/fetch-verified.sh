#!/usr/bin/env bash
# Download a file over HTTPS and refuse to keep it unless its SHA-256 matches the pinned value.
# Used by CI and by scripts/install-gitleaks.sh (security doc 5.4: supply chain).
#
# Usage: scripts/fetch-verified.sh <https-url> <sha256-hex> <output-path>
set -euo pipefail

if [ "$#" -ne 3 ]; then
  echo "usage: $0 <https-url> <sha256-hex> <output-path>" >&2
  exit 2
fi

url=$1
expected=$2
out=$3

case "$url" in
  https://*) ;;
  *) echo "fetch-verified: refusing non-HTTPS URL: $url" >&2; exit 2 ;;
esac

if ! [[ "$expected" =~ ^[0-9a-f]{64}$ ]]; then
  echo "fetch-verified: expected checksum must be 64 lowercase hex characters" >&2
  exit 2
fi

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

mkdir -p "$(dirname "$out")"
tmp=$(mktemp "${out}.partial.XXXXXX")
trap 'rm -f "$tmp"' EXIT

curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location \
  --retry 3 --retry-delay 2 --output "$tmp" "$url"

actual=$(sha256_of "$tmp")
if [ "$actual" != "$expected" ]; then
  echo "fetch-verified: checksum mismatch for $url" >&2
  echo "  expected $expected" >&2
  echo "  actual   $actual" >&2
  exit 1
fi

mv "$tmp" "$out"
trap - EXIT
echo "fetch-verified: $out (sha256 $actual)"
