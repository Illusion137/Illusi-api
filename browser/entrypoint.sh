#!/bin/sh
# Xvfb is the headful browser's display. Not xvfb-run: as PID 1 it never sees Xvfb's ready signal and hangs.
set -eu
Xvfb :99 -screen 0 1280x900x24 -nolisten tcp > /dev/null 2>&1 &
export DISPLAY=:99
i=0
until [ -e /tmp/.X11-unix/X99 ] || [ "$i" -ge 50 ]; do i=$((i + 1)); sleep 0.1; done
exec node server.mjs
