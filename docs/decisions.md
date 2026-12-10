# Decisions

## Frogger allows its own keep-awake command

Keep-awake runs as a background task of the Bash tool (`exec caffeinate -i -w $PPID` on macOS, the matching command
on Linux and Windows; `hooks/keep-awake.ts`), so the Desktop app keeps the session alive during a wait. A session's
permission rules have no entry for that command, so its verdict is "ask". A plugin's own tool call can't ask anyone:
there is no dialog for it, and an unanswered ask becomes a deny. Keep-awake would never run.

So Frogger's `tool.check` hook on Bash turns that "ask" into "allow", and only when all of these hold:

- the call is Frogger's own (`next.origin.plugin` is Frogger), not the model's or another plugin's;
- the command is exactly one of Frogger's keep-awake commands, character for character;
- the session's verdict was "ask".

A "deny" (a settings rule, a managed policy, another plugin) stands: Frogger never turns a deny into an allow, and
then warns that it can't keep the machine awake. The model running the same command gets the session's own verdict.

## The "hook was skipped" line when keep-awake starts

When keep-awake starts, a session that hot-reloads the plugin folder (`--plugin-dir`, `CLAUDE_CODE_PLUGIN_DIRS`)
shows a dim line: `frogger: its tool.check hook was skipped. "cc-plugin-sec-default" runs first and sent the event
on past it.` It comes from Claude Code's built-in security plugin, which sits in a tier above user plugins and, on
one of its passes over `tool.check`, continues beneath the user tier (`next.to`), skipping Frogger's hook there. The
allow still lands, from the pass where Frogger's hook runs.

Frogger can't avoid it without losing the allow. A user-tier hook can't run above a managed one or stop its
`next.to`, and the other ways to get the allow are worse: writing an allow rule into the user's settings changes
them for every session, and running the command outside the Bash tool loses the background task that keeps the
Desktop app from pausing or ending the session. Per the mod reference, the line reaches the transcript only while
the session hot-reloads the plugin folder; for an installed plugin it goes to the debug log alone.
