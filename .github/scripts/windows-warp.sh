#!/bin/sh
# Put a pinned Microsoft.Direct3D.WARP beside the renderer's test binaries, which then load it instead of
# the runner's: that one crashes (0xc0000005 inside d3d10warp.dll) when tests draw in parallel (#2476).
set -eu

deps=$1
sha=700769c2beeea43561f0a0e4337532fbd712be37db8a005ab72f17823f34f3f5
archive="${RUNNER_TEMP:?}/warp-1.0.23.zip"
sh "$(dirname "$0")/pinned-download.sh" "$sha" "$archive" --fail --silent --show-error --location --proto '=https' --tlsv1.2 --connect-timeout 20 --max-time 120 https://api.nuget.org/v3-flatcontainer/microsoft.direct3d.warp/1.0.23/microsoft.direct3d.warp.1.0.23.nupkg
printf '%s  %s\n' "$sha" "$archive" | sha256sum --check --strict
pwsh -NoProfile -Command "Expand-Archive -Force -LiteralPath '$archive' -DestinationPath '$archive.d'"
mkdir -p "$deps"
cp "$archive.d/build/native/bin/x64/d3d10warp.dll" "$deps/"
