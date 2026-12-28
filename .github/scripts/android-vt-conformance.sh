#!/bin/sh
# Usage: android-vt-conformance.sh build|run <dir>
# The VT conformance corpus (packages/terminal-runtime: conformance.rs, vt_fixtures.rs and fixtures/) against the
# core as built for Android. `build` cross-compiles the two test executables for x86_64 into <dir> beside a copy of
# the fixtures (ZIG and ANDROID_NDK_HOME as for the app's native-terminal build, NDK_HOME for the linker); `run`
# pushes <dir> to the device adb selects (ANDROID_SERIAL) and fails when either executable fails there.
set -eu
dir=$2
case $1 in
  build)
    mkdir -p "$dir"
    # API 24 is the app's minSdkVersion.
    CARGO_TARGET_X86_64_LINUX_ANDROID_LINKER="$NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin/x86_64-linux-android24-clang" \
      cargo test --locked --manifest-path packages/terminal-runtime/Cargo.toml --target x86_64-linux-android \
      --test conformance --test vt_fixtures --no-run --message-format=json-render-diagnostics > "$dir/cargo.json"
    for name in conformance vt_fixtures; do
      cp "$(jq -r --arg name "$name" 'select(.reason == "compiler-artifact" and .target.name == $name) | .executable' "$dir/cargo.json")" "$dir/$name"
    done
    rm "$dir/cargo.json"
    cp -R packages/terminal-runtime/fixtures "$dir/"
    ;;
  run)
    device=/data/local/tmp/lazysh-vt
    adb shell rm -rf "$device"
    adb push "$dir" "$device" > /dev/null
    status=0
    for name in conformance vt_fixtures; do
      adb shell "chmod 755 $device/$name && LAZYSH_VT_FIXTURES=$device/fixtures $device/$name" || status=1
    done
    adb shell rm -rf "$device"
    exit "$status"
    ;;
  *) echo "usage: $0 build|run <dir>" >&2; exit 2 ;;
esac
