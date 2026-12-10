# Sub-agents at the soft and hard stops (Frogger 4, dotfiles#97)

The ticket asked three things to be found out by hand. Each was answered with a headless run
(`claude -p --model haiku --plugin-dir <probe>`, Claude Code 2.1.325, macOS, 2026-12-09) of a throwaway probe mod
shaped like Frogger: an unmatched `tool.call` hook that passes every call on (so the Agent call goes through the
mod's own hook), a `turn.step` hook that, for a sub-agent (`e.agentId` set), answers with a made-up end-of-turn
response the way Frogger's hard stop does, and, for the TaskStop run, a timer that calls
`$.tool.call({ tool: 'TaskStop', task_id: <agentId> })` four seconds into a sub-agent's `sleep 20`.

## Does the request-refusing hook need its own mod to see every sub-agent's requests?

**No.** The probe's `turn.step` hook heard every request of the sub-agent (`agentId=ab09405399c7e99b4`, steps 0–3)
although the Agent call that started it had gone through the same mod's `tool.call` hook. Its `turn.complete` hook
heard the sub-agent's end too. So one module holding both hooks is enough, and Frogger keeps one.

The one exception the types state: a sub-agent a hook starts itself with `$.agent.spawn` steps past that hook.
Frogger spawns no sub-agents.

## Does a sub-agent cut off this way report back, or sit idle?

**It reports back, but with nothing useful in the report.**

- **Request refused.** The sub-agent's first request got the made-up response and its turn ended. The engine
  asked it three more times to hand in its report (steps 1–3, all refused, none reaching the model), then
  ended it. The orchestrator was told the agent "ended without delivering a report", with 0 tool uses. The
  refusal text never reached the orchestrator.
- **Stopped with TaskStop.** The orchestrator got a completion notification with `<status>killed</status>` and
  "Agent "nap" was stopped by Claude", and nothing about why.

Either way the orchestrator learns that the sub-agent stopped, not why or that its work is undone. Hence the
wake message lists each cut-off sub-agent with its task description, type and id.

## Does TaskStop accept an unnamed background sub-agent?

**Yes, by its agent id.** `$.tool.call({ tool: 'TaskStop', task_id: 'a7f254780c09edf28' })` from the mod, for a
sub-agent started with no `name`, answered in 6 ms with
`{"message":"Successfully stopped task: a7f254780c09edf28 (nap)","task_type":"local_agent",...}`. Its running
`sleep` exited with code 137, its turn ended as `aborted`, and `$.agent.list()` then showed it `killed`. No
permission was asked under `claude -p`'s default mode.

## Also seen

- A mod's own `$.tool.call` doesn't pass through that mod's own `tool.call` hooks: the probe's hook logged
  every Agent and Bash call but not its own TaskStop. Frogger's paused guard therefore doesn't refuse Frogger's
  own TaskStop (or, for ticket 7, its own keep-awake Bash call).
- `$.agent.list()` gives `{ id, description, type, status }` for a model-started background sub-agent; that is
  what the wake message lists.
- Every Agent launch in this build runs in the background (`status: "async_launched"`): the orchestrator's turn
  can end while its sub-agents work, and each one's end arrives as a new turn.
- Soft stop in a real session (`FROGGER_TEST_SOFT_THRESHOLDS=0,1000 FROGGER_TEST_THRESHOLDS=95,1000`,
  `/frogger` with a goal of launching one sub-agent): the agent called `frogger_start`, its Agent launch was
  refused with the soft-stop message, and it ended its turn, saying it would launch the sub-agent after the wake.

## What this shaped

- One module: the soft stop (`hooks/subagents.ts`) is asked by the one unmatched `tool.call` guard in
  `hooks/register.ts`. A module may hold only one unmatched hook per event; `claude plugin test` refuses a
  second.
- At the hard stop every sub-agent still working (`pending`, `running`, `waiting`) is stopped with TaskStop by
  its id, from a zero-delay timer off the request's path. Each one, and the sub-agent whose request was refused,
  is noted for the wake message.
- The soft stop pauses the session once the main turn ends with no sub-agent working. Without that, the agent
  ends its turn as told and nothing wakes it, since no request reaches the hard stop.
