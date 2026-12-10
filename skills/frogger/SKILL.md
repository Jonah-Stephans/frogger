---
name: frogger
description: Runs this session's work to its goal on a subscription without paying for overage, pausing before a usage limit and waking by itself when the usage window reopens. Use when the user types /frogger with a goal, or asks to "frogger this" or to let a job run on its own until it's done.
---

# Frogger

Frogger times this session; it doesn't change what the session works on. The work comes from the user's goal
and whatever skill they paired it with.

## Start the run

1. Find the goal. What the user typed after `/frogger`, if anything: $ARGUMENTS

   With nothing there, the goal is the work already under way in this conversation.
2. Make sure you know what "done" means: the point where you can say the goal is met. If the goal doesn't make
   that clear, ask the user and wait for the answer before starting. Don't guess.
3. Find the cap: how many usage windows the run may use (a usage window is the stretch between two resets of a
   usage limit, and each pause and wake moves the run to the next one). If the user gave a number ("frogger, up
   to 8 windows"), that's the cap, and not part of the goal; otherwise leave it out and the cap is 3. If the number is above 3, repeat it
   back ("Frogger will run for up to 8 usage windows. Is that right?") and wait for the user to confirm it before
   starting. A typo like 30 would keep the run going for days.
4. Call `frogger_start` with the goal and what counts as done, in one sentence or two, and `cap` if the user gave
   one. For a cap above 3 the user has confirmed, also pass `capConfirmed: true`. Then start the work.

## While Frogger is on

- Frogger can pause this session at any time, between any two steps. A pause costs nothing and loses nothing:
  the conversation is kept, and Frogger wakes the session with a message when the usage window reopens.
- So work at your normal pace. Don't rush, don't skip checks, and don't cut work short to beat a pause.
- After a wake, read the message and carry on from where the work stood. It says which usage window the run is
  in ("usage window 2 of 3").
- When the user wants Frogger off, tell them to type `/frogger off`.

## End the run

When the goal is met, call `frogger_done`, then tell the user what was done.

When the run's last usage window is nearly used up, Frogger tells you so and ends the run. Start no new work. Tell
the user where things stand: what is done, what is left, and anything they need to pick it up. Then end your turn.
Nothing will wake the session after that.
