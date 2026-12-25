---
name: presenter-voice
description: Learn how the presenter likes a script to sound from the edits they made on the page, and write the next script that way. Use this before writing, rewriting or correcting any book script or Pack in dm, whenever someone says "write part 2", "write the next script", "learn from my edits", "I edited the script", or "make it sound like me", even if they do not mention edits or voice.
---

# Presenter voice

The presenter reads each script on the dashboard and fixes lines in place. They do this so they never have to
explain in a prompt what should change. Their edits are the instruction. Read them closely, work out what they have in
common, keep that in a short guide, and write the next script so the same edits are not needed again.

| File (in `OUTPUT_DIR/<workspace>/`, not in git) | What it is |
|---|---|
| `edits.jsonl` | Every edit, before and after. Written by the page. Never change it. |
| `voice.md` | What was learned. You keep it. The presenter sees it on the Script tab. |
| `packs/*.md` | The scripts, with the edits already in them. The top of `src/pack/store.ts` explains the format. |
| `shows/<book>/show.yaml` | The plan, the spelling of names, how to say it, and what must not be given away. |

The small local team (`src/team/`, the Team page) follows these same rules and may have written some drafts or the guide.
A guide that ends with "Kept by the team, from your edits." is made again from all edits each time. When you improve it by
hand, remove that line: then the team only adds to it. When you change a rule here, change it in `src/team/` too.

## 1. Learn

```bash
npm run edits -- <workspace>
```

This prints the edits not learned yet, already netted: an undone edit is gone, and a line changed twice is one change.
If there are none, go to step 3 with the guide as it is. If there is no guide and no edits, say so and follow `AGENT.md`
and the newest approved script. Do not guess at preferences.

For each edit, ask what the change *does* for a person speaking aloud, not only which words moved:

- **Words**: a bookish or translated word became a spoken one, a name was respelled, a filler was added or dropped.
- **Layout**: a paragraph was broken or joined and no word changed. That is where the presenter breathes.
- **Rhythm**: a long sentence was split, short ones were joined, a line now ends on a different word.
- **Attitude**: warmer, drier, more direct to the listener, less explaining.
- **Pauses and notes**: added, moved or removed.
- **Cuts**: what the presenter finds unnecessary. A removed line says as much as a rewritten one.
- **Facts**: the script was wrong. Correct it everywhere it matters. It is not a style rule.

Then look across the edits. How sure to be depends on the evidence:

- **Three or more edits agree**, or a spelling or name was changed even once: a rule.
- **One or two edits**, with a reason that could come up again: "maybe". Try it lightly in the next script and see
  whether it is edited back.
- **An edit contradicts a rule**: the newer edit wins. Change the rule, or say when each applies.
- **One edit that only fits its own line**: leave it out. A long guide of accidents makes scripts stiff.

Say how far each rule reaches: descriptions, dialogue, big moments. Look at similar lines nearby that were *not* edited.
Four broken paragraphs do not mean every sentence stands alone. Say in the report when the limit is your own guess.

Lines left alone are weak evidence that they work, but only in scenes the presenter has edited or approved.

## 2. Update `voice.md`

The presenter reads this too, so write plain, short English with their own lines as the examples. Keep it under about
40 lines: merge rules that say the same thing, and drop a "maybe" that never came back.

```markdown
---
learned: "<the date the command printed last>"
---

### Always

- **Short name for the rule.** What to do, where, and why it sounds better. Before: … After: …

### Spelling and names

- wrong → right

### Maybe

- What was seen once or twice, and where.
```

Copy the before and after lines exactly from the edits, and write a new line as " / ". Set `learned` only once every printed edit has been considered,
because it hides them from the next run. Keep each list item on one line in the file: the page shows it as a list
only when every line of the block starts with `- `.

## 3. Write the next script

1. Read `voice.md`, then in full the last edited script of the same book, or of any book if this one has none. The rules
   say what to do. The script shows how it sounds. Read the notes below it too: they say what was moved to this part.
2. Read `show.yaml`. The approved plan decides what the part holds, how it opens and where it stops. The command prints
   whether the plan is approved as it stands now. If not, stop and ask. Open notes are in `shows/decisions.jsonl`.
3. Read the original chapters themselves, not a summary, and write from those.
4. Write it as the presenter would say it, from the first line. Do not write a neutral draft and decorate it with
   rules: that is what sounds translated.
5. Go through the draft once per rule under "Always" and fix what breaks it. Use the spelling list for every name.
6. Save it as the next number in `packs/`, with the same header fields and a notes section like the last part. Fill in
   `original`: for each scene, the exact first and last words of what it retells, so the presenter can read the book
   beside the script. Passages go in the order the scene uses them. Open the page to check that every one is found.
7. Do not copy the presenter's edited lines into new places. They were right for that moment, and a repeated phrase is
   noticed when listening.

Voice never outranks the book. If a rule would drop or bend something that happens in the story, keep the story and
find another way to say it.

Never change lines in a script the presenter has edited or approved unless they ask. Those words are theirs.

## 4. Report

Tell the presenter in a few plain lines: how many edits you learned from, the rules that are new or changed (in
their words, with one example), any "maybe" you tried and where, and anything you were unsure about. The best sign that this
works is fewer edits on each new part, so give the number of edits on the last two parts when there are two. The command prints them.
