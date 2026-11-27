# Guide: open decisions, defaults and parking

These moves exist only under core's subsection "Open decisions". If your prompt has no such subsection, you launched before it: add the fields, take no default.

Core has the rules. This guide has the entry's shape, worked examples and the steps for each move. The names in the examples are made up.

## The entry

An open decision is one `ASK` entry in `CURRENT.md`, never only a line under Next session or in a STATUS, and never a `WAITING` on the user. Its question and options come first, complete enough to answer without opening anything. Its fields follow, each `label: value`, at the start of an indented line or after a semicolon:

    - **ASK** [receipts](work/in-progress/receipts/STATUS.md): which mail provider sends the receipts: Alder, the one in use, dearer; or Birch, cheaper, with a two day migration
      since: 2026-03-02; asked: 2026-03-02
      stops: the receipts item; nothing else
      default: 2026-03-04 stay on Alder (one settings line, nothing sent yet)

| Field | Holds | Read by |
|---|---|---|
| `since:` | the day the decision was first put to the user | `tool check` |
| `asked:` | the day of each message that raised it; two asks on one day are that day written twice | you, for the two ask limit; `tool check`, for a park |
| `stops:` | what is held behind it, or `nothing` | the user |
| `default:` | a date and what happens then, or `none:` and why it waits | `tool check` |
| `parked:` | the day you stopped asking | `tool check` |

Labels are lowercase, dates are `YYYY-MM-DD` from `date`, and the first use of a label in an entry is the one that counts.

A choice a module already leaves to you, such as an implementation choice that goes ahead as a proposal in a pull request, is not an open decision and gets no entry. Once such a choice is open in a pull request, only the user settles it.

## What counts as an ask

An ask is one message that puts the decision to the user: the first full question, or any later message that raises it, a closing line of open items included. Two mentions in one message are one ask. It counts only when it reached the user: in a session they are using, or through the channel the charter's Cadence names. A message to another agent to pass on counts once that agent confirms it did. Record the day of each ask in `asked:`.

## Choosing the default

Name a default only when all of these hold: the recommendation rests on a record or a check you can name (core, "Ground what you recommend"); you can undo it yourself in minutes; undoing it loses nothing and spends nothing; and taking it changes nothing and shows nothing outside the machine, whatever a grant covers.

- Cheap to reverse: a wording, a file layout, a library choice on a branch not yet in a pull request, the order of the work, which of two drafts to carry forward while both are kept.
- Not cheap, so `default: none`: anything sent, posted, pushed, paid, booked, deployed, published, merged or deleted, with or without a grant; an open choice in a pull request; a change to the charter, a module, the workspace configuration or a grant; a migration, or anything that discards data; a choice that you or others will build on before the user is back; anything that rests on a default the user has not yet acknowledged; a decision the charter or a plan reserves; a question of the user's taste or judgment, or one they said they would decide.

The date leaves the user one whole working day after the ask: asked on a Monday, Tuesday is theirs and the default is dated Wednesday; asked on a Friday, it is dated Tuesday. Working days are the ones the charter's Cadence names, otherwise Monday to Friday. Say the default and its date in the ask itself: "Unless you say otherwise, on Wednesday 2026-03-04 I stay on Alder."

When the user defers a decision to a date of their own ("after the meeting on the 10th"), write `default: none until YYYY-MM-DD: <their words>`. `tool check` stays silent on it until that date. Use this form only for a date the user named.

## Taking a default

`tool check` warns on a default from its date, and `tool start` shows the warning. Being listed is not the permission; core's rule is, and these are its steps.

1. Confirm the user has taken a turn in this workspace since the ask and left it unanswered. A turn is any message from the user to a Shepherd of this workspace. If none came, wait; a user who has not been here has not been silent. When they take a turn without answering, journal `seen, unanswered: <question>`, so a later session can tell.
2. Confirm that nothing the user said since bears on it. An answer you missed is not silence, and neither is "let me think about it".
3. Confirm the ground still holds, and that it rests on no other default they have not acknowledged. If either fails, do not take it: date it again once, with the reason in the entry, or set `default: none`. A default that would move a second time becomes `default: none`.
4. Do it.
5. Journal `default taken: <question> -> <option>; since: YYYY-MM-DD; undo: <how>`.
6. Replace the entry with what follows from it, and where the item's STATUS records the choice, mark it `(default, YYYY-MM-DD)`.
7. Open your next message to the user with one line: what you took, on what date, and how to undo it.

If the user reverses it, undo it and journal `default reversed: <question>`.

## When the user answers

Journal `decided: <question> -> <option>; since: YYYY-MM-DD`, then replace the entry with what follows from it. The journal line is what lets a review count how long the decision waited, since the entry and its `since:` leave CURRENT.

## After two asks

An inherited entry keeps its count: a new session does not start again at zero, and tests the question before spending an ask on it (core, "An inherited open question is a claim").

After the second ask with no answer, stop raising it:

- With a dated default: it is taken on its date, by the steps above, not sooner.
- With `default: none`: park it. Put the whole question, each option with what it costs, your recommendation if you have a grounded one, and the evidence in the item's STATUS under `## State`, or in the entry itself when it has no directory. Add `parked: YYYY-MM-DD`. From then on leave it out of every message, closing lines included.

      - **ASK** [invoice-layout](work/in-progress/invoice-layout/STATUS.md): which invoice layout goes to the client: the compact one or the itemised one
        since: 2026-03-02; asked: 2026-03-02, 2026-03-05
        stops: the first invoice run
        default: none: the client sees it
        parked: 2026-03-05

A parked decision comes back in three cases only: the user asks what is open, and you give it whole; what it stops turns urgent, and you say once what changed; or the charter's Cadence names a regular report, and it appears there once. Where the charter names no such report, there is no third case.

## At the checkpoint

The checkpoint compares CURRENT line by line, so a field you changed (a day added to `asked:`, a default dated again, a park) shows as a dropped line beside any line you really removed. Read the list for what matters: a `SCHEDULED` entry, a whole `ASK`. The reason you give `--accept-dropped` names each entry that left and why ("field updates on two open decisions"). Never accept a list you have not read because most of it is fields.

## Older entries

An entry written before these fields existed is still read as an entry. When `tool check` warns on an older entry, add `since:` and `asked:` from the journal; when it does not show them, use the oldest date the record gives and add `(by the record)`. Test that the question is still open (core, "An inherited open question is a claim"). With two or more asks recorded, park it and send no message. Otherwise name a default only in the next message that raises the question on its own, never in a list of entries, and write `default: none: not yet named` until then. An open decision that lives only under Next session, in a STATUS, or as a `WAITING` on the user gets an `ASK` entry when you next touch it.
