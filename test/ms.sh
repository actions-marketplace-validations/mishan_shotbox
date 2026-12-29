#!/bin/sh
# Milliseconds since boot, for how long something took: date's clock may be
# set meanwhile.
exec awk '{ printf "%.0f\n", $1 * 1000 }' /proc/uptime
