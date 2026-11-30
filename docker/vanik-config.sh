#!/bin/sh
# Writes config.js from the environment at container start. With no SARVAM_API_KEY the app
# still starts and works: offline rules for understanding, the browser's own speech for voice.
# Note: a key set here is visible to anyone who opens this server. Use it only on your own
# machine; never on a public deployment.
set -eu
KEY="${SARVAM_API_KEY:-}"
case "$KEY" in *[!A-Za-z0-9_-]*) echo "SARVAM_API_KEY has unexpected characters; ignoring it" >&2; KEY="";; esac
printf 'window.VANIK_CONFIG = { sarvamKey: "%s" };\n' "$KEY" > /usr/share/nginx/html/config.js
