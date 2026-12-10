# Where Frogger shows its state (Frogger 2, dotfiles#95)

Decided by Jonah, 2026-12-09: **a label at the right of the prompt footer**, beside the engine's own mode labels
("focus", "memory paused"). Ticket 9 builds it.

- It takes no rows. A line of its own between the status box and the input was tried first and took too much room.
- It works for everyone, on the terminal and in the Desktop app, with no other mod. Folding it into Jonah's
  statusline mod was ruled out for that reason.
- "Frogger" is bright green and bold; the rest is dim. Yellow only for the keep-awake warning, which needs
  attention.
- Words only, no percentages. Say "usage window", never bare "window": "Frogger working, usage window 1 of 3",
  "Frogger wrapping up, usage window 1 of 3", "Frogger paused until 3:40 PM, then usage window 2 of 3",
  "Frogger paused until plugged in", "Frogger working, usage window 1 of 3, can't keep this Mac awake".
- It's drawn by a `ui.render` hook on `SessionMode` that keeps the engine's labels (`await next(e)`) and adds its
  own tree after them.

The throwaway prototype (`prototypes/band/`) is gone; screenshots of its Herdr runs were reviewed in Jonah's session.

## Built in ticket 9 (dotfiles#102)

`hooks/band.tsx`, tests in `tests/band.test.tsx` (terminal and desktop). The label reads the run's state, so it
redraws whenever the run changes:

- Off: nothing; the engine's labels as they are. On: the engine's labels, a dim " & " when there are any, then
  Frogger's. The engine's tree stays even with no labels, so a mod beneath that draws there isn't hidden.
- "working" or "wrapping up" (a usage window at its soft stop, as the last tool call found it: also while an
  orchestrator waits on running sub-agents, and in the last usage window), with the usage window.
- "paused until 3:40 PM, then usage window 2 of 3": the wake time in the runtime's local time zone and LANG's
  locale (Date and Intl, both present in the harness and a real session), with the weekday when it isn't today
  ("Mon 3:40 PM"). A pause that ends no usage window (usage it couldn't check) names the same usage window.
- "paused until plugged in" for a battery pause; its time is when the run would end, so it isn't shown.
- ", can't keep this Mac awake" (this computer on Linux and Windows) in yellow, after any of the above, while
  keep-awake can't run (`frogger.cantKeepAwake`). Only that part is yellow; the prototype made the whole tail yellow.

In Jonah's Herdr window, 2026-12-09, from two real sessions with the hand-check switches
(`docs/shots/band-herdr.png`): "Frogger paused until 8:10 PM, then usage window 2 of 3", and "Frogger paused until
plugged in, can't keep this Mac awake" with the warning in yellow. Nothing else on screen moved: no rows were added.

Desktop: not yet seen in the app.
