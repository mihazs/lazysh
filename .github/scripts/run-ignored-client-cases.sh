#!/usr/bin/env bash
# Runs ignored cases of the client one by one: run-ignored-client-cases.sh MODULE_PATH CASE...
# Every case runs and each failure is named; a case that is not listed (renamed, or not ignored) fails too, so the step cannot
# pass with nothing run.
set -u
module=$1
shift
failed=0
for case_name in "$@"; do
  case_path=$module::$case_name
  cargo test --manifest-path apps/client/src-tauri/Cargo.toml --locked --lib "$case_path" -- --list --ignored --exact | grep -Fx -- "$case_path: test" || { echo "::error::$case_name is not an ignored case of the client"; failed=1; continue; }
  cargo test --manifest-path apps/client/src-tauri/Cargo.toml --locked --lib "$case_path" -- --ignored --exact || { echo "::error::$case_name failed"; failed=1; }
done
exit $failed
