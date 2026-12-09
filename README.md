# Frogger

A Claude Code plugin that runs a session to its goal on a subscription without paying for overage. It stops the
session just short of the 5-hour or weekly limit, waits for the window to reopen, and wakes the session to carry on.
It keeps the machine awake for the whole run and pauses on a low battery.

Not ready yet: the spec is Jonah-Stephans/dotfiles#94, built ticket by ticket. So far it holds only a debug trigger,
`/frogger-wake-test [seconds] [send]`, that checks the mod can wake its own idle session.

## Developing

```sh
claude plugin validate .
claude plugin test .
```

Jonah's dotfiles clone this repo to `~/frogger` and register it as a local marketplace, so a session reads it from
this folder: edit, then `/reload-plugins`.
