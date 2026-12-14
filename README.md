# pi-session-timers

A Pi extension that provides one tool, `timer`, for scheduling a wake inside the
running session.

## Why not a scheduler

The extension it replaces kept alarms in a project-wide state file and ran a
daemon so that a timer could survive a closed session. That is a real feature, and
it is also a real liability: every session in the project read the same state, the
listing filled up with other sessions' timers, and anything still armed could
resume a session that had been closed on purpose. In one eight-day window that
file accumulated 156 timers.

This one is scoped the other way. A timer lives in a `Map` in the process that
created it and is armed with `setTimeout`. Close the session, or restart Pi, and
every pending timer is gone — silently, completely, and without a state file to
clean up later. Nothing is shared between sessions, nothing survives a fork, and
no timer can bring a session back from the dead.

The cost, stated plainly: **a timer cannot outlive the session that set it.** A
watch that must survive a closed session needs a process that outlives it, which
is a different design with different costs.

## Tools

| Action | Arguments | Result |
| --- | --- | --- |
| `set` | `after: "90s"` or `at: "2026-12-13T18:00:00-08:00"`, optional `name` | Timer id, interval, and the clock time it fires |
| `list` | — | Pending timers, soonest first, with time remaining |
| `cancel` | `id` | Removes the timer and reports its name |

Durations accept `ms`, `s`, `m`, `h`, `d` and concatenations such as `1h30m`. The
whole string must parse, so `5 minutes` is refused rather than silently scheduled
as 5 seconds.

`at` requires an explicit offset or `Z`. A local ISO string without one is parsed
in the process's timezone, which is a different instant from the one the reader
assumes; the tool refuses rather than guess.

When a timer fires, the session receives a message naming the timer and what it
was for, and the turn resumes. Timers are `unref`'d, so a pending timer never
keeps a `pi -p` run alive.

## Status display

While anything is pending, the footer shows a summary — `⏱ 2 pending · next 4m` —
and a drawer above the editor lists the three timers that will fire soonest, each
with its name and the time remaining. If more than three are queued, a final row
counts the rest; the footer always reports the true total.

The drawer never shows ids. An id is what `cancel` needs and what `list` returns,
but it is not information a reader wants, and it costs the width the name needs.
Names longer than 18 characters are truncated in the drawer and shown in full in
the tool result and the message that fires.

The countdown is deliberately coarse: seconds below a minute, whole minutes below
an hour, hours and minutes above it. A countdown that printed seconds forever
would redraw a ninety-minute timer 5,400 times to show a number nobody reads, so
the display is only redrawn when its text changes.

## Install

```sh
pi install /path/to/pi-session-timers
```

No configuration, no state directory, no daemon, no environment variables.

## Layout

- `index.ts` — the extension
- `run.mjs` — local harness that loads the extension with a fake `pi` so the tool
  can be exercised without a model: `node run.mjs --wait`,
  `node run.mjs many` for more timers than the drawer shows,
  `node run.mjs bad "5 minutes"`, or `node run.mjs at 2026-12-14T09:00:00Z`
