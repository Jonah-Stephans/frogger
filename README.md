# Frogger

Frogger is a Claude Code plugin for long jobs on a Claude subscription. It lets a session work until its goal is
met, stops it just short of the 5-hour or weekly usage limit, and wakes it by itself when the usage window reopens.
With extra usage on, nothing runs into overage while you're away. With it off, nothing sits idle for hours waiting
for you to type "continue".

It doesn't care what the session works on. Pair it with whatever skill does the work.

## Install

In Claude Code:

```
/plugin install frogger --marketplace Jonah-Stephans/frogger
```

From a shell:

```sh
claude plugin install frogger --marketplace Jonah-Stephans/frogger
```

In the Desktop app, open Plugins, choose Add marketplace, enter `Jonah-Stephans/frogger`, and install `frogger`
from it.

Frogger is built against Claude Code 2.1.325.

## Turn it on

Put `/frogger` in front of the work:

```
/frogger /pk-implements 412
/frogger get the test suite green on this branch
```

Or say "frogger this" partway through a session to hand over the job already under way.

Before it starts, the agent makes sure it knows what "done" means and asks you if your prompt doesn't say. It
decides on its own when the goal is met and ends the run. You don't write a check command.

## Turn it off

Type `/frogger off`. It works at any time, mid-turn too, and costs no model call. Use it when you'd rather keep
working into overage than wait.

The run also ends when the agent says the goal is met, when it has used its cap of usage windows, or after 24
hours unplugged (see below).

## Where it stops

Frogger reads your account's usage before every model request, so work in your other sessions counts too.

| Usage window | Soft stop | Hard stop |
| ------------ | --------- | --------- |
| 5-hour       | 90%       | 95%       |
| Weekly       | 95%       | 98%       |

At the soft stop Frogger refuses new sub-agents and tells the agent to stop at a clean point: the agent's next tool
call still runs, so it can finish its current step, and the message comes with its result. Sub-agents already
running get to finish. At the hard stop it refuses every model request, the main agent's and each sub-agent's,
without calling the model. It also cancels the turn and stops any sub-agent still working.

Then it waits for the reset, plus five minutes, and wakes the session with a message. The message lists any
sub-agents the stop cut off, so the agent can send that work out again. Nothing spends tokens during the wait, and
the agent can't set its own wake time.

If Frogger can't read your usage, it treats that as over the hard stop and looks again in 10 minutes.

Frogger checks each request before it goes out, so the request that crosses the hard stop still finishes. Expect a
little usage past 95% or 98%.

## The cap

A run may use 3 usage windows. Each pause for a limit and the wake after it moves the run to the next usage window,
and a wait for the weekly reset counts as one. For a bigger job, give a number: "frogger this, up to 8 windows".
The agent repeats any cap above 3 back to you before it starts, so a typo like 30 gets caught.

When the last usage window is nearly used up, the agent stops and tells you what's done and what's left. The run
ends there. Nothing wakes the session after that.

## The band

While a run is on, a short label sits at the right of the prompt footer:

- Frogger working, usage window 1 of 3
- Frogger wrapping up, usage window 1 of 3
- Frogger paused until 3:40 PM, then usage window 2 of 3
- Frogger paused until plugged in
- Frogger working, usage window 1 of 3, can't keep this Mac awake

The time is in your own clock format, with the day when the wait runs past today ("paused until Mon 3:40 PM", as a
weekly wait can). The keep-awake warning, the one part in yellow, stays for as long as it applies. It's words
only. Your status line already shows the percentages. Your own footer labels ("focus", "memory paused") stay, with
Frogger's after them.

## Keep-awake and battery

For the whole run, waits included, Frogger keeps the machine from going to sleep: `caffeinate` on macOS,
`systemd-inhibit` on Linux, `SetThreadExecutionState` on Windows. The display can still sleep. The command runs as
a background task of the session and ends with Claude Code, so a crash can't leave the machine awake for good. If
it can't run (a policy blocks it, say), Frogger still guards your limits and warns you at the start and in the
band.

Every 3 minutes Frogger reads the battery. On battery below 10% it pauses the run until you plug in, then wakes
the session. A battery pause doesn't count toward the cap. If the machine stays unplugged for 24 hours, the run
ends. A machine with no battery, or one Frogger can't read, counts as plugged in.

## What it can't do

- **API-key and gateway accounts.** These report no 5-hour or weekly usage window, so there's nothing to guard.
  Frogger refuses to start and says why.
- **Closing the lid on battery.** The machine sleeps anyway and the run sleeps with it. The wake comes once the
  machine wakes up.
- **Headless runs and cloud sessions.** `claude -p` and cloud sessions aren't targets. The plugin may load there,
  but nothing is promised.
- **Quitting the Desktop app.** The wait stops with it. The session picks the wait back up the next time you open
  it.

## Checking a setup

Three variables in the session's environment move Frogger's stops, so you can watch a pause and a wake without
using real usage:

- `FROGGER_TEST_FORCE_STOP=<seconds>` stops the first request after the run starts, once, as a 5-hour stop whose
  reset is that many seconds away. The wake comes five minutes after that.
- `FROGGER_TEST_THRESHOLDS=<5-hour>,<weekly>` replaces the hard stops.
- `FROGGER_TEST_SOFT_THRESHOLDS=<5-hour>,<weekly>` replaces the soft stops.

Set them in the shell that starts `claude`, or in the `env` block of `~/.claude/settings.json`. Leave them unset
the rest of the time. Step-by-step checks for each system are in [docs/checks.md](docs/checks.md).

## Developing

```sh
claude plugin validate .
claude plugin test .
```

`validate` also type-checks the module and tests. It can print `error TS` lines and still say it passed, so read
its output. Jonah's dotfiles clone this repo to `~/frogger` and register it as a local marketplace, so a session
reads it from that folder: edit, then `/reload-plugins`.

## License

MIT
