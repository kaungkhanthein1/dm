# The whole-book team: plan

Status: proposed 2026-12-25, changed the same day by the presenter: a smaller team, and approval of the plan for
every chapter. **No paid AI until the presenter says so (2026-12-25).** A first automatic team is built since 2026-12-25 (`src/team/`), on a free local model: it can write scene by scene, but this is off (`TEAM_WRITES`): the first model tried swapped who did what. The Reader and the AI Checker below are not built.
Since the same day the presenter manages a book on the Audiobooks page, and approves **one plan for the whole book**
instead of one per chapter; each script is still read and approved. The first book is **Dr Jekyll and Mr Hyde**, in four
parts, made by hand in Claude Code. This plan details section 3B and section 4 of
[CONCEPT.md](CONCEPT.md) for the whole-book line.

## 1. What it hands over

For each chapter: a spoken Burmese script the presenter can read aloud without opening the book.
For the whole book: one list of names, a cover, chapter titles, and a short trailer.

**Passes when:** the presenter says "I would record this", and a listener who finishes could talk about
the book with someone who read it.

## 2. The team

Three roles, one chapter at a time. Each is a separate AI step. The presenter stands between the first two.

| Step | Who | Sees | Hands over |
|---|---|---|---|
| 1 | **Reader** | The chapter text, and how the last chapter ended | Every scene in order with a quote, and a one-page chapter plan |
| 2 | **Presenter** | The chapter plan | A yes, or changes in plain words |
| 3 | **Writer** | The chapter text, scenes, approved plan, names, voice notes | The script, scene by scene |
| 4 | **Checker** | The chapter text, approved plan and script, not the Writer's reasons | A list of problems, or none |

**The chapter plan** fits on one phone screen: the opening line, the scenes that must stay, what to slow down on, what
to shorten, what needs explaining to a Burmese listener, and where the chapter stops.

**The Checker does two jobs**, so it does them as two lists, in this order:

1. Against the book: what is missing, changed, softened or invented, and what does not follow the approved plan.
2. As a listener: lines that sound translated, or are hard to follow with eyes closed.

- A script goes back to the Writer at most twice. If it still fails, dm stops and shows the presenter the open
  problems. It does not drop the chapter: a book with a hole is not a whole book.
- The Writer reads the chapter itself, not only notes. Retelling from notes would be a summary, which was ruled out.
- After the last chapter the Writer also drafts the titles, cover text and trailer. No extra role is needed.

## 3. What code checks, not AI

- Every quote stands word for word in the chapter (exists today).
- Every must-keep scene is present in the script, by its marker. Markers are hidden when reading aloud.
- Every name matches the list the presenter approved.
- The script is Burmese, with no stray letters from other languages.
- The length is within the agreed share of the chapter.
- The rights check and the token limit, before every AI call (exists today).

Code can prove a scene is present. It cannot prove the scene is told truthfully. The Checker looks for that,
and the presenter decides.

## 4. What the presenter does

1. **Once per book:** check the edition and rights, and approve the list of names.
2. **Every chapter, before writing:** read the plan in Telegram. Answer yes, or say what to change. dm shows the changed
   plan again. Nothing is written until the yes.
3. **Every chapter, after writing:** read the script. Corrections become voice notes for the chapters after it.

- The yes to a plan is also the go-ahead for that chapter's cost, so there is no separate approval of batches.
- dm may prepare plans for the next three chapters, so the presenter can approve them in one sitting. It goes no
  further ahead, because corrections should reach the next plans.
- If a change removes a scene the story needs, dm says so once and asks again. The presenter decides.

## 5. What exists and what is missing

| Part | Today |
|---|---|
| Text, chapter splitting, quote check, stop and resume, token limit, rights gate | Works. Reuse (`src/book/`) |
| Chapter notes | 4 to 8 points a chapter. Too thin for a retelling. The Reader replaces them with scenes and a plan |
| Plan approval | Missing. Telegram already has yes and no buttons to build on. An unanswered plan must survive a restart |
| AI model | One setting for everything. Writer and Checker need their own |
| Scripts | Nowhere to go. Save as files beside the Packs, so no database change is needed |
| Reading page | Works for Packs. The book page gets a chapter list that opens it |
| Backup | Does not include the output folder. Must be added before a full book is made |

## 6. The AI model

`.env` says `gemini-2.5-flash`. Google retired it on 2026-12-01 and now answers with `gemini-3.5-flash-lite`, a
small model described for "high-volume" simple work. No error is shown. Set the model by name, on purpose.

Spoken Burmese is the biggest unknown in the product, so the writing model is chosen by reading, not by price:
the same chapter from three models, unlabelled.

## 7. Cost, estimated

Measured on Crime and Punishment (Garnett translation): about 206,000 words, 41 chapters. Google's list prices on
2026-12-25, per million tokens in and out.

| Writing model | Price | One chapter | Whole book |
|---|---|---|---|
| gemini-3.5-flash-lite (what answers today) | $0.30 / $2.50 | $0.17 | about $7 |
| gemini-4-hydrogen | $1.50 / $7.50 | $0.58 | about $24 |
| gemini-4-carbon | $4 / $20 | $1.55 | about $63 |

Assumes a retelling a third as long as the book, one rewrite per chapter, 97,000 tokens in and 58,000 out per
chapter, thinking included. The smaller team saves under 10%, because writing the Burmese is most of the cost. There is no past usage on file to check this against. The real figure could be half or
double. The test in step 2 replaces these numbers with measured ones.

At that size the current limit of 800,000 tokens a run stops after about 5 chapters. Keep it.

## 8. Order of work

Each step must pass before the next one starts. Steps 1 to 4 use paid AI and wait for the presenter's go-ahead.

0. **One chapter by hand, no paid AI.** Claude Code follows the three roles in a working session, not through dm's
   AI key: a chapter plan, the presenter's yes, the script, the check. Passes when the presenter would record it. This
   tests the plan, the length and the voice. It does not show whether dm's own model can write Burmese.
1. **Set the model and prices.** Passes when a run shows its real cost in dollars.
2. **One chapter, three models.** The Reader makes one plan, the presenter
   approves it, then all three models write from that same plan. Passes when the presenter would record
   one of the three. If none passes, stop: more code will not fix the Burmese.
3. **Voice.** Correct that chapter, then make chapter 2. Passes when the old corrections are not needed again.
4. **The book, a few chapters at a time.** Names list, reading page, backup, then titles, cover text and trailer.

## 9. Risks

- **Burmese quality.** Step 2 exists to find out for a few dollars.
- **One Checker, two jobs.** It may catch less than two would. In the test, the presenter notes what it missed. If it
  misses real problems, split it in two.
- **The presenter becomes the bottleneck.** A 41-chapter book needs 41 plan approvals. This is another reason for the
  first full book to be short.
- **Rights.** The original, the translation and Myanmar law are separate questions. A public text online does not
  answer them. Ask Legal before publishing.
- **Drift.** Over 41 chapters, names and tone slide. The names list and voice notes go into every chapter.
- **One provider.** All roles depend on Google. The client accepts any OpenAI-compatible service, so the way out is
  open, but a changed model must pass step 2 again.

## 10. Decisions for the presenter

1. **Length.** Proposed: about a third of the book. Crime and Punishment would be about 7 hours instead of 22.
2. **First book.** Proposed: use its first chapter for the test only. For the first full book, choose something
   much shorter.
