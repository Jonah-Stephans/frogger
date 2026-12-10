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

The prototype is `prototypes/band/` (throwaway; ticket 9 deletes it). Screenshots of the Herdr runs were reviewed
in Jonah's session; Desktop not yet seen.
