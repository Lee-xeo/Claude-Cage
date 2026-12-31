#!/bin/sh
set -eu

check_only=0
if [ "${1:-}" = "--check" ]; then
  check_only=1
  shift
fi

if [ "$check_only" -eq 0 ]; then
  if [ -x /usr/local/libexec/drop-fs-cache ]; then
    sudo -n /usr/local/libexec/drop-fs-cache
  else
    echo 2 | sudo -n tee /proc/sys/vm/drop_caches >/dev/null
  fi
fi

status=0
checked=0
stale=""

if [ "$#" -gt 0 ]; then
  for target in "$@"; do
    checked=$((checked + 1))
    if ! mountpoint -q "$target" || ! stat "$target" >/dev/null 2>&1; then
      stale="${stale:+$stale,}$target"
      status=1
    fi
  done
else
  while read -r _ mount_point fs_type _; do
    case "$fs_type" in
      fuse.sshfs)
        decoded=$(printf '%b' "$mount_point")
        checked=$((checked + 1))
        if ! stat "$decoded" >/dev/null 2>&1; then
          stale="${stale:+$stale,}$decoded"
          status=1
        fi
        ;;
    esac
  done < /proc/mounts
fi

if [ "$status" -eq 0 ]; then
  printf '{"ok":true,"checked":%d,"stale":[]}\n' "$checked"
else
  printf '{"ok":false,"checked":%d,"stale":"%s"}\n' "$checked" "$stale" >&2
fi
exit "$status"
