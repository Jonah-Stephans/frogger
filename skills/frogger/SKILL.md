---
name: frogger
description: Runs this session's work to its goal on a subscription without paying for overage, pausing before a usage limit and waking by itself when the usage window reopens. Use when the user types /frogger with a goal, or asks to "frogger this" or to let a job run on its own until it's done.
---

# Frogger

Frogger times this session; it doesn't change what the session works on. The work comes from the user's goal
and whatever skill they paired it with.

## Start the run

1. Find the goal. What the user typed after `/frogger`, if anything: $ARGUMENTS

   - A start time there ("at 7:20am", "at 7:20 tomorrow", "in 90 minutes", "at the reset") is when the run
     starts, and not part of the goal (step 4).
   - Another skill's command there (`/frogger /pk-implements 412`) is the work: the goal is to see that skill
     through. Don't run the command yourself: Frogger runs it, as if the user typed it, when the run starts (some
     skills only run that way).
   - With nothing there, the goal is the work already under way in this conversation ("frogger this").
   - With nothing there and no work under way, ask the user what the goal is.
2. Make sure you know what "done" means: the point where you can say the goal is met. A paired skill often says
   it (a pull request opened, every slice built). If neither the goal nor the skill makes it clear, ask the user
   and wait for the answer before starting. Don't guess. You judge "done" yourself when you get there; there is no
   check command to write.
3. Find the cap: how many usage windows the run may use (a usage window is the stretch between two resets of a
   usage limit, and each pause and wake moves the run to the next one). If the user gave a number ("frogger, up
   to 8 windows"), that's the cap, and not part of the goal; otherwise leave it out and the cap is 3. If the
   number is above 3, repeat it back ("Frogger will run for up to 8 usage windows. Is that right?") and wait for
   the user to confirm it before starting. A typo like 30 would keep the run going for days.
4. Call `frogger_start` with the goal and what counts as done, in one sentence or two, and `cap` if the user gave
   one. For a cap above 3 the user has confirmed, also pass `capConfirmed: true`.
   - With a start time, pass `startAt`: a clock time as `07:20` or `7:20pm` (Frogger takes the next time the clock
     shows it), a date and time as `2026-12-11 07:20`, minutes from now as `+90`, or `reset` for 5 minutes after the
     5-hour usage window resets. Frogger works out the time in the user's time zone.
   - With a paired command, pass `command`: the command exactly as the user typed it (`/pk-implements 412`).
   - Ask any question before this call: a run with a start time starts with nobody there to answer.
   - If it refuses, Frogger is off: tell the user what it said and follow its instructions.
   - If its result asks you to tell the user something (it can't keep the machine awake), tell them in one line.
5. Start the work:
   - With a start time, there's nothing more to do: the turn ends there, and Frogger starts the run at that time.
   - With a paired command, end your turn: Frogger runs the command once it ends.
   - Otherwise carry on with the work under way.

## While Frogger is on

- Frogger can pause this session at any time, between any two steps. A pause costs nothing and loses nothing:
  the conversation is kept, and Frogger wakes the session with a message when the usage window reopens.
- So work at your normal pace, with every check you'd run anyway and the work done in full. Frogger decides when
  to stop; your job is the work.
- When Frogger tells you to stop at a clean point, do what it says: start nothing new, let running sub-agents
  finish, and end your turn.
- After a wake, read the message and carry on from where the work stood. It says which usage window the run is
  in ("usage window 2 of 3") and lists any sub-agents a pause cut off; send their work out again.
- When the user wants Frogger off, tell them to type `/frogger off`. A run waiting for its start time starts at
  once with `/frogger now`.
- After a wake, carry on with the paired skill's instructions already in this conversation; don't run its command
  again.

## End the run

When the goal is met, call `frogger_done`, then tell the user what was done.

When the run's last usage window is nearly used up, Frogger tells you so and ends the run. Start no new work. Tell
the user where things stand: what is done, what is left, and anything they need to pick it up. Then end your turn.
Nothing will wake this session after that.
