#!/bin/bash
# Runs the CPU part of telemetry-agent.sh against made-up /proc files and checks
# that it reports the average since the last run. Contacts nothing.
#   bash scripts/test-telemetry-cpu.sh
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
AGENT="$HERE/telemetry-agent.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
PASS=0; FAIL=0
same() { if [ "$2" = "$3" ]; then PASS=$((PASS+1)); echo "pass  $1"; else FAIL=$((FAIL+1)); echo "FAIL  $1: got \"$2\", expected \"$3\""; fi; }

awk 'index($0,"# CPU: the AVERAGE since"){on=1} on&&index($0,"RAM_TOTAL=$(free"){exit} on{print}' "$AGENT" > "$T/block.sh"
same "the CPU part is found in the agent" "$(grep -c '^    CPU_NOW=' "$T/block.sh")" 1

# stat <user> <nice> <system> <idle> <iowait> <irq> <softirq> <steal> <guest>
stat() { echo "cpu  $* 0"; echo "cpu0 1 1 1 1 1 1 1 1 1 1"; }
# run <block> <seconds up>: reads $T/stat; while it waits, $T/stat2 (if any) takes over.
run() {
    echo "$2.55 99.00" > "$T/uptime"
    env FLEET_CPU_STAT="$T/stat" FLEET_CPU_UPTIME="$T/uptime" FLEET_CPU_STATE="$T/state" FLEET_CPU_WAIT=7 T="$T" \
        bash -c 'sleep() { echo "$1" > "$T/slept"; [ -f "$T/stat2" ] && mv "$T/stat2" "$T/stat"; }; . "$0"; printf "%s" "$CPU_USAGE"' "$1" 2>"$T/err"
}
fresh() { rm -f "$T/state" "$T/slept" "$T/stat2"; }
slept() { [ -f "$T/slept" ] && cat "$T/slept" || echo no; }

suite() {  # $1 = the block to test
    fresh
    # First run: nothing saved, so it measures for a short while.
    stat 1000 0 1000 98000 0 0 0 0 0 > "$T/stat"; stat 1200 0 1000 98800 0 0 0 0 0 > "$T/stat2"
    same "first run: a short measurement" "$(run "$1" 1000)" 20.00
    same "first run: it waited" "$(slept)" 7
    same "first run: saves the counters from its start" "$(cat "$T/state" 2>/dev/null)" "1000 100000 98000"
    # Ten minutes later: 120000 ticks on 2 cores, 7200 of them busy = 6%.
    rm -f "$T/slept"; stat 5000 100 4000 210800 50 25 25 0 0 > "$T/stat"
    same "ten minutes later: the average of the whole time" "$(run "$1" 1600)" 6.00
    same "ten minutes later: no waiting" "$(slept)" no
    same "ten minutes later: saves the new counters" "$(cat "$T/state")" "1600 220000 210800"
    # By hand, 5 seconds after cron: measured on its own, saved counters kept.
    stat 5000 100 4000 211800 50 25 25 0 0 > "$T/stat"; stat 5500 100 4000 212300 50 25 25 0 0 > "$T/stat2"
    same "run by hand: a short measurement" "$(run "$1" 1605)" 50.00
    same "run by hand: the saved counters stay" "$(cat "$T/state")" "1600 220000 210800"
    # Next cron run still covers its ten minutes. Waiting on disk and stolen time count as busy; guest is not counted twice.
    rm -f "$T/slept"; stat 6000 100 5000 318800 5050 25 25 5000 1000 > "$T/stat"
    same "next run: full ten minutes, disk wait and stolen time busy, guest once" "$(run "$1" 2200)" 10.00
    same "next run: no waiting" "$(slept)" no
    # The agent was off for an hour.
    stat 9000 100 5000 900000 5050 25 25 5000 0 > "$T/stat"; stat 9100 100 5000 900900 5050 25 25 5000 0 > "$T/stat2"
    same "after an hour off: not the hour's average" "$(run "$1" 5800)" 10.00
    same "after an hour off: starts again from now" "$(cut -d' ' -f1 "$T/state")" 5800
    # Counters went back (a reboot that kept the file).
    stat 10 0 10 980 0 0 0 0 0 > "$T/stat"; stat 60 0 10 1430 0 0 0 0 0 > "$T/stat2"
    same "after a reboot: a short measurement" "$(run "$1" 100)" 10.00
    # A damaged file must not end up in the report.
    echo 'x $(touch '"$T"'/ran) "' > "$T/state"; stat 10 0 10 980 0 0 0 0 0 > "$T/stat"; stat 60 0 10 1430 0 0 0 0 0 > "$T/stat2"
    same "damaged saved file: ignored" "$(run "$1" 700)" 10.00
    same "damaged saved file: replaced" "$(cat "$T/state")" "700 1000 980"
    same "damaged saved file: never run" "$([ -e "$T/ran" ] && echo ran || echo no)" no
    # Counters that do not move: still a number, or the whole report is lost.
    fresh; same "counters that stand still: 0, not empty" "$(run "$1" 700)" 0
}
suite "$T/block.sh"

# Controls: each broken copy must fail at least one check above.
CAUGHT=0; BROKEN=0
breakit() {
    BROKEN=$((BROKEN+1)); sed "$2" "$T/block.sh" > "$T/broken.sh"
    cmp -s "$T/block.sh" "$T/broken.sh" && { echo "FAIL  control \"$1\" changed nothing"; return; }
    if ( PASS=0; FAIL=0; suite "$T/broken.sh" >/dev/null 2>&1; [ "$FAIL" -gt 0 ] ); then CAUGHT=$((CAUGHT+1)); else echo "FAIL  control missed: $1"; fi
}
breakit "always a snapshot, as it used to be" 's/-le 1800/-le 0/'
breakit "a run by hand counts as ten minutes"  's/-ge 60 \] \&\&/-ge 0 ] \&\&/'
breakit "a run by hand overwrites the file"    's/|| \[ "$CPU_AGE" -ge 60 \]/|| true/'
breakit "a long gap is averaged"               's/-le 1800/-le 99999/'
breakit "guest time is counted twice"          's/i<=9/i<=10/'
breakit "disk wait counts as idle"             's/t, \$5; exit/t, $5+$6; exit/'
breakit "the saved file is not checked"        's/ || CPU_LAST=""//'
breakit "the counters are never saved"         's/ && mv -f .*)/)/'
breakit "no fallback number"                   's/:-0}$/}/'
echo "$PASS passed, $FAIL failed"
echo "$BROKEN broken copies: $CAUGHT caught, $((BROKEN-CAUGHT)) missed"
[ "$FAIL" = 0 ] && [ "$CAUGHT" = "$BROKEN" ]
