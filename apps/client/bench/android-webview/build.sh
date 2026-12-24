#!/bin/sh
# Builds webviewbench.apk, the host of the benchmark page in the Android System WebView. Usage: build.sh <sdk> <jdk> <out.apk>
# LAZYSH_WEBVIEW_PACKAGE builds it under another application id (bench/waydroid-webview-check.ts: each build has a new key).
HERE=$(dirname "$0")
NETWORK=1 exec "$HERE/../android-apk.sh" "$HERE" "${LAZYSH_WEBVIEW_PACKAGE:-app.lazysh.webviewbench}" app.lazysh.webviewbench.WebActivity "$@"
