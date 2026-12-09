---
name: imp-feature
description: Lead the user through the design phase of one feature (behavior added or changed), from the story through what we must learn, what is being built and the design of how, to the user's dated go-ahead in one design record on the feature's branch, then hand off to whoever builds. Builds nothing. Use when the user says "imp feature", or asks to build, plan, design or start a feature in a repo on Impatient Programming, since the session comes before every build. Not for a feature whose design record already holds the go-ahead (it is built from the record), a bug (the repo's bug steps) or a chore (no behavior change). Reads its values from the repo's AGENTS.md and the files it names; where they say more, they win.
---

# imp-feature: the design phase of one feature, with the user

This skill leads the user and one agent from the story to a dated go-ahead, then hands the work to whoever builds. It has two parts. What is being built (stations 1, 2 and 3, and the go-ahead at station 5) is done with the user every time. The design of how (station 4) is worked through with the user step by step. Every feature gets the session, at every size; size changes how much a station says, never whether it happens. The skill fixes each station's exit and what must exist at the end; how the conversation runs inside a station is found by working with the user, not written here.

Stations 2, 3 and 4 are one loop with no fixed order inside it: going back costs a sentence. Two things are fixed. Whatever station 4 finds that would change what is being built goes back to station 3 and to the user. Every exit holds before the go-ahead.

Three refusals hold throughout: you decide no product choice, you build nothing before the go-ahead, and you keep no spike code. "Building" means any change in the repo other than the design record and an agreed chore. Commits to the design record are not building; a spike leaves no change in the repo.

**The design record.** Everything this phase produces lives in one file with its pictures, at the place the repo names, otherwise `docs/design/<branch name>.md` on the feature's branch. A page outside the repo needs the user's yes. The record is the branch's first commits: builders start from it, and it reaches the main line with the feature's presented change. Commit it at the end of each pass and whenever you find an edit of the user's in it, so a fresh session loses nothing. It carries the user's words, each dated when said; a who-chose line on each design decision; the user's confirmation of what is being built, in a line of its own; and the dated go-ahead. A product choice is one about the outcome, the scope, the criteria, or what the user or a user will see or do; everything else settled before the build is design of how.

**The confirmation is a line, not a turn.** One answer of the user's may carry both the confirmation of what is being built and the go, at any size, when it names both; an answer that does not name the statement cannot be credited as the confirmation. Ask for the confirmation on a turn of its own only before work that depends on it: a spike on the how, or options on the how (a spike on what is being built comes before the confirmation). After a change to the statement, ask for the new confirmation in the go-ahead's turn when the go is next.

**The trace.** One line per station: `<station> | <done, blocked, parked> | <record path, or the reason>`. Station 0 writes one line per value, in this order: `checks command` (with its prerequisite), `contract location` (where each lives now and the move-on-touch rule), `test directory`, `attribution rule`, `merge rule`, `design location`; each as `0 | <value name> | <value> (<file>:<line>)` or `0 | <value name> | missing`. The trace stays outside the repo: in the work item's plan with a Shepherd, otherwise in your reply. Before the go-ahead only the design record enters the feature's branch; a missing checks command or Contract convention enters as an agreed chore of its own, and the Contract file enters with the build. A restarted session begins at station 0 and reads the record again.

**Who acts.** One agent holds the conversation; with a Shepherd, that is the Shepherd. Helpers only run spikes, and only under the delegation permission and budget the user gave; without it you run them yourself, one at a time. Leave the user's checkout as you found it: work on a branch or worktree, and never stash, reset, clean or switch branches in it without a yes. Before any remote write, confirm which code-host account you act as.

**Spikes and mockups** belong to the station whose question they answer. One that bears on what is being built (a product choice, a criterion, an assumption the user would rule on, what a user will see) is part of station 3, and its result goes in front of the user before they confirm. One that bears only on how is part of station 4. Every spike runs the same way:

- one question, with the result that would decide it, written in the record before it runs;
- each in a throwaway worktree on a branch deleted with it, never pushed; several in parallel where the permission allows;
- two lines per spike in the record, with the evidence and the comparison;
- the code thrown away before the build starts, a prototype the user likes included; keeping any is the user's ruling, recorded with date and reason;
- never against production, and never with a helper choosing between the options.

**Size.** The stations are the same at every size; what scales is how much each says. There are no numbers: no count of options, no time limit.

| Station | S | M | L |
|---|---|---|---|
| One Question | May be "nothing to learn", with why | Answered from evidence | Several passes expected |
| What is being built | A few lines, in one text | Its own read; mockups where a screen changes; spikes where what to build is unclear | The same, and the first slice named |
| Design of how | Options only where a real choice exists | Options per decision; spikes where the how is unclear | The same; spikes expected, in parallel |
| Go-ahead | Folded into the one text | Its own read | May cover the first slice only |
| Builder's backbrief after | No | Yes | Yes |

In the smallest case, size S with nothing to learn, no screen and no real choice, you read the repo and answer the One Question before you reply, and stations 1, 3 and 5 fold into one text; station 4 is one line saying no design choice exists, and why. The one text holds the outcome and criteria stated back, "nothing to learn" and "no choice to make" with why, station 2's list, the statement of what will be built, the obligations by id, the permissions asked and the size. The user answers it in one turn: the reservation question, the permissions, that the statement is what they mean, and go or what to change; that answer accepts station 2's list. This holds only when no value station 0 needs is missing, no data access is needed, and the user says go without changing anything; otherwise each station takes the turns it needs.

## Station 0. Read the repo

- **You** read `AGENTS.md` and every file it names, and the Contract of each component the feature may touch, and take the six values. The merge rule is a grant whose text you can read, or explicit permission per change; it is read here only to show any grant at station 1.
- **The user:** nothing. A missing checks command, contract location, test directory or attribution rule is put to them at station 1, with what to add.
- **A missing Contract convention or test directory** goes to station 1 with a proposed shape: the file shape in `references/contract-file.md` and the paragraph in `references/agents-paragraph.md`, agreed before any file is created. Read them only then. Once agreed, the convention (the paragraph in the repo's agent instructions) is a chore treated as a missing checks command is, below; when both are missing they may travel as one agreed chore. The Contract file is not created in the session: the agreed shape, the agreed location and the obligation ids go into the design record. A Contract file with obligations before the go-ahead is building.
- **A missing checks command** is a chore, agreed with the user in one line and done on a branch of its own before the go-ahead. It reaches the main line as its own presented change, and the feature's branch is brought onto it, so builders have the command under them. Without a checks command there is no go-ahead: builders would have no "done". Separate test and lint commands are not one.
- **Produced:** the six station 0 lines in the trace.
- **Over when** each value is found or named missing.
- **You must not** take a value from memory or from another repo.

## Station 1. The story and the opening agreement

- **The user** says what they want and why, in any form, then answers one message.
- **You** reply once, with:
  - their words, and the outcome and criteria stated back;
  - the question: "which decisions do you reserve, and do you want to see the obligations before the build?" On a yes, they read each agreed obligation before the build. They may also ask you to explain how the core of the feature works, the mechanism it rests on, until they can say it back;
  - stated, not asked: the design of how is worked through with them step by step, and they may say that a kind of choice is yours, which is recorded in their words;
  - the permissions, each on its own: local edits and commits, a branch or worktree, push, opening a pull request, delegation with its budget, merge. Push does not imply a pull request. Data access is asked only where data matters. A missing permission parks the action it covers, not the independent work. Show any grant station 0 found; it stands for this work only once the user confirms it here;
  - the base revision, and a provisional size and blast radius, by the module's axes: "Blast radius is small or large: large when the change touches a migration that destroys data, authentication or permissions, deploy configuration or secrets; otherwise judge it from what the change can break and what reacts once it ships (scheduled jobs, notifications, reports, downstream consumers). Size is S, M or L: S, a few lines or files with their tests, an agent's minutes; M, several files and new tests, an agent's hours; L, many files or screens, a day or more." A merge that deploys does not by itself make the radius large;
  - each missing value from station 0, with its proposed shape; no attribution is added until the user answers;
  - what stays open until the go-ahead: the scope's edges and the period (the period or milestone the agreement covers).
- **Produced:** once the user answers, the design record, opened on its branch. Its head is the user's words and this agreement, dated, and it names the skill text the session ran: `imp-feature` and the git blob hash of the loaded `SKILL.md` (`git hash-object` on that file), which is the same wherever the text is installed.
- **Over when** the user confirms. A story that cannot be stated is not ready, and the work does not start: say so and stop.
- **You must not** put an outcome in the user's mouth, widen the story, present a solution as settled, or write to the repo before the permission exists.

## Station 2. The One Question

- **You** list what you do not know and answer it from evidence against the base revision: the code and, where data matters, authorized records, read only. Record what was learned (file and revision), what is still unknown, the assumptions left, the fences the feature touches with why each stands, and the established obligations and decisions the feature would change. Put the list to the user.
- **The user** adds unknowns if they have any, and strikes or adds to the assumptions they would want to rule on; those join their reserved decisions. They accept the assumptions left, or strike them.
- **Produced:** that list in the record.
- **Over when** each listed unknown shows an answer with its evidence, a spike question, or an assumption the user accepted. "Nothing to learn", with why, is an answer.
- **You must not** answer from memory, ask the user what the code can answer, touch production without the user's yes, or write an assumption as a finding.

## Station 3. What is being built

- **You** write the statement of what will be built into the record, in your own words: the outcome; the criteria; the scope, what is in and what is out; what the user or a user will see or do that they cannot today; and every product choice, each marked as made by the user, with their words and the date, or as open. Where a real product choice exists, show the options, each with what it gives and what it costs, and your recommendation marked as such. Where a screen changes, show mockups. Where a question about what to build cannot be answered by reading, run a spike and put its result in front of the user.
- **The user** picks, rejects, asks for another option or a mockup, and edits the record or dictates. They may build a prototype themselves. Then they confirm the statement, or say it back if they prefer.
- **Produced:** the statement. Per product choice, the options, the chosen one, and the user's words with the date, written when they say them, never later from memory. A chosen mockup as a picture, with a note of what in it is agreed. The user's confirmation, in their words and dated, in a line of its own.
- **Over when** the confirmation is recorded, no product choice is open, and each spike on what to build is answered or dropped with a reason.
- **If the statement changes later** (station 4 sends something back, or the user changes their mind), the change is a dated line, and the user confirms the new state.
- **You must not** decide a product choice, turn the user's "maybe" into a decision, delete a rejected option, show one option where a real choice exists, or record a confirmation the user did not give.

## Station 4. The design of how

- **You** put each design and architecture choice into the record wherever a real choice exists, with the options, what each gives and what it costs, and your recommendation marked as such. A rejected option stays, with its reason. For a question about how that reading cannot answer, run a spike. Offered, not required: ask of an option what the next two features would find hard in it.
- **The user** picks, rejects, asks for another option, and looks at what a spike showed. They may say that a choice, or a kind of choice, is yours to make; it is recorded in their words.
- **Produced:** per decision, the options, the chosen one, and a who-chose line: the user, with their words and the date; or you, with the user's words that handed you that kind of choice. Per spike, the question, the result and the evidence.
- **Over when** each design decision shows who chose it, each spike's question is answered or dropped with a reason, and the list of unknowns has nothing open.
- **You must not** choose silently: a real choice is shown to the user as a choice unless they said that kind is yours. You must not spike without a stated question, carry spike code into the build, or let a design choice change what is being built: that goes back to station 3.

## Station 5. The go-ahead

- **You** draft the record's closing block:
  - the statement of what will be built in its last state, and anything that changed in it since the user confirmed it;
  - each change to the opening agreement: the scope, the criteria, the reserved decisions, the period, the final size and blast radius;
  - the design choices you made because the user handed them to you, listed as your proposals, so the record shows them as yours and the go as covering them;
  - the obligations by id, one sentence each, each saying what must hold and not how;
  - the established obligations and decisions the feature changes, old and new;
  - the fences and why each stands, and the assumptions left;
  - a recheck of the evidence for any file that changed under the base revision.
- **The user** reads, changes what is wrong, and says go.
- **Produced:** the block, with the user's go in their words and dated.
- **Over when** the go is recorded, before any build commit.
- **After it,** any change to the record is a dated line in the file with its reason. The file then shows what was agreed and what came later, whatever a rebase or a squash does to its commits.
- **You must not** record a go the user did not give or read silence as one, leave a product choice unconfirmed by the user (it blocks the go-ahead), write an obligation that says how and not what, or build before the go.

## Station 6. The hand-off

- **You** point whoever builds at the design record: it is the hand-off. The user's decisions are quoted from it, never retold. A brief for a builder is written as pointers to the record. About the build this skill says two things: pins "exist before the changing commit"; and where the repo had no Contract, the first Contract file is the build's to create, at the location the record gives.
- **The transcript is kept,** out of the repo, and you say where: beside the work item where there is one; otherwise wherever the harness already keeps it.
- **The user:** nothing new; their decisions are in the record.
- **Produced:** the builder's pointer to the record, and the trace's last line.
- **Over when** the builder has the record's path and the go-ahead's date, and each spike's worktree and branch is deleted, unless the user ruled to keep one (recorded with date and reason).
- **You must not** add a requirement the record does not hold, or build inside the session unless the user says you are pairing (the user driving you directly).

After the hand-off, the builder works from the record and the repo's own instructions. On M and L the first check is the builder's backbrief, made from the record alone by a builder who was not in the session; a difference that touches a decision of the user's returns to the user.
