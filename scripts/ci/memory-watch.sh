#!/bin/bash
# SPDX-License-Identifier: MIT
# Watch a macOS runner's memory while a build runs, and report the most swap it used.
#
# Usage:
#   memory-watch.sh watch <log> [seconds]
#       Every <seconds> (30 by default) until killed, append one line to <log>: the time, swap use
#       (sysctl vm.swapusage), the free memory percentage (memory_pressure) and the swapouts count
#       (vm_stat). Run it in the background; the runner ends it with the job.
#   memory-watch.sh report <log>
#       Print the most swap any line of <log> used, in MB, the number of lines, and the last five.
set -euo pipefail

usage() {
    echo "usage: $0 watch <log> [seconds] | report <log>" >&2
    exit 1
}

sample() {
    local swapouts
    swapouts=$(vm_stat | awk '/Swapouts/ {print $2}')
    echo "$(date -u +%H:%M:%S) $(sysctl -n vm.swapusage) | $(memory_pressure -Q | tail -1) | swapouts ${swapouts%.}"
}

case "${1:-}" in
    watch)
        [[ $# -ge 2 && $# -le 3 ]] || usage
        while :; do
            sample >>"$2"
            sleep "${3:-30}"
        done
        ;;
    report)
        [[ $# -eq 2 ]] || usage
        if [[ ! -s "$2" ]]; then
            echo "No memory samples"
            exit 0
        fi
        peak=$(grep -oE 'used = [0-9.]+M' "$2" | awk '{print $3 + 0}' | sort -n | tail -1)
        echo "Most swap used: ${peak:-0} MB, over $(wc -l <"$2" | tr -d ' ') samples"
        tail -n 5 "$2"
        ;;
    *) usage ;;
esac
