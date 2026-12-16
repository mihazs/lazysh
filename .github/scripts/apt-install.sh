#!/bin/sh
# Usage: apt-install.sh [--no-update] [package... | --command command [arg...]] (run as root)
# Install apt packages without letting a stalled mirror hang the job. It writes network
# timeouts and retries for every later apt run, bounds `apt-get update` and
# `apt-get install -y` with `timeout`, and on a failure or timeout switches the hosted
# runner's Azure or regional EC2 mirror (e.g. us-east-2.ec2.archive.ubuntu.com, which the runner's mirror list can name
# and which can trickle at ~150 kB/s without ever tripping the idle timeout) to HTTPS archive.ubuntu.com and tries once more. When that also fails
# (Canonical's hosts can be unresolvable from the runners), it moves every Ubuntu source to the
# HTTPS non-Canonical mirror $LAZYSH_APT_MIRROR (default mirrors.mit.edu, which carries both
# ubuntu and ubuntu-ports) and tries a last time. Signatures are still verified by apt.
# With no packages it only refreshes the package lists; with --no-update and no packages it
# only writes the network configuration. LAZYSH_APT_ROOT relocates /etc/apt for tests.
set -u
etc=${LAZYSH_APT_ROOT:-}/etc/apt
update_seconds=${LAZYSH_APT_UPDATE_SECONDS:-300}
# A healthy install of the largest set (webkit, ~120 MB) takes under a minute; apt keeps downloaded debs, so a retry on another mirror
# resumes instead of restarting. 240 s bounds a degraded mirror's cost where 900 s once cost 15 min per attempt (27.9 min in total).
install_seconds=${LAZYSH_APT_INSTALL_SECONDS:-240}
mirror=${LAZYSH_APT_MIRROR:-mirrors.mit.edu}
stage=0
refresh=1
if [ "${1:-}" = --no-update ]; then refresh=; shift; fi
use_command=
if [ "${1:-}" = --command ]; then
  use_command=1
  shift
  [ "$#" -gt 0 ] || exit 2
fi

mkdir -p "$etc/apt.conf.d"
printf '%s\n' 'Acquire::http::Timeout "30";' 'Acquire::https::Timeout "30";' \
  'Acquire::ftp::Timeout "30";' 'Acquire::Retries "5";' > "$etc/apt.conf.d/99lazysh-bounded-network"

bounded() { seconds=$1; shift; timeout --kill-after=30 "$seconds" "$@"; }
update() { bounded "$update_seconds" apt-get update; }
install() {
  if [ -n "$use_command" ]; then bounded "$install_seconds" "$@"
  else bounded "$install_seconds" apt-get install -y "$@"
  fi
}

# Without release metadata APT reports configured targets, even without a downloaded index.
count_package_indexes() {
  if ! targets=$(bounded 5 apt-get indextargets "$@" --format '$(FILENAME)' 'Created-By: Packages' 2>/dev/null); then
    printf '%s\n' unknown
    return
  fi
  count=0
  while IFS= read -r target; do
    if [ -n "$target" ] && { [ "$#" -gt 0 ] || { [ -f "$target" ] && [ -s "$target" ]; }; }; then
      count=$((count + 1))
    fi
  done <<EOF
$targets
EOF
  printf '%s\n' "$count"
}

fail_with_index_counts() {
  printf '::warning::APT package indexes: configured=%s cached=%s\n' \
    "$(count_package_indexes --no-release-info)" "$(count_package_indexes)"
  exit "$1"
}

# Both the one-line (jammy) and deb822 (noble) source formats, and the runner mirror list.
# Each call moves one step down the mirror list; it fails once the list is exhausted.
fallback() {
  what=$1; stage=$((stage + 1))
  case $stage in
    1) host=archive.ubuntu.com; set -- -e 's#(azure|[a-z0-9-]+\.ec2)\.archive\.ubuntu\.com#archive.ubuntu.com#g' -e 's#http://archive\.ubuntu\.com/#https://archive.ubuntu.com/#g' ;;
    2) host=$mirror; set -- -e "s#https?://(azure\.archive|archive|security)\.ubuntu\.com/ubuntu/?#https://$mirror/ubuntu/#g" -e "s#https?://ports\.ubuntu\.com/ubuntu-ports/?#https://$mirror/ubuntu-ports/#g" ;;
    *) return 1 ;;
  esac
  printf '::warning::%s failed or timed out; retrying against %s\n' "$what" "$host"
  for file in "$etc/sources.list" "$etc/apt-mirrors.txt" "$etc"/sources.list.d/*.list "$etc"/sources.list.d/*.sources; do
    if [ -f "$file" ]; then sed -i -E "$@" "$file" || return; fi
  done
}

if [ -n "$refresh" ]; then
  # The runner's Microsoft feed is unrelated to these Ubuntu dependencies and can block apt update.
  for file in "$etc/sources.list.d/microsoft-prod.list" "$etc/sources.list.d/microsoft-prod.sources"; do
    [ ! -f "$file" ] || mv "$file" "$file.disabled" || exit
  done
  until update; do rc=$?; fallback 'apt-get update' || fail_with_index_counts "$rc"; done
fi
[ "$#" -gt 0 ] || exit 0
install "$@" && exit 0
rc=$?
while fallback 'apt-get install'; do
  update && bounded "$install_seconds" dpkg --configure -a || exit
  install "$@" && exit 0
  rc=$?
done
fail_with_index_counts "$rc"
