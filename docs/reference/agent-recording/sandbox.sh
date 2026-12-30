# The network-less bubblewrap sandbox a session recorder runs in. A record.sh sources this with $agent, $out, $here (its
# own folder, holding record.py), $binds (the CLI to record) and optionally $setenv and
# $script (another driver it bound, run instead of record.py) set.
# Nothing real is read: the sandbox sees /usr read-only, an empty HOME, no network and no host environment.
for d in /bin /sbin /lib /lib64; do # merged-usr hosts symlink these into /usr
  if [ -L "$d" ]; then binds="$binds --symlink $(readlink "$d") $d"; elif [ -d "$d" ]; then binds="$binds --ro-bind $d $d"; fi
done
# shellcheck disable=SC2086
exec bwrap --unshare-all --die-with-parent --ro-bind /usr /usr $binds --ro-bind /etc/passwd /etc/passwd \
  --ro-bind "$here/record.py" /record.py --ro-bind "$here/../agent-recording/scripted_model.py" /scripted_model.py \
  --bind "$out" /out --proc /proc --dev /dev --tmpfs /tmp --clearenv \
  --setenv PATH /usr/bin:/opt/bin --setenv LANG C.UTF-8 ${setenv:-} python3 "/${script:-record.py}" "$agent"
