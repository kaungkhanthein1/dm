---
name: platform-voice
description: Learn how the owner likes each platform's post (Facebook, TikTok, LinkedIn, Clutch) from the edits they made on the page, and write the next posts that way. Use this before writing, rewriting or correcting any client story post or its picture in dm, whenever someone says "learn from my post edits", "write the posts for Mingalar Menu", "make the TikTok one funnier", "I changed the Facebook post", "plan the next posts", or "add a post for this project", even if they do not mention edits or voice.
---

# Platform voice

The owner reads each post on the dashboard and fixes lines in place, in the text and on the picture. Their edits are
the instruction. Each platform is learned separately, because a joke that is right on TikTok is wrong on LinkedIn.

| File | What it is |
|---|---|
| `tenants/<workspace>/platforms.yaml` | The platforms: feel, picture size, rules. The owner chose the feel. Do not change it from edits. |
| `OUTPUT_DIR/<workspace>/edits.jsonl` | Every edit, before and after. Written by the page. Never change it. |
| `OUTPUT_DIR/<workspace>/voice-<platform>.md` | What was learned for one platform. You keep it. The owner sees it beside the post. |
| `OUTPUT_DIR/<workspace>/stories/<id>/posts/<platform>.md` | The posts, with the edits in them. The top of `src/story/posts.ts` explains the format. |
| `OUTPUT_DIR/<workspace>/stories/<id>/story.yaml` | What may be said (`can`), what may not yet (`cannot`), and the questions. |
| `OUTPUT_DIR/<workspace>/stories/log.jsonl` | The owner's answers, approvals and change notes. |

The small local team (`src/team/`, the Team page) follows these same rules and may have written some drafts or the guide.
A guide that ends with "Kept by the team, from your edits." is made again from all edits each time. When you improve it by
hand, remove that line: then the team only adds to it. When you change a rule here, change it in `src/team/` too.

## 1. Learn

```bash
npm run edits -- <workspace>
npm run edits -- <workspace> <platform>
```

The first counts the edits per platform. The second prints one platform's edits not learned yet, already netted: an
undone edit is gone, and a line changed twice is one change. Read the notes in `log.jsonl` for that post too. If there
is nothing new, go to step 3 with the guide as it is. Never invent a preference.

For each edit, ask what it does for someone scrolling past:

- **Opening**: did the first line become a question, shorter, more about the reader's own day?
- **Words**: a formal word became a spoken one, English became Burmese or the other way, a term was respelled.
- **Shape**: lines split or joined, emoji or hashtags added or dropped, a different ending or invitation.
- **Picture**: fewer words, another word highlighted, a line moved from the picture to the text.
- **Cuts**: what the owner finds unnecessary.
- **Facts**: the post claimed something wrong. Correct it in every platform's post and in `story.yaml`. It is not style.

How sure to be:

- **Three or more edits agree**, or a name or spelling was changed even once: a rule.
- **One or two edits**, with a reason that could come up again: a "maybe". Try it lightly in the next post.
- **A newer edit contradicts a rule**: the newer one wins.
- **An edit that only fits its own line**: leave it out.

A lesson stays on the platform where it was made. Only spellings, names and facts go to all of them. When the same
change was made on two platforms, write it in both guides.

## 2. Update `voice-<platform>.md`

The owner reads this, so write short, plain English with their own lines as examples. Keep it under about 25 lines.

```markdown
---
learned: "<the date the command printed last>"
---

### Always

- **Short name for the rule.** What to do and why it works here. Before: … After: …

### Maybe

- What was seen once or twice, and where.
```

Copy the before and after lines exactly and write a new line as " / ". Set `learned` only once every printed edit has
been considered, because it hides them from the next run. Keep each list item on one line.

## 3. Write the posts

1. Read `story.yaml` and its answers. Say only what `can` or an answer proves. No numbers, savings, users or client
   names without one. If a needed fact is missing, leave it out and say so in the report.
2. Read `platforms.yaml`, each platform's guide, and the last post there that was edited or approved.
3. Write each post from the story for its own platform. Do not write one and shorten or translate it: that is what makes
   posts look the same everywhere. Burmese avoids words that tell the speaker's gender.
4. The picture carries one thought. First paragraph = headline, two or three short lines, with `**…**` on the words that
   matter. A second short paragraph is enough support.
5. A picture is a clean, settled poster in frosted glass, inspired by the product. The owner does not want screenshots,
   red labels, errors or warnings: they look unfinished. Show the calm result. Write the `scene` for the headline
   (`flow`, `stack`, `sum` or `list`, see `src/story/picture.ts`), in the platform's language, with very few words. It may
   only show what the product really does. When it holds example amounts or names, set `small: Made-up data`.
6. Draw and look:

```bash
npm run posts -- <workspace>
```

Open every new picture and check it: no word left alone on a line, nothing cut off, the glass readable on a phone. Then open the
page. Drawing is local and free. Do not use a paid image or text service unless the owner asked for it in this session.

Never change a line the owner edited or approved unless they ask. A changed post must be approved again.
Never approve, post, or answer the permission question for the owner.

## Planning the next posts

The Plan page shows what goes out next. One idea is one folder, `stories/<idea>/story.yaml`, with `of: <project>`, the
platforms in `for`, a suggested `day`, a short `why`, and in `can` the facts it stands on. Its evidence pictures sit
beside it, for you and the owner, never in a post, and its posts in `posts/`, written as in step 3. Start from the free facts, not from general advice:

- Only plan what a project really does. Run it with made-up data and see it before writing it down.
- Read the plan first. Do not repeat an idea, and read `log.jsonl` for what the owner set aside: that is taste too.
- One idea says one thing. If it needs two pictures to explain, it is two ideas.
- Suggest a day after the last one in the plan. The owner's own choice of day is in `log.jsonl` and always wins.
- A project without facts or screenshots gets no posts. Its open questions already stand on the page.

## 4. Report

In a few plain lines: how many edits you learned from on each platform, the new rules in the owner's own words with one
example, any "maybe" you tried, and anything you left out for lack of proof. Fewer edits per new post means it works, so
give that number when there are two posts to compare.
