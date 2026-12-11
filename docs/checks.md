# Hand checks for Frogger 1.0.0 (Frogger 10, dotfiles#103)

What the tests can't show: that Frogger installs from GitHub on a setup that never had it, and that a real run
pauses, wakes and keeps the machine awake on each system. Record each result under its section, with the date,
and file anything that didn't work as an issue (a sub-issue of dotfiles#94) linked from here.

## Hand-check switches

These variables in the session's environment disable or fake parts of Frogger's guard. They are for checking a
setup by hand, never for a real run: while one is set, Frogger doesn't guard what it says it guards. Set them in the
shell that starts `claude`, or in the `env` block of `~/.claude/settings.json`, and remove them afterwards.

- `FROGGER_TEST_THRESHOLDS=<5-hour>,<weekly>` replaces the hard stops (95 and 98).
- `FROGGER_TEST_SOFT_THRESHOLDS=<5-hour>,<weekly>` replaces the soft stops (90 and 95).
- `FROGGER_TEST_FORCE_STOP=<seconds>` stops the first request after the run starts, once, as a 5-hour stop whose
  reset is that many seconds away. The wake comes five minutes after that.
- `FROGGER_TEST_BATTERY=<percent>` reads the battery as unplugged at that charge (8 makes a battery pause at the
  first check).
- `FROGGER_TEST_NO_KEEP_AWAKE=1` acts as if the keep-awake command were refused: the start's warning and the band's
  yellow "can't keep this Mac awake".

## Before any check

- GitHub `main` must hold 1.0.0. Installs take whatever is on `main`; `claude plugin list` (or the Desktop app's
  plugin page) shows the version.
- While the repo is private, the machine needs GitHub access to it: `gh auth login`, then `gh auth setup-git`.
  Once the repo is public this step goes.
- If `/usage` shows the 5-hour usage window above 90% or the weekly one above 95%, add
  `FROGGER_TEST_THRESHOLDS=1000,1000` and `FROGGER_TEST_SOFT_THRESHOLDS=1000,1000` to every run below, so only the
  forced stop pauses the run. Nothing guards real usage while they're set, so keep those runs short.

The full run used everywhere below, with `FROGGER_TEST_FORCE_STOP=60` in the session's environment:

```
/frogger create frogger-check.txt in this folder containing the word hello. Done means the file exists with that word.
```

What should happen, in order:

1. The agent calls `frogger_start`: "Frogger is on, for up to 3 usage windows."
2. Its next request is refused: "Frogger paused this session: your 5-hour usage window is at its stop. Frogger
   wakes the session by itself once it reopens." The turn ends. The band reads "Frogger paused until <time>, then
   usage window 2 of 3".
3. About 6 minutes later, with nobody typing, the session takes a new turn: "Frogger woke this session: your
   5-hour usage window is open again, and the run is in usage window 2 of 3."
4. The agent writes the file, calls `frogger_done` ("Frogger is off: the run is over") and says so. The band goes
   away.

Use a small model for it (`--model haiku` in a terminal) and a scratch folder.

## macOS terminal, clean configuration (done 2026-12-09)

A throwaway `HOME` under the session scratchpad, with no Claude Code configuration in it, Claude Code 2.1.325. GitHub
`main` was at 9e18152 (0.2.0, through ticket 7), so this proves the install path, not 1.0.0.

```sh
claude plugin marketplace add Jonah-Stephans/frogger   # cloned, "Successfully added marketplace: frogger"
claude plugin install frogger@frogger                  # "Successfully installed plugin: frogger@frogger (scope: user)"
claude -p '/frogger off'                               # "Frogger isn't on."
```

The debug log of the last command shows the module loaded (`hooks module frogger@frogger loaded … events:
prompt.submit,tool.check,session.start,session.end,command.run,tool.call,turn.complete,turn.step`), both tools
registered (`mcp__frogger__frogger_start`, `mcp__frogger__frogger_done`), `frogger (user) answered command.run
without next()`, and no model request. The configuration had no credentials, so `/frogger off` needs no sign-in.

The one-step `claude plugin install frogger --marketplace Jonah-Stephans/frogger` in a second clean `HOME` also
installed it, and `/frogger off` answered the same.

Also checked there: a variable in the `env` block of `~/.claude/settings.json` (`FROGGER_TEST_FORCE_STOP`) reaches
the mod's `$.env.get`. The Desktop steps below rely on that.

## macOS keep-awake during a wait (ticket 7, done 2026-12-09)

A headless `claude -p --model haiku --plugin-dir` run on Jonah's Mac with `FROGGER_TEST_FORCE_STOP=360`:
after `frogger_start`, `pmset -g assertions` showed `caffeinate` holding PreventUserIdleSystemSleep on behalf of the
Claude process (its parent, so `-w $PPID` works). Killing caffeinate 5.5 minutes into the pause, standing in for
Claude Code's reaper, brought a new one within a second with no turn and no model request. The wake came on time,
`frogger_done` stopped the task, and afterwards there was no Frogger caffeinate and no assertion. Whether the Mac
actually stays awake through a long wait with nothing else holding it is the Desktop check below (`pmset -g log`).

## macOS terminal, full run (Herdr or Ghostty)

On this Mac, `~/frogger` on `main` at 1.0.0. In a Ghostty window, or a Herdr scratch space:

```sh
mkdir -p /tmp/frogger-check && cd /tmp/frogger-check
FROGGER_TEST_FORCE_STOP=60 claude --model haiku '/frogger create frogger-check.txt in this folder containing the word hello. Done means the file exists with that word.'
```

While paused, `pmset -g assertions | grep caffeinate` shows `PreventUserIdleSystemSleep` held by `caffeinate`.
After step 4 it's gone.

Result: done 2026-12-09 on 1.0.0 as installed (not `--plugin-dir`), in a Herdr terminal with
`FROGGER_TEST_THRESHOLDS=95,1000 FROGGER_TEST_FORCE_STOP=60`: `frogger_start`, the forced stop (turn cancelled, no
model call), the wake exactly 6 minutes later ("…open again, and the run is in usage window 2 of 3"), then
`frogger_done`; no Frogger caffeinate left afterwards. The transcript did show "frogger: its tool.check hook was
skipped…" when keep-awake started, in this install read from a folder marketplace; whether a GitHub install shows
it too is still to see.

A clean install of 1.0.0 from GitHub (throwaway HOME, `claude plugin install frogger --marketplace
Jonah-Stephans/frogger`) installed 1.0.0 and answered `/frogger off` with no model call.

## Linux

Needs a Linux machine with systemd and a desktop session, a laptop if the battery is to be read.

1. Install Claude Code, sign in, then:

   ```sh
   claude plugin install frogger --marketplace Jonah-Stephans/frogger
   claude plugin list            # frogger@frogger, Version: 1.0.0
   mkdir -p ~/frogger-check && cd ~/frogger-check
   claude -p '/frogger off'      # "Frogger isn't on."
   ```

2. The full run, with a debug log:

   ```sh
   FROGGER_TEST_FORCE_STOP=60 claude --model haiku --debug-file ~/frogger-debug.log '/frogger create frogger-check.txt in this folder containing the word hello. Done means the file exists with that word.'
   ```

3. Keep-awake, in another terminal while the run is on (paused is fine):

   ```sh
   systemd-inhibit --list
   ```

   Expect a row with WHO `Frogger`, WHY `Frogger is running a session`, WHAT `idle:sleep`, MODE `block`. After
   `frogger_done` the row is gone. If there's no row, the transcript shows Frogger's warning "Frogger can't keep
   this machine awake (…)": copy the reason.

4. Battery read. Frogger reads it right after `frogger_start`, then every 3 minutes:

   ```sh
   grep 'process.run (frogger)' ~/frogger-debug.log    # a line like "$.process.run (frogger): sh exited 0 in 12ms"
   sh -c 'cat /sys/class/power_supply/*/uevent'
   ```

   In the output, the laptop's battery is a block with `POWER_SUPPLY_TYPE=Battery`, a `POWER_SUPPLY_CAPACITY` and a
   `POWER_SUPPLY_STATUS`. The charger is a block of another type with `POWER_SUPPLY_ONLINE=1` while plugged in.
   Paste the output here if any of those is missing.

5. Optional, below 10%: unplug, start a run with no forced stop (`/frogger` with a goal that takes a while), and
   within 3 minutes it pauses with "the battery is below 10% and this machine isn't plugged in". Plug in, and within
   3 minutes it wakes with "this machine is plugged in again".

Result: not run yet.

## Windows

Needs a Windows laptop with Git for Windows (Claude Code's Bash tool runs Git Bash; keep-awake goes through it to
`powershell.exe`). Run Claude Code from PowerShell.

1. Install Claude Code, sign in, then:

   ```powershell
   claude plugin install frogger --marketplace Jonah-Stephans/frogger
   claude plugin list            # frogger@frogger, Version: 1.0.0
   mkdir $HOME\frogger-check; cd $HOME\frogger-check
   claude -p '/frogger off'      # "Frogger isn't on."
   ```

2. The full run, with a debug log:

   ```powershell
   $env:FROGGER_TEST_FORCE_STOP = "60"
   claude --model haiku --debug-file $HOME\frogger-debug.log '/frogger create frogger-check.txt in this folder containing the word hello. Done means the file exists with that word.'
   ```

   Afterwards, `Remove-Item Env:FROGGER_TEST_FORCE_STOP`.

3. Keep-awake, in an administrator PowerShell while the run is on:

   ```powershell
   powercfg /requests
   ```

   Expect `powershell.exe` under `SYSTEM:`. After `frogger_done` it's gone. If not, look for Frogger's warning in
   the transcript and copy the reason.

4. Battery read:

   ```powershell
   Select-String 'process.run \(frogger\)' $HOME\frogger-debug.log    # "powershell.exe exited 0"
   powershell.exe -NoProfile -NonInteractive -Command "Add-Type -AssemblyName System.Windows.Forms; `$p = [System.Windows.Forms.SystemInformation]::PowerStatus; 'PowerLineStatus=' + `$p.PowerLineStatus; 'BatteryPercent=' + [int](`$p.BatteryLifePercent * 100); 'BatteryChargeStatus=' + `$p.BatteryChargeStatus"
   ```

   Expect three lines: `PowerLineStatus=Online` (plugged in) or `Offline`, `BatteryPercent=<0 to 100>`, and
   `BatteryChargeStatus=…`. Paste them here if they look different.

5. Optional, below 10%: as on Linux.

Result: not run yet.

## Scheduled start, macOS terminal (done 2026-12-10)

Claude Code 2.1.325 in a Herdr scratch space, Haiku, this build by `--plugin-dir`, with a test plugin whose one skill
is marked `disable-model-invocation: true` (it replies `FLAGGED-SKILL-RAN <args>`). First prompt:
`/frogger in 2 minutes /spike-cmd:flagged teaser. Done means the flagged skill has replied.`

- The agent called `frogger_start` with `startAt: "+2"` and `command: "/spike-cmd:flagged teaser"`. The result read
  "Frogger starts this run at 10:21 PM", and the turn ended on the refusal "Nothing runs until then. Type /frogger
  now to start it now, or /frogger off to cancel it." The footer read `Frogger starts at 10:21 PM`, and
  `pmset -g assertions` showed Frogger's caffeinate.
- At 10:21 the transcript showed `Frogger started this run, in usage window 1 of 3.`, then `❯ /spike-cmd:flagged
  teaser` as if typed, and the skill replied `FLAGGED-SKILL-RAN teaser`. The footer moved to `Frogger working,
  usage window 1 of 3`.

Still to check: the same in the Desktop app, and a wait overnight (Desktop waits are proven to 65 minutes).

## Desktop app on the other device

The Desktop app on Jonah's other Mac, signed in to his other subscription. This covers installing on a setup that
never had Frogger, a full run in Desktop, and ticket 7's open question: does keep-awake hold the Mac awake through
a long pause in Desktop.

1. Install: Plugins, Add marketplace, `Jonah-Stephans/frogger`, install `frogger`. The plugin page shows 1.0.0.
   If the clone fails, that Mac needs GitHub access first (see the top).
2. Put the test switch in `~/.claude/settings.json` on that Mac, then quit and reopen the Desktop app:

   ```json
   { "env": { "FROGGER_TEST_FORCE_STOP": "60" } }
   ```

   Merge it with what the file already holds. If the pause in step 3 doesn't come right after "Frogger is on", the
   variable didn't reach the session: note that here.
3. The full run, in a new local Code session on a scratch folder. Watch for the label in the prompt footer while
   paused, and for the wake about 6 minutes later. Leave the session off screen for part of the wait.
4. Keep-awake over a long pause. Plug the Mac in, then check that its own sleep comes sooner than the pause ends:

   ```sh
   pmset -g custom | grep -E '^ sleep'   # system sleep in minutes, under "AC Power": must be 1 to 59 (0 is never)
   ```

   Set `FROGGER_TEST_FORCE_STOP` to `3600` (the wake comes at about 65 minutes), quit and reopen Desktop, and start
   the same run in a new session. Once it's paused:

   ```sh
   pmset -g assertions | grep -i caffeinate     # PreventUserIdleSystemSleep, held by caffeinate
   date                                         # note the time
   ```

   Leave the Mac alone, no keyboard or mouse, with the session off screen. The display may sleep. After the wake
   (about 65 minutes), check that the Mac didn't sleep in between:

   ```sh
   pmset -g log | grep -E 'Entering Sleep|DarkWake|FullWake' | tail -20
   ```

   No `Entering Sleep` line between the noted time and the wake. (`pmset -g` during the pause also shows `sleep …
   (sleep prevented by caffeinate)`.) Then, once the run is done, `pmset -g assertions | grep -i
   caffeinate` shows nothing of Frogger's.
5. Take the `env` entry out of `~/.claude/settings.json` and reopen Desktop.

If keep-awake didn't start, the session shows "Frogger can't keep this machine awake (…)". Copy the reason: it
says whether Desktop refused the background task.

Result: not run yet.
