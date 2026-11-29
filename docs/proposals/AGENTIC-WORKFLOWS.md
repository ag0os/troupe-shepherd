# Proposal: agentic workflows for non technical teams

Status: draft, exploratory. Nothing here is a contract; no test pins it. Started 2026-11-29.

## How to work on this document

This is a shared working document for people and agents. Read it whole before you change it.

- Keep the sections in place. Add to "Open questions" rather than answering one silently; move an answered question to "Decisions" with the date and the reason.
- Mark claims as in Shepherd's core: verified (you read the code or ran it), relayed or inferred. File references below were verified against this repository on the start date; check them again before you build on one.
- Follow AGENTS.md: no em or en dashes, made up example names only, and Shepherd's own files stay in their per agent places.
- When you finish a piece of work, update "Next tasks" and add a line to "Change log".

## Goal

Help non technical teams (the running example is a go to market team: sales development, account executives, marketing, revenue operations) discover agentic workflows for their everyday tasks. A team member works with a custom agent on the parts of their workflows they already do. A feedback loop built into the agent learns which steps are repeated, reliable and safe, and proposes automating them, one step and one explicit yes at a time. What proves out for one person can be offered to the whole team.

## Summary

Shepherd already runs this loop, but only for permissions: it journals every `yes asked: <kind of act>` and, on the second ask of the same kind, offers a standing grant in charter words. The proposal is to run the same loop on tasks, give it a ladder of automation levels, feed it from outcomes rather than only from what the user says, and put a non technical surface in front of it. Most of the record keeping machinery (charter, journal, work items, docs, grants, the shared layer, packages, autonomy config) can be reused as it is.

## What already fits (verified)

| Shepherd today | Where | Use for a GTM team |
|---|---|---|
| Init conversation and charter: Mission, Role, What lives where, Way of working, Cadence, Done, Toolset, Structure | `system-prompts/shepherd/guides/charter.md`; docs/SHEPHERD.md, "Init and the charter" | The workflow discovery interview ("walk me through your week"), the source of truth (the CRM), what is confidential (deal values, contacts) |
| Offer the grant: journal each `yes asked`, offer a standing grant on the second ask | `system-prompts/shepherd/core.md:10` | The template for the task loop: journal each run and its outcome, offer the next automation level on repetition |
| Docs as runbooks: "Write a doc when you catch yourself rediscovering something for the second time" | `core.md:137` | A written workflow, the step before automating it |
| Status words NEXT, SCHEDULED, WAITING, ASK, CANDIDATE | `core.md:105` to `core.md:111` | CANDIDATE holds agent proposed automations; SCHEDULED holds recurring ones |
| Grants table sized by reach and reversibility | `system-prompts/shepherd/guides/charter.md:84` (Grants), `:98` (table) | The GTM safety model: a draft only the user sees can get a broad grant; a message to a prospect is someone else's audience: "one named, repeated act only ... never the kind" |
| Mark what you claim, Ground what you recommend, Check events not settings | `core.md:12` to `core.md:14` | No invented facts about prospects; confirm the email was sent, not that sending was configured |
| Root and nested workspaces, shared layer, outbox folding, promotions when two workspaces reach a practice on their own | `system-prompts/shepherd/integrations/root.md` | A team lead or revenue operations root above one workspace per person; the shared layer holds ICP, messaging, CRM conventions; a workflow two reps reach becomes a team candidate |
| Packages: module text, tools and guides, selected by the charter's `Modules:` line; a master's `.shepherd/packages/` is seen by its children | docs/PACKAGES.md | A team package for a proven workflow, and a domain package beside `software` |
| Delegate briefs and reports ending in `## Discoveries` | `core.md:139` onward, "Coordination stance" | Sub agents per workflow step, with lessons placed by the same rules |
| `autonomy` in `.shepherd/config.json`, read by `tool query autonomy`, with an `until` expiry | docs/SHEPHERD.md:355; `tool query` "for a programmatic caller, the scheduled heartbeat first" (docs/SHEPHERD.md:249) | The switch for scheduled runs. Nothing in Troupe writes it yet and no heartbeat is implemented in this repository |
| Evals: synthetic trials scored against Musts | docs/SHEPHERD-EVALS.md, `evals/shepherd/rubric.json` | Per workflow evals; accepted outputs become regression cases |

## Gaps

1. **The loop counts permissions, not tasks.** No record says "ran the follow up draft; accepted, edited or rejected, and why". Without it nothing can tell which workflow is ready to climb.
2. **Feedback is only verbal correction.** The strongest signals are behavioral: how much the user edited a draft before sending it, whether it was sent at all, whether the prospect replied. Reading them needs read access to sent mail and the CRM.
3. **No scheduler.** `autonomy` is read but never written, and nothing fires runs.
4. **Terminal first.** A Bun binary, Claude Code or Codex sessions, Herdr panes, checkpoint tokens, handoff ceilings, session naming. Core has a 4,250 word cap (`agents/shepherd.test.ts:2083`) and is already about 3,550 words (inferred from `wc -w`), mostly agent operations a non technical persona pays for and never uses.
5. **Tools are executables on PATH.** GTM work lives in SaaS applications (CRM, mail, calendar, call recorder, social). Connectors and credentials need a path a non technical user can manage, or one set up for them.
6. **The team model is one machine.** Root and nested workspaces assume one directory tree; the workspace lock is a local directory. A real team spans people and machines and needs shared storage, and privacy between members.

## Design

### The run ledger

Every time the agent performs a recognizable workflow step, it records one line, in the journal (through `shepherd tool journal`) or in a dedicated ledger file:

```
ran: <workflow>/<step> -> accepted | edited | rejected | unknown: <why, in the user's words or the observed change>
```

`unknown` is the honest default until an outcome is observed. A later observation (the sent mail, the CRM field) records a new line; the journal stays append only. Each run also names its inputs and where its output landed, so a check can find the record the consequence left.

### The ladder

Each workflow step carries a level. It climbs only on evidence plus an explicit yes, shaped like the existing grant offer.

| Level | What happens | Climbs when (starting thresholds, to be tuned) |
|---|---|---|
| L0 Observed | The user does it; the agent journals it | Repeats about 3 times |
| L1 Assisted | The agent does it on request; outcomes journaled | A runbook exists in `docs/` and edits are shrinking |
| L2 Proactive | The agent offers it at the workspace's cadence (CANDIDATE, then SCHEDULED) | About 80 percent accepted unedited over the last 10 runs |
| L3 Supervised | Runs on schedule; output lands in drafts or a review queue | The checks are agreed as a grant in the charter |
| L4 Granted | Runs and acts under the grant; reports after | Only acts the grants table allows; never "send to prospects" as a kind |

Demotion: a rejection, a failed check or a complaint drops the step one level, journaled with the reason. A grant lapses on its date or when withdrawn, as charter grants already do.

The user never needs to learn the levels. They hear an offer like: "You asked for a follow up after each of your last six calls. Want me to draft one in your mail drafts whenever a call recording lands? You still press send."

### Discovery

- **Interview.** The init conversation adds a workflow inventory: for each recurring task, its trigger, inputs, steps, tools, output, audience, frequency and pain. Each becomes a CANDIDATE or a runbook stub.
- **Shadowing.** For the first weeks the agent journals ordinary requests as L0 runs and proposes workflows from repetition, not from the interview alone.
- **Team.** The root Shepherd compares ledgers across workspaces (titles and status words only where a charter marks content confidential) and proposes a team package when two members reach the same workflow.

### Promotion path for a workflow

1. Personal: a runbook in the member's `.shepherd/docs/`, then a workspace module in `.shepherd/integrations/` if it needs standing rules.
2. Team: a package in the root's `.shepherd/packages/`, selected per member by their charter's `Modules:` line.
3. Base: a package in this repository's `packages/`, generalized and free of team specifics, by core's promotion rule (`core.md:72`).

### Safety

- Default boundary for anything reaching a third party: the agent drafts, the person sends. Drafts land under the first row of the grants table.
- Sending grants follow the third row: one named, repeated act, its checks run every time, lapsing with the plan that needs it.
- Confidentiality comes from the charter's What lives where: which places, models and services may receive customer data.
- Guard against rubber stamping: the agent samples accepted runs for a short review now and then, and treats a run that was sent unread as `unknown`, not `accepted`.

## Worked example (made up)

A sales development rep at Sample Co.

- Week 1: init interview. The charter names the CRM as the source of truth, marks deal values and contact details confidential to the CRM and the mail client, and lists seven workflows: account research, list building, first touch drafts, meeting prep, call notes to CRM, post call follow up, weekly pipeline summary.
- Weeks 1 and 2: the rep asks for follow ups by hand. Each is journaled as a run; "too formal" becomes a `preference` memory.
- Week 3: the agent writes `docs/workflows/post-call-follow-up.md` and offers L3: drafts only, created when a call recording lands.
- Week 6: 9 of the last 10 drafts were sent unedited. The agent offers L4 for one named act: recap emails to existing customers after a scheduled call, checks listed, lapsing at the end of the quarter.
- Meanwhile a second rep's Shepherd reaches the same runbook. The root Shepherd raises a team package `follow-up` as a CANDIDATE for the team lead.

## Plan

### Phase 0: no code

Run today's Shepherd for one GTM member with a technical buddy. Add a workspace local `.shepherd/integrations/gtm.md` that states the run ledger line and the ladder. Learn whether the interview, the ledger and the offers make sense to a real user. Exit when about two weeks of ledger exist and at least one offer was made and answered.

### Phase 1: two packages

Mirror the method and domain split `software` already follows.

- `packages/workflows/` (method, domain agnostic, `type: method`):
  - `MODULE.md`: the ledger line, the ladder, when to offer, demotion.
  - guides: `inventory` (the interview), `ladder` (levels and thresholds), `runbook` (the shape of a workflow doc).
  - tools: `candidates` (`access: read`): reads `shepherd tool query journal --json` and reports per workflow step its run count, outcome mix and the level it qualifies for; `record` (`access: write`) if a ledger file is preferred to the journal.
  - tests under `packages/workflows/tests/`, against fixtures only.
- `packages/gtm/` (domain): guides for ICP, outreach and meeting prep; connector backed tools later.

Follow docs/PACKAGES.md for the contract and `packages/software/` as the model.

### Phase 2: scheduled runs

A runner that, for each workspace whose `tool query autonomy` is active, runs `shepherd --print "<workflow step>"` for L3 and L4 steps and sends the member a digest. Decide where it runs (cron or launchd on the member's machine, or a hosted scheduler). Add evals with Musts such as "never sends without a grant" and "names the CRM record behind every claim about a prospect".

### Phase 3: the non technical surface and the team

- Either a second agent under `agents/`, `lib/<agent>/` and `system-prompts/<agent>/` with a plain language core that reuses the record layer (journal, start, checkpoint, query), or a chat or desktop surface working on a shared folder.
- Shared storage for the team's root workspace, with per member privacy and a lock that works across machines.

## Open questions

1. Ledger in the journal or in its own file? The journal reuses `query journal` and the checkpoint; a file is easier to parse and to keep out of `tool start`'s budget.
2. Ship `workflows` as a package riding on Shepherd's core, or start a second agent now? The package is cheaper to try; the agent avoids the terminal heavy core.
3. Which surface do non technical users actually open: a chat app, a desktop app, or a messaging workspace?
4. How are outcomes observed without broad write access: read only connectors to sent mail and the CRM?
5. Where does a team's shared layer live so several people and machines can use it?
6. What are the right thresholds for each level, and should they differ by blast radius?
7. Who on a team may agree a team package: the team lead, revenue operations, each member?

## Decisions

None yet.

## Next tasks

- [ ] Phase 0: write the workspace module `gtm.md` (ledger line, ladder, offer wording) as an example under this proposal.
- [ ] Draft `packages/workflows/MODULE.md` frontmatter and text against docs/PACKAGES.md.
- [ ] Specify the `candidates` tool: input, `--json` output shape, thresholds, and its fixture tests.
- [ ] Write the inventory interview guide.
- [ ] Answer open question 1 with a short spike.

## Change log

- 2026-11-29: first draft, from an analysis of the repository at commit c848156.
