#!/bin/sh
set -eu
if [ "$#" -ne 0 ]; then
  echo "usage: drop-fs-cache" >&2
  exit 2
fi
printf '2\n' > /proc/sys/vm/drop_caches
