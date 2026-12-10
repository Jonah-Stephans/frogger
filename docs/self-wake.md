# Can the mod wake its own session? (Frogger 1, dotfiles#104)

Ticket 3's design depends on this. The trigger is `/frogger-wake-test [seconds] [send]` in `hooks/register.ts`: the
command arms `$.clock.after`, the session goes idle, and when the timer fires the mod calls `$.prompt.submit` (or,
with `send`, `$.session.send` to its own session id). It counts as working when the idle session starts a new turn
with no one typing. Ticket 3 replaced the trigger with the real wake; `git show 4eec3ea:hooks/register.ts` has it.

## Terminal CLI (Herdr; covers Ghostty and any other terminal)

Claude Code 2.1.325, macOS, a session started in a Herdr terminal with `claude '/frogger-wake-test 60'`.

- **`$.prompt.submit` works.** 2026-12-09: armed at 19:43:49Z, the submit fired at 19:44:49Z, the turn started on
  its own and the model answered "woke". The debug log shows the mod loaded with no errors
  (`hooks module frogger@frogger loaded ... events: session.start,command.run`).
- **A 30-minute idle works too.** Armed at 19:45:31Z, it fired at 20:15:31Z, on the second, and the model answered
  "woke".
- `$.session.send` to its own id: not tried, as `$.prompt.submit` works.

A prompt pasted into the terminal by another program (`hc send`) arrives as plain text, not as a slash command, so a
script can't arm the trigger that way: start the session with the command as its first prompt instead.

## Desktop app (on the same Mac as the terminal tests)

- **`$.prompt.submit` works.** 2026-12-09: Jonah ran `/frogger-wake-test 60` in a local Code session of the
  Desktop app (installed through Plugins → Add marketplace `Jonah-Stephans/frogger`). The command answered, and after
  60 seconds idle the session took the wake turn and replied "woke". The session was on screen.
- **Off screen works.** Jonah armed `/frogger-wake-test 600` and switched to another session. The wake fired on time
  ("fired after 600s"), Desktop showed it as "The frogger plugin sent a message: …" under a New divider, and the
  model replied "woke".
- **A background task's exit wakes the session.** Jonah had the agent start `sleep 120 && echo frogger-bg-done`
  with the Bash tool's `run_in_background` and end its turn, then left the session. When the task finished, the
  session took a new turn on its own (under a New divider) and reported the output. So the fallback from the spec,
  a background command whose exit re-invokes the session, also works in Desktop, should it ever be needed.
- **A background task keeps an idle off-screen session alive for over an hour.** Jonah had the agent start
  `sleep 3900 && echo frogger-bg-done` the same way and kept the session off screen. Desktop neither paused nor ended
  it: at 65 minutes the task finished and the session took a new turn on its own to report it.

Not tested: a Desktop wait longer than 65 minutes, a Desktop restart for an update during a wait, and the Mac
sleeping through a wait (all tests ran with it awake).

## Plan for ticket 3

- The wake is the mod's own: a `$.clock.after` timer that calls `$.prompt.submit` at the deadline. It works in the
  terminal and in Desktop, on screen and off, so the fallback (an allowlisted background command the agent starts
  at a pause) isn't needed and no allowlist entry is.
- A reload drops the mod's timers, so the deadline is kept in session state and re-armed by `session.start`; a
  timer that checks the clock against that deadline also covers time the machine spent asleep.
- For ticket 7: keep-awake as a background Bash task also keeps a Desktop session alive, as the spec planned. Its
  exit wakes the session, so when Claude Code reaps it mid-pause the woken turn must meet the hard stop (refused,
  no model call) and the mod restarts the task.
