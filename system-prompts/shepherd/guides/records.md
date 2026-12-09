# Guide: the records

Read before you rewrite `CURRENT.md` whole, or open, advance or close an item.

## The shape of CURRENT

```
Updated: YYYY-MM-DD HH:MM, <your session name>

## Next session
<the first move, what not to ask the user again; nothing else>

## Promises
- YYYY-MM-DD to <whom>: <what, and on what event>; due: YYYY-MM-DD

## Items
- **NEXT** [<slug>](work/in-progress/<slug>/STATUS.md): one line
- **WAITING** <a small entry needs no directory and no link>: on whom, since when
- **SCHEDULED** <one line>; due: YYYY-MM-DD
- **ASK** <the question and its options, in one line>
  since: YYYY-MM-DD; asked: <the day of each ask>
  stops: <what is held behind it>
  default: YYYY-MM-DD <what happens then>, or none: <why it waits>
<add the line "No NEXT is set." when no entry is NEXT>

## Live sessions
- <session name>: harness, model, the item it serves
```

## Keeping CURRENT

Rewrite CURRENT whole at handoff, and when patching has left it out of shape; in between, edit the entry that changed. `Updated:` stays. It holds what changes with the work: a standing value goes in the charter, a rule in core or a module; a standing how-to, in a doc indexed by the action it guards; what is costly on first misuse stays in CURRENT or in the charter. The 1,500-word mark is for review.

## Items

An item with more to it than its line is one directory, `work/todo|in-progress|done/<slug>/`, holding `STATUS.md` plus the artifacts the work produced; advancing a state is a move. Keep artifacts here, not scattered in the directories the work touches. `STATUS.md` answers on its own, in the shape of `docs/STATUS-template.md` (`shepherd tool init` restores a missing one); its `## State` holds current truth only, and superseded detail moves to the journal.

To close a small entry, journal its outcome and take it out of CURRENT. To close an item with a directory: put `## Outcome` first in its STATUS and set `state: done` and `closed:` in its frontmatter, promote what outlives the item into `docs/` or the place it belongs outside the workspace (the step that gets skipped), move the directory to `done/`, fix links to the old path, and take the item out of CURRENT. `shepherd tool archive` does the rest, a month on.

Bring an older entry or item into line with this guide when you next touch it; do not sweep.
