#!/bin/sh
# Downloads the pinned Antigravity CLI into the directory $1 and checks it against the publisher's SHA-512
# (manifests under https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/).
# The binary is $1/antigravity.
set -eu
version=1.6.4-4620199824064512
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    archive=linux-x64/cli_linux_x64.tar.gz
    sha512=ec5844c3130cd78b9ccdb10ec9bf6f6ec960933b4cc3efe7c23c6a80b4635591d2a4b3cc9d8e25c5afe0b60adddca3452cbea67112bade42f09240ad5e1d3272 ;;
  Darwin-arm64)
    archive=darwin-arm/cli_mac_arm64.tar.gz
    sha512=e250fdfbb7203499e66f1516668378a42695ce4500808cfc2bed571579c0f567d66fd7918c60782021685642cf4ac1ccb371f8785e5b3c69b6ea97b6b43c31e9 ;;
  *) echo "no pinned Antigravity CLI for $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac
mkdir -p "$1"
curl -fsSL --retry 3 "https://storage.googleapis.com/antigravity-public/antigravity-cli/$version/$archive" -o "$1/antigravity.tar.gz"
echo "$sha512  $1/antigravity.tar.gz" | shasum -a 512 -c -
tar -xzf "$1/antigravity.tar.gz" -C "$1" antigravity
rm "$1/antigravity.tar.gz"
