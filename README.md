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

When you pair a command with the goal (`/pk-implements 412`), Frogger runs that command itself, as if you typed it.
So a skill that only runs when typed (`disable-model-invocation: true`) works with Frogger too.

## Start it later

Give a start time and the run waits for it:

```
/frogger at 7:20am /pretend-this-matters more-than-anything a launch teaser
/frogger at 7:20 tomorrow, up to 2 usage windows, get the test suite green
/frogger at the reset /pk-implements 412
```

The agent asks its questions now, so nobody needs to be there at the start. Until then nothing reaches the model,
the machine is kept awake, and the footer says `Frogger starts at 7:20 AM`. At the start time Frogger runs your
command, or prompts the agent toward the goal. "At the reset" starts 5 minutes after your 5-hour usage window
resets, so the run begins with a full one. The wait doesn't count toward the cap.

`/frogger now` starts it early; `/frogger off` cancels it. A start can be up to 7 days off. The session has to
stay open: if it was closed, or the machine slept, the run starts when the session is back, up to 6 hours past its
start time, and says how late it is.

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
a background task of the session and ends with Claude Code, so a crash can't leave the machine awake for good.
Frogger lets that one command run without asking you; a rule of yours that denies it still wins
([docs/decisions.md](docs/decisions.md)). If it can't run (a policy blocks it, say), Frogger still guards your
limits and warns you at the start and in the band.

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
- **Closing the session or quitting the app.** The wait stops with it. Reopen the session within 6 hours of when it
  would have woken (or, for a run that was working, of when you closed it) and Frogger picks the run back up. Later
  than that, the run is over: Frogger ends it when the session opens, with no wake. A long weekly wait is
  unaffected, since the 6 hours count from its planned wake.

## Developing

```sh
claude plugin validate .
claude plugin test .
```

`validate` also type-checks the module and tests. It can print `error TS` lines and still say it passed, so read
its output. Jonah's dotfiles clone this repo to `~/frogger` and register it as a local marketplace, so a session
reads it from that folder: edit, then `/reload-plugins`.

Checks by hand on each system, and the switches they use, are in [docs/checks.md](docs/checks.md). Decisions that
aren't obvious from the code are in [docs/decisions.md](docs/decisions.md).

## License

MIT
