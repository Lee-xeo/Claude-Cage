#!/bin/sh
set -eu

browser_lang="en-US"
if [ -r /etc/workbench/browser.env ]; then
  # shellcheck disable=SC1091
  . /etc/workbench/browser.env
  if [ -n "${BROWSER_LANG:-}" ]; then
    browser_lang="$BROWSER_LANG"
  fi
fi

profile_dir="${XDG_CONFIG_HOME:-$HOME/.config}/google-chrome"
if [ -x /usr/local/libexec/chrome-managed-policy ]; then
  /usr/local/libexec/chrome-managed-policy --lang "$browser_lang" --sanitize-profile "$profile_dir" || true
fi

program=$1
shift
exec "$program" \
  --lang="$browser_lang" \
  --force-webrtc-ip-handling-policy=disable_non_proxied_udp \
  --no-default-browser-check \
  "$@"
