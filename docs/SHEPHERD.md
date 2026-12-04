# Shepherd

Shepherd is an executive assistant and manager for day to day work. It runs in any directory, fills in for the user on routine work, manages terminal sessions and other coding agents (through Herdr when available), talks to co sessions over inter agent messaging when the harness supports it, and keeps persistent state in the launch directory so it improves at a workspace over time.

## Usage

```bash
shepherd                          # interactive session in the current directory
shepherd "triage my morning"      # with an initial message
shepherd --cwd ~/work             # run against another root
shepherd --backend codex          # use Codex instead of the default Claude backend
shepherd -n <name>                # name a new Claude session
# Codex: start it, then use its rename dialog.
shepherd --print "status report"  # one-shot, non-interactive
shepherd --show-prompt            # print the composed prompt, don't spawn
shepherd -- --resume SESSION_ID   # pass a backend flag through
shepherd -- -n session-name       # pass a backend short flag through
```

The declaration is `agents/shepherd.md`, paired with the `agents/shepherd.ts` extension. Its flat path produces the plain `shepherd` binary. Rebuild with `bun run compile -- shepherd` or `bun run compile:all`.

Framework flags such as `--model` go before `--`. Backend flags such as `--resume`, `--permission-mode`, and `-n` go after a standalone `--` and reach either selected backend verbatim. In print mode, the prompt must go before `--`; tokens after it are backend flags, not the prompt. `-h` and `--help` print generated help.

`--show-prompt` launches no backend. It prints the selected backend, system prompt, initial prompt, and final argv in the standard preview envelope. Print mode buffers backend output and writes it after the backend exits.

## Prompt composition

The session prompt is layered, in order:

| Layer | Source | Baked in |
|-------|--------|----------|
| Core | `system-prompts/shepherd/core.md` | yes |
| Built in integrations | `system-prompts/shepherd/integrations/*.md`, those that apply to this launch | yes |
| Inherited integrations | `.shepherd/integrations/*.md` of the nearest enclosing workspace (a parent directory with its own `.shepherd/`) | no, read at launch |
| Workspace integrations | `.shepherd/integrations/*.md` in the launch directory | no, read at launch |
| Workspace charter | `.shepherd/charter.md` in the launch directory | no, read at launch |
| Session context header | generated (cwd, state dir, local date, backend, model and handoff ceiling, session name, Codex home when selected, terminal host, enclosing workspace, workspaces beneath, charter status, loaded modules) | no |

The line beside Backend gives the selected model and its handoff ceiling, for example `- Model: gpt-5.6-sol; handoff ceiling: 80% of context window; delegates: Claude 45%, Codex 80%, other backends 45%`. The launcher uses the framework `--model`, `-m` or `--model` after `--`, Codex `-c model=...` or `-c model="..."`, interactive Codex configuration, or a declaration model. The same line lists resolved family ceilings for delegates and any exact model overrides, so a coordinator can look up a delegate's ceiling without seeing its session. Model flags take precedence over Codex configuration assignments. When none selects a model, the CLI decides: the header says `backend default (unknown)` and uses the backend ceiling. Resumes and forks without an explicit model say `saved conversation (unknown)`; their saved model is not available to the launcher. Hand off before quality degrades, at the header's ceiling, and check usage periodically through the host: with nothing mid-flight, a handoff at the ceiling to the same harness and model runs on a standing word and the user is told after, while any other handoff, and every handoff where the charter withdraws the standing word, waits for the user's go ahead.

On new interactive launches the header has a `Session name` line; resumes emit no such line. The line uses these wordings (with `forge-1006` as the example name):

- Launcher-named: `- Session name: forge-1006 (set by the launcher: use it as it stands in CURRENT.md and in messages, do not rename yourself)`
- `-n` after `--`: `- Session name: forge-1006 (given at launch: use it as it stands in CURRENT.md and in messages, do not rename yourself)`
- Codex: `- Session name: not set (Codex takes no name at launch: name it with its rename dialog, suggested forge-1006, then record the name the host reports)`

Interactive Codex launches also have a `Codex home` line.

Every launch and every preview, a resume and a fork included, has one `Terminal host` line after those lines and before `- Enclosing workspace:`. It names the host the launcher detected (see Terminal host below): `- Terminal host: Herdr (TUI), pane w3:p12`, `- Terminal host: herdr-core, terminal t7`, or `- Terminal host: none`. A TUI session without `HERDR_PANE_ID` reads `pane unknown`. A terminal that sets `HC_TERMINAL_ID` but fails the core proof reads `none (HC_TERMINAL_ID is set: <reason>)`, with the reason detection gives, on one line. When both hosts' variables are present the line ends with `; both Herdr and herdr-core variables are set here (shepherd tool doctor says how to clear that)`. Detection never blocks a launch: a failed proof is none. With `HC_TERMINAL_ID` unset the launcher reads variables only; with it set outside a Herdr TUI pane, each launch and preview asks the core for the terminal's record (`terminal.get`, on each socket in turn until one answers) and, for a live record, walks up the process chain with `ps`.

The charter comes after every module to supply this workspace's agreed values in their declared slots. Modules stay authoritative about what a capability can do and about their safety rules.

An enclosing workspace lets a group of workspaces share one layer: put them in subdirectories of a workspace whose `integrations/` holds the shared modules, and each one inherits them, with no copies or links. The extension also adds that workspace's real `.shepherd/` path as a readable directory, so the modules can point at reference files there. A local module that resolves to the same file as an inherited one is skipped.

### Built in modules

One module loads into every Shepherd and checks its own availability at run time, which keeps the prompt harness agnostic. The launcher adds the others only when they apply, so no Shepherd spends prompt on a module that would tell it to skip itself.

| Module | For | Loaded when |
|--------|-----|-------------|
| `herdr.md` | Running commands and agents in Herdr panes | the launcher finds the session in a Herdr TUI pane (header: `Terminal host: Herdr (TUI)`) |
| `herdr-core.md` | Running commands and agents in herdr-core terminals | the launcher finds the session in a core terminal (header: `Terminal host: herdr-core`) |
| `inter-agent.md` | Messaging other agent sessions | always; checks for messaging tools itself |
| `nested.md` | Living under an enclosing workspace's shared layer | an enclosing workspace exists and publishes at least one module |
| `root.md` | Keeping that shared layer, and acting as the user's assistant across workspaces | workspaces sit beneath the launch directory |
| `software` package (`packages/software/MODULE.md`) | Coordinating work that changes code; carries the `publish-check`, `contract` and `builder-hooks` tools and four guides | the charter has the line `Modules: software` |

- **Nested.** A parent directory that has a `.shepherd/` but no `integrations/*.md` shares nothing, so it is named in the header and `nested.md` stays out.
- **Root.** The launcher walks down from the launch directory for directories with their own `.shepherd/`, does not look inside one it finds, skips hidden directories, `node_modules` and symlinks, and stops three levels down. The header lists what it found as `- Workspaces beneath: <relative paths>`, or `none within 3 levels`. A further header line, `- Gated modules loaded: <names>` or `none`, shows which of `nested`, `root` and the selected packages this launch loaded, so a misspelt `Modules:` line is visible.
- **Software.** Nothing on disk says what a workspace's work is, so the charter declares it: a line of its own reading `Modules: software`. Init names the module when it reaches the charter's Structure section. An existing charter needs the line added, with the user's agreement like any charter change. Software is a package (see [PACKAGES.md](PACKAGES.md)): its text is read from `packages/software/MODULE.md` in the binary's checkout at run time, and a selected package's tools and guides are listed in the header as `- Package tools: ...` and `- Package guides: ...`.

## Init and the charter

A fresh workspace is deliberately generic. On first launch Shepherd runs an init conversation with the user to agree the mission, Shepherd's role, what lives where and what is confidential, the way of working, the cadence, what done means, the toolset (for example gh and project tooling), and any structure the workspace needs, then records the agreement as `.shepherd/charter.md`. The charter loads into every session and supplies agreed values; renegotiate those values rather than drift from them. A workspace can be any shape: one project, several, a coordinator of coordinators, internet chores.

The charter has one section per init topic: Mission, Role, What lives where, Way of working, Cadence, Done, Toolset and Structure. Core names the topics; the questions each one settles and the charter's skeleton are in the `charter` guide, which Shepherd reads with `shepherd tool guide charter` before it starts the conversation. The charter opens with `Agreed YYYY-MM-DD` once the user confirms it. The Toolset names tools, never models or accounts, and standing values agreed later go into the charter and rules into core or a module, never into `CURRENT.md`. A charter agreed before this skeleton stands as it is.

## Self evolution

Shepherd improves its own operating instructions over time, gated by agreement rather than capability:

- Memories, journal, and docs are written freely.
- Changes to `charter.md` or `.shepherd/integrations/*.md` are proposed first and applied once the user agrees, with the reason journaled.
- Ways of working that prove out across workspaces get promoted into the base (below) with the user's agreement. Promoted modules must stay self gated and free of workspace specifics.

## Extending Shepherd

- **Framework wide**: add a package to `packages/`: a directory holding `MODULE.md`, and optionally `tools/` and `guides/`, as [PACKAGES.md](PACKAGES.md) describes. Base packages are read from the checkout at run time, so no recompile is needed, and a charter loads one by naming it on its `Modules:` line. The five built-ins (`herdr`, `herdr-core`, `inter-agent`, `nested`, `root`) stay embedded as text imports.
- **Shared layer**: a master workspace may hold packages in `.shepherd/packages/`; the workspaces beneath it see them, each where its charter names them.
- **Per workspace**: drop a `*.md` module into `.shepherd/integrations/` in that directory, or let Shepherd write one during init. Loaded on next launch, no recompile. Local modules are appended after built in and inherited ones and may extend or override them; the charter comes last.

### Module format

Workspace integrations can remain plain Markdown indefinitely. Legacy modules load unchanged and receive an informational `module-frontmatter-missing` finding. Annotated modules start with strict YAML metadata:

```yaml
---
name: shared
type: domain
description: Shared reference files and conventions
budget: 250
charter-keys: {}
---
# Shared conventions

The prompt body starts here.
```

Recognition has a reserved signature: line one must be exactly `---`, and the first nonblank line after it must start at column zero with one of the eight field names below followed by `:` and whitespace or end of line. A `#` line before the first field makes the file legacy; comments after the first field remain valid YAML comments. Both LF and CRLF work. A matching opener with a later complete `---` line is annotated; the first such line closes the metadata. Everything through that delimiter's line ending is stripped, preserving every subsequent body byte, including blank lines and trailing whitespace. With no closing delimiter, a matching opener is malformed and the file is skipped. Any other opener is a legacy thematic break, even when a later `---` exists. For example, `---` followed by `# Title` or ordinary prose loads whole. Reserve the field signature for metadata rather than opening legacy prose with it.

| Field | Meaning |
|-------|---------|
| `name` | Required string matching the discovered filename without `.md`, including a symlink's discovered name rather than its target name. |
| `type` | Required descriptive value: `capability`, `method`, `role`, `domain`, or `persona`. |
| `description` | Required nonblank string with no newline. Used by checks, not inserted into prompts. |
| `applies-when` | Optional strict predicate mapping; absent or empty means eligible everywhere. |
| `provides` | Optional single slot identifier; providers load only when selected. |
| `default` | Optional boolean, false by default. May appear only with `provides`. |
| `budget` | Required positive safe integer in prompt words. Overruns warn without truncating or preventing loading. |
| `charter-keys` | Optional mapping, empty by default, of owned namespaced keys to `required` or `optional`. Metadata is validated here; charter values are parsed for `shepherd tool check` findings and never enforced as grants. |

Identifiers use lowercase alphanumeric segments separated by single hyphens: `[a-z0-9]+(?:-[a-z0-9]+)*`. Module names may start with digits, such as `00-flock`. Slots, selectable provider names, and `charter-declares` values use letters and hyphens only to fit the existing `Modules:` tokenizer. Charter keys have the form `namespace.key`, with both components starting with a letter. A module may declare its own namespace, its provided slot's namespace, and the eight existing core keys corresponding to the charter headings. Numeric-prefixed module names cannot own a same-name key namespace.

Parsing uses YAML 1.2 with no coercion. Unknown fields or predicate keys, null values, duplicate keys, nonmapping roots, nonstring mapping keys, directives, explicit tags, anchors, aliases, and merge keys are rejected. A quoted boolean or budget is a string and therefore invalid. The whole body is the prompt part; `<!-- guide -->` has no special meaning.

### Predicates and provider selection

The closed predicate vocabulary is:

| Predicate | Value and fact |
|-----------|----------------|
| `enclosing-modules` | Boolean matching whether the nearest enclosing workspace publishes at least one integration file. |
| `has-children` | Boolean matching whether the existing child walk finds a workspace. |
| `charter-declares` | Selectable identifier requested by the charter, directly or through a named provider of that slot. |
| `host` | `tui` or `core`, matching the terminal host the launcher detected; a session outside both matches neither. Not allowed in a package. Not allowed beside `provides`: a host module takes part in no slot, and its name is reserved as a slot on every host. |

Multiple predicates combine with AND. A false boolean requires the fact to be false. Publication is measured before filtering: an ineligible inherited module still makes `nested` eligible. The header can therefore list `nested` under `Gated modules loaded:` while saying `inherited integrations: none`.

All valid candidates are collected before predicates and selection, including inactive alternatives. Eligible modules without `provides` load automatically. A provider loads only when its slot or specific name is requested by the unchanged, case-normalizing `Modules:` tokenizer. A slot token chooses its sole eligible default. One explicit provider name chooses that provider instead of the default; listing a slot plus that provider is valid. A token equal to a slot name always means the slot request, even when a provider has that name.

Two explicit providers for a slot, ambiguous explicit names, multiple eligible defaults for a slot request, or a requested slot named after an eligible nonprovider are conflicts; that nonprovider still loads when it is eligible without the provider's name. A requested slot with no eligible default, or an explicitly requested ineligible provider, is unresolved. No provider loads for an affected slot, and independently resolved slots continue loading. Unknown tokens warn and remain unselected. There is no implicit local winner over inherited alternatives. Distinct eligible nonproviders with the same name both load. Realpath deduplication removes local copies of inherited files before selection. Survivors keep their original layer and filename order, and the header lists the filenames that actually loaded.

### Failure policy and accounting

A dotted bullet is a slot only when it is a `core.*` key or when a candidate module with valid metadata declares that exact key in `charter-keys`; candidates include every module the launcher sees, active or inactive, including the enclosing workspace's modules, and every other dotted bullet is ordinary prose. `tool check` warns with `charter-key-unknown` when an ordinary dotted bullet names an undeclared key in a valid candidate module's name or provided namespace, including inactive and enclosing modules; it stays prose and the warning does not change exit codes.

Invalid closed workspace metadata is reported and discarded in full. Its stripped body loads ungated, without provider identity, defaults, predicates, or charter declarations. Clearly intended but unclosed metadata is reported and skipped because its body cannot be safely separated. Invalid built-in metadata is a repository defect and composition throws.

Schema and selection problems, including unknown tokens, append `- Module problems: <file>: <code>: <reason>; ...` to the session header. A package's problems appear there only when the charter names the package, or its slot when its frontmatter is valid. With no problems this line is absent. The Shepherd extension writes the same details to stderr once during launch, print, and preview. Routine costs produce no launch notice. `shepherd tool check` reports schema and name errors, selection errors, unknown-token warnings, budgets, and legacy metadata information. Charter findings use `charter-slot-duplicate`, `charter-key-undeclared`, `charter-key-required` and `charter-module-restatement`. Built-in finding paths are always literal `builtin/<name>.md`. Module checking uses launch's nearest enclosing lookup, including an enclosing workspace outside the checked tree.

Costs use whitespace-separated body words, excluding recognized metadata. Inactive annotated candidates still get budget checks; built-ins get over-budget warnings without routine cost information. Shared totals count all published local bodies when a workspace has descendants, including degraded bodies, because publication is separate from effective selection. Unclosed bodies have unavailable costs and an explicitly incomplete subtotal. The opening prompt count includes selected and degraded fragments and the final header. If another composition failure forces a fallback estimate, readable local modules contribute stripped body words and unclosed metadata contributes none.

## Workspace state

Shepherd maintains `.shepherd/` in the launch directory:

```
.shepherd/
  charter.md         # agreed mission and way of working, written at init
  CURRENT.md         # index of the work and handoff to the next session
  pending.md         # warnings waiting for their destination, shown whole at start
  work/              # todo/ in-progress/ done/, one dir per item
  MEMORY.md          # index: one line per memory
  memories/          # one fact per file (frontmatter: name, description, type)
  journal.md         # append only history, current month
  checkpoint.json    # the last checkpoint: certified journal range and file hashes
  checkpoints/       # CURRENT.r<n>: the copy of CURRENT.md that revision n certified
  .state.lock/       # the workspace lock, present while a writer holds it, or left stale by a crashed one until `shepherd tool unlock`
  docs/              # runbooks, environment notes, checklists; INDEX.md lists them
  archive/           # closed work and past journal months; INDEX.md lists them
  integrations/      # workspace local capability modules
```

The memory frontmatter keys and the four types are in the `memory` guide (`shepherd tool guide memory`), which core has a session read before it writes a memory.

Context is tiered (see core, "Context tiers"): the prompt and what `shepherd tool start` prints at session start (what is due, `CURRENT.md`, `pending.md`, the journal since the last checkpoint, `MEMORY.md`, `docs/INDEX.md` and the check findings) are always read; without the command, a session reads `CURRENT.md`, `MEMORY.md`, `docs/INDEX.md` and the journal's last two days. Everything else is reached through those indexes when needed, and history moves to `archive/`.

### Tracking standard

Core fixes the shape of the tracking files (see core, "Work tracking"), so every workspace keeps them the same way and tools can read them:

- `CURRENT.md` is the index and the handoff, rewritten whole at handoff: an `Updated: YYYY-MM-DD HH:MM` line with the session name, then `## Next session`, `## Promises` (one bullet per promise, written only when there is one), `## Items` (one entry each, led by a status word in bold: NEXT, SCHEDULED, WAITING, ASK or CANDIDATE; the line `No NEXT is set.` when there is none) and `## Live sessions` (name, harness, model, the item served).
- An open decision is one ASK entry, with the whole question and its options, never only under Next session, in a STATUS or as a WAITING on the user. It carries `since:` (first ask), `asked:` (the day of each message that raised it, with the same day twice counting twice), `stops:` (what it holds), `default:` (a date and what happens then, or `none:` and why) and, after two unanswered asks without a dated default, `parked:` (the day asking stopped). Core's Open decisions and promises rules set the limits on defaults and parking; `shepherd tool guide decisions` supplies the steps and examples.
- A SCHEDULED entry carries `due: YYYY-MM-DD`, its date. A promise is what a session said it would do later that no entry carries: a top level bullet under the first `## Promises` heading (whatever follows the word), outside fences, up to the next level 1 or 2 heading. A leading `YYYY-MM-DD` is the day it was made, and `due:` is read by the same grammar as an entry's fields; a due date written elsewhere in the bullet, such as `, due: YYYY-MM-DD` or `(due: YYYY-MM-DD)`, is not read and is reported, beside a valid `due:` field too, unless it sits inside a code span, where it is literal text. A CURRENT without the section has no promises, and that is not a problem.
- A field is a lowercase label and a colon at the start of an entry's continuation line or after a semicolon and whitespace, and its value ends at the next field or the end of the line. The labels are case sensitive: `since`, `asked`, `stops`, `default`, `parked` and `due`; continuation lines may start with an indented `- ` or `* `. A label inside a code span, a link target or a fence is not a field; a code span does not reach past a continuation line that starts with `- ` or `* `, a continuation line that would start a field inside a code span is reported, and a link target ends at the end of its line. The first use of a label is its value; a repeat is reported. Dates are `YYYY-MM-DD`; `since:`, `parked:` and `due:` need a date at the start of the value. `due:` is acted on for a SCHEDULED entry and a promise; on an ASK it is checked as a date and nothing acts on it. Fields come before any blank line or fenced block in the entry. A date that is not a calendar date is reported and not used. An entry's question is its text up to its first field, however many lines it spans. `asked:` with no date, a date before `since:` or a date after today is reported; `parked:` before the second ask is reported. `stops:` is free text. A question containing `; since: ` or another field label after a semicolon is misread; reword the question.
- An item with more to it than its line is a directory under `work/` with a `STATUS.md`: frontmatter (`state`, `opened`, `closed`, `blocked_on`) and the sections What and origin, State, Next, and Next session must know. `CURRENT.md` is updated in the same turn as the `STATUS.md` it points to.
- `journal.md` is history, not handoff: one `## YYYY-MM-DD` heading per day, with one line bullets that start with the local `HH:MM`. `shepherd tool journal` appends in that form with the time from the clock; a past entry is never edited, only corrected by a new one.
- `pending.md` holds warnings whose destination does not exist yet or needs the user, one bullet each: `- YYYY-MM-DD <what, who found it> -> <destination>`. A bullet leaves when its destination carries it. `tool start` shows the file whole; `tool check` warns on a bullet older than `windows.pendingDays` days.
- `checkpoint.json` records what a session reconciled: the certified journal range, by entry id, and the hashes of `CURRENT.md`, `MEMORY.md`, `docs/INDEX.md`, `pending.md`, `charter.md` and every todo and in-progress `STATUS.md`. `shepherd tool checkpoint` writes it at handoff, with the certified copy of CURRENT under `checkpoints/`; `Updated:` stays for people, and the apply sets its session name to the writer. Apart from headings, the `Updated:` line, Live sessions lines and Items entries whose linked item is live, done with an `## Outcome`, or archived, a line dropped from CURRENT since the last checkpoint must appear whole in a live file (a doc, memory, STATUS, `pending.md`, the charter, a module, the outbox or the enclosing shared layer) or be journaled with a reason.
- A delegate's report (a `*report.md` file in a todo or in-progress item) ends with `## Discoveries`: new constraints, tool traps and unresolved uncertainties, or the word none. `tool check` warns on a report without it.
- `docs/INDEX.md` has one line per action a doc guards: `- [title](path): before <action>, read this`. `tool check` warns on a line that names no moment (none of before, when, after, if, while, once, during, until).

The declaration and extension preapprove Read and Edit inside `.shepherd/`, Read inside an enclosing workspace's `.shepherd/`, and `Bash(herdr:*)` so memory upkeep and Herdr coordination never prompt, and, when the host is herdr-core, `Bash(hc:*)`, which the extension adds for a Claude session only (Codex takes no rule). There is no separate Write rule. Destructive Herdr operations are forbidden by the Herdr module, which loads only in a Herdr TUI pane; a session elsewhere keeps the `Bash(herdr:*)` rule without it. Everything else follows normal permission rules.

## Tools

Maintenance commands run without starting an agent backend:

```bash
shepherd tool check   [<workspace>...] [--all] [--status | --context] [--json] [--today YYYY-MM-DD]
shepherd tool archive [<workspace>...] [--recursive] [--apply] [--json] [--today YYYY-MM-DD]
shepherd tool init    [--master] [--json]
shepherd tool doctor  [--json]
shepherd tool guide   [<name>]
shepherd tool guide   <package> [<guide>]
shepherd tool <package> <tool> [args...]
shepherd tool start      [--budget <words>] [--json]
shepherd tool journal    (<text> | --stdin) [--json]
shepherd tool checkpoint [--apply --token <token>] [--session <name>] [--accept-dropped <reason>] [--json]
shepherd tool unlock     [--json]
shepherd tool query items [NEXT|SCHEDULED|WAITING|ASK|CANDIDATE] [--all] [--json]
shepherd tool query item <slug> [--json]
shepherd tool query sessions [--all] [--json]
shepherd tool query autonomy [--all] [--json]
shepherd tool query journal [--since <id|YYYY-MM-DD>] [--max <n|all>] [--all] [--json]
shepherd tool query checkpoint [--all] [--json]
```

`tool check` checks this workspace and every workspace beneath it. Name one or more workspaces to limit the check. By default it hides informational findings; `--all` shows them, `--status` reports tracked work and live sessions, `--context` reports words by context tier, and `--json` produces machine readable output. `--status` and `--context` cannot be combined.

ASK entries without a valid `since:` get `ask-no-since` and no other `ask-*` finding. Grammar problems still produce `entry-field-invalid`, including problems that can be judged without `since:`. An ASK entry older than three local calendar days with no dated default, no deferral and no park gets `ask-no-default`; exactly three days is silent. No configuration changes the three day window. `default: none` does not count as a default. `default: none until YYYY-MM-DD` is silent through that date and judged as `none` from the day after. A `since:` or `parked:` after today is reported and not used. A park counts only with a `parked:` date and two `asked:` dates. A dated default today or earlier gets `ask-default-due`; tomorrow is silent. A future dated default is silent whatever its age; the tool cannot see repeated re-dating, which the guide limits to once. A SCHEDULED entry without a valid `due:` gets `scheduled-no-date`, and one with an invalid `due:` also gets `entry-field-invalid`; with `due:` today or earlier it gets `scheduled-due`, and tomorrow is silent. A promise with `due:` today or earlier gets `promise-due`; tomorrow and no `due:` are silent. On a SCHEDULED entry or a promise only `due:`, and a promise's leading date, are judged. Fields on NEXT, WAITING and CANDIDATE entries are ignored. An entry written before the fields existed is still an entry. An unclosed fence that prevents CURRENT's entries being read gets `current-fence-unclosed` and none of the findings above. These findings are warnings on CURRENT and never change an exit code. Every message ends with `; core, Work tracking; shepherd tool guide decisions`, and none tells the reader to take a default or act on an entry; the unclosed fence warning keeps the parser's own reason, which says how to repair the file. The status view shows an entry's question and not its fields, leads a parked ASK (a `parked:` date and two asks, judged on the day `--today` selects) with `(parked YYYY-MM-DD)`, then cuts it to 150 characters; entries of other status words print their whole text; `query items` keeps its whole text, fields included.

`tool archive` shows a dry run for the current workspace. Name workspaces to select them, or use `--recursive` to include this workspace and every workspace beneath it. `--apply` performs the planned item and journal moves and rewrites live references. It takes the workspace lock (below) of every workspace in the tree discovered from the launch directory, not only the selected ones, since the reference rewrite touches files across the tree, and plans again inside the locks, so the apply can differ from the dry run; it prints what it did. Before a journal move it simulates the rotation, and when a month's move would change the order of journal entries (entries without a heading, a heading out of date order, or a month that would land behind a later month already archived) it skips that month's move with the reason and the fix; other months and item moves go ahead. `--json` produces machine readable output. Both commands accept `--today YYYY-MM-DD` for a repeatable date during diagnosis or testing.

Exit code 0 means the command completed without an error. For the default check, exit code 1 means at least one error finding; for archive, it means at least one move or reference rewrite was skipped or a lock could not be taken. A move or rewrite whose path passes through a symlinked directory is skipped with the reason. Exit code 2 means invalid usage, an invalid date or selector, an invalid user configuration, or a directory that is not a workspace. Status and context reports use exit code 0 when they run successfully.

The four commands below act on the launch directory's workspace only (`--cwd` selects another) and take no workspace selectors.

`tool start` prints what a session must read before it acts, and takes no lock: a header with the time, the binary that answered and the checkpoint line; the verdict; what is due; `CURRENT.md` whole, never cut; `pending.md` whole unless it is absent or still the template; the journal since the checkpoint's boundary; `MEMORY.md`; `docs/INDEX.md`; this workspace's error and warning findings; and three fixed next steps. The verdict is `CLEAN` when a valid checkpoint's boundary is found and nothing is new since it: no journal entry, no changed, appeared or removed covered file, no changed evidence file, no unaccounted dropped CURRENT line. The checkpoint keeps each relied-on line's text, and the next dry run re-checks it when the file that held it changed. Anything else is `RECONCILE`, with one reason line each; a journal entry without a heading at or after the boundary is one such reason. Without a usable checkpoint the journal part falls back to the last two dated sections that hold entries. It keeps the newest entries whole within `--budget <words>` (default `start.journalWords`, 1,500) and prints a cut notice with the file and lines it left out. `CLEAN` covers the records only: the `freshness:` line compares the last Claude transcript activity in this directory with the last write of `CURRENT.md` or `journal.md`, whatever the backend. Codex activity is not measured, so on Codex the line can show an earlier Claude session's activity; `unknown` means no Claude activity was found. `## Due`, between the verdict and CURRENT, lists the SCHEDULED entries, defaults and promises due today or earlier (a default only for an ASK with a valid `since:`, the same entries `ask-default-due` names), each on its line with its date, its age and its question whole (a default's line adds ` -> ` and the default's own text, run on through its continuation lines up to the next field line), under the fixed line `Listed, not authorized: core, Work tracking, and shepherd tool guide decisions say what each needs.`; then it counts open promises that are not due and parked decisions, with their lines. It reads `none` when nothing is due, no promise is open and nothing is parked, `none (CURRENT.md is missing)` without CURRENT, and `unreadable: <reason>` when CURRENT's entries cannot be read: an unclosed fence, or no `## Items` section, in which case a due promise shows under Check instead. A finding Due shows is not repeated under Check, and Check's count leaves it out. Due never changes the verdict. `--json` prints the same parts with their word counts: a `due` object (`status`, which is `ok`, `missing` or `unreadable`; `reason`, the parser's reason, when it is `unreadable`; `scheduled`, `defaults` and `promises` as arrays of `line`, `date`, `age` and `text`, and `promisesOpen` and `parked` as `count` and `lines`, or null), and `words.due`, which `words.start` includes, so `check --context` counts Due in the opening, for the day `--today` selects; `findings` keeps every shown finding, the due ones included. Exit 0 whenever the view renders, whatever the verdict; 2 for usage, an invalid user configuration or a directory that is not a workspace. `tool start`, `tool check` and `check --context` count the prompt for the terminal host of the session that runs them; `tool check` run from a root counts every workspace it covers for the caller's host, though their own sessions may sit in another.

`tool journal` appends one entry to `journal.md`: `<text>` as one argument, or all of stdin with `--stdin`. Newlines and runs of whitespace collapse to one space. The time comes from the clock: a leading `HH:MM` in the text is removed, with the notice "time comes from the clock" on stderr, and a `## YYYY-MM-DD` heading is added when the file's last heading is not today's. It prints the line, its entry id and its line number; `--json` prints `line`, `id`, `day`, `time`, `text` and `headingAdded`. A missing `journal.md` is created from the template; a symlinked or non-regular one is refused, and so is one that ends inside an open code fence. Exit 0 on append; 1 when the text is empty, the journal path is unsafe, a fence is open or the lock could not be taken; 2 for usage.

Journal entry ids are derived at read time, never written. The journal sequence is `archive/journal/YYYY-MM.md` in month order (other files there are not part of it), then `journal.md`; each entry's id is the first 10 hex of a sha256 over the previous id and the entry's text. Appending changes no earlier id and neither does a heading fix; editing or removing a past entry changes every later id. The checkpoint reports a lost boundary only when the certified boundary entry or one before it changed; an edit after the boundary changes only the ids of unreviewed entries, which the next dry run shows. A code fence left open in a journal file makes that file unreadable: `tool start` says `RECONCILE`, the checkpoint refuses, and `tool check` warns with `journal-fence-unclosed` at the line that opened it.

`tool checkpoint` without flags is a dry run: it prints in full everything an apply would certify, with no budget: every journal entry in the range since the boundary (without a usable checkpoint, from the earlier of the two fallback sections to the end), each changed or appeared covered file whole with its word count, the count of dropped CURRENT lines found elsewhere, each line not accounted for with the nearest similar line as a hint (`--json` also lists the accounted lines and where each was found), the lock state, the writer, a token and the apply command to run: `shepherd tool checkpoint --apply --token <token>`, plus `--accept-dropped "<why each line may go>"` when lines are unaccounted for. The writer is the calling session, found from the harness: the Claude registry entry for `CLAUDE_PID` (its `sessionId` equal to `CLAUDE_CODE_SESSION_ID`, its pid alive), else `CODEX_THREAD_ID` and its name in the Codex session index. It writes only when it is this workspace's Shepherd: named, the name starting with the workspace's session prefix and a hyphen, and for Claude running in the workspace. A name Claude Code derived itself counts as no name. Without such a writer the dry run prints `writer: none (<why>)` and the apply command carries `--session <your session name>`. Replace the placeholders before running it; apply refuses placeholder or blank values. `--json` carries the same command in its `apply` field. `--apply --token <token>` certifies under the workspace lock what the dry run showed. It refuses, and certifies nothing, when the checkpoint revision moved, when anything the token binds changed (the journal chain through its last entry, the covered files, the certified CURRENT, and what the dry run said about each dropped line), when `CURRENT.md` is missing, when a covered file is unsafe or a journal file unreadable, or when dropped lines are unaccounted for and `--accept-dropped <reason>` is not given. `--accept-dropped` journals each unaccounted line as `dropped from CURRENT (<reason>): <line>` and certifies those entries too; if the journal changes under the apply in any other way, it refuses, and the lines it appended stay. Without `--session`, the apply resolves the writer again under the lock and refuses, writing nothing, when there is no calling session, when it is not this workspace's Shepherd, when it is unnamed, or when both `CLAUDE_PID` and `CODEX_THREAD_ID` are set; `--session <name>` names the writer in any of those cases, and over a resolved name, in which case the apply prints both. The writer is recorded as `session`; `tool start` shows it in the checkpoint line. Before the snapshot, the apply sets the session name on CURRENT's first `Updated: YYYY-MM-DD[ HH:MM][, name]` line above `## Items` to the writer, through a temporary file and a rename, and changes nothing else; a missing line or one in another shape is left alone and the apply says so. The apply writes `checkpoints/CURRENT.r<n>`, then `checkpoint.json` through a temporary file and a rename, then prunes older snapshots. The dry run refuses too, printing no token and no apply command (its `--json` has `refused` instead of `token` and `apply`), when a journal entry without a heading sits inside the range (give it a `## YYYY-MM-DD` heading, which changes no id), a covered file is unsafe or a journal file is unreadable. With `--json` the apply prints the new checkpoint with `applied: true`, `caller` (the calling session's `name`, `harness`, `id`, `role` and `reason`, as the dry run's `writer` gives them; the name written is `session`) and `updatedName` (`{ before, after }` when the `Updated:` line was rewritten, else null). Exit 0 for a dry run that printed a token and for a written checkpoint; 1 for a refusal; 2 for usage, including `--apply` without `--token`, `--token` without `--apply`, or a malformed token, and for an invalid user config, as for every tool.

`tool unlock` clears a stale workspace lock. Exit 0 when it cleared one or found none; 1 when the lock's owner is alive, another unlock is running, or the unlock lock is stale; 2 for usage.

The workspace lock serializes every writer: `tool journal`, `tool checkpoint --apply` and `tool archive --apply` take the directory `.shepherd/.state.lock/`, whose `owner` file holds the pid and start time; readers, the dry runs included, never take it. A writer that finds it held by a live pid waits up to 5 seconds, then fails with "locked by pid N (alive)". A lock whose pid is dead, or whose `owner` is missing or malformed, is stale: writers fail at once with "stale lock `.shepherd/.state.lock` left by pid N; run `shepherd tool unlock`" and never take or remove it. Run `shepherd tool unlock` only when no other Shepherd of the workspace is live (`shepherd tool check --status` shows live sessions); it refuses a live owner in any case. Unlocks serialize under a second lock, `.shepherd/.unlock.lock/`; one left by a crashed unlock makes `tool unlock` print the `rm -r` line to run by hand. `tool check` reports either stale lock as an error (`lock-stale`), and a lock that changed on each of 1000 reads, so is in use rather than stale, as a warning (`lock-unsettled`) with no removal step; `tool start` prints the lock state. A crash can leave inert directories in `.shepherd/`: `.state.lock.<pid>.<uuid>.gone` from between a lock's rename away and its delete, and `.state.lock.<pid>.tmp` from between creating a lock and renaming it into place, with the same two names for `.unlock.lock`. Nothing cleans up a `.gone` directory. A `.tmp` directory has no general sweep either: only a later writer whose pid (and thread) gives the same name removes it. Both are safe to delete by hand when no Shepherd of the workspace is running.

`tool check` also warns on session identity and entry shape, from the same readers `query sessions` and `query items` use:

- `session-unrecorded`: a Shepherd of this workspace runs (a live Claude registry entry in the workspace whose name has the prefix and was not derived by Claude Code, its `nameSource` other than `derived`) that is not the checkpoint's writer, not the `Updated:` name and not listed in Live sessions, retired or not. The message names the running session and all three records. A session whose name Claude Code derived is never a running Shepherd; status JSON marks it `derived: true`, and `query sessions` does not mark it.
- `session-gone`: a Shepherd name listed live, with the prefix, is not running. A name marked as a subagent is never `session-gone`. The message names the running Shepherd, if any. Check reads the Claude registry only; a listed Codex session stays unchecked there, and `check --status` and `query sessions`, which read Codex through Herdr on the TUI and through herdr-core on core, report its drift too. On herdr-core those two read Codex from this core's terminals only, and call a listed Codex name that is not running gone only when a terminal labelled with it has finished or holds a shell and none labelled with it reports no status or is live with a status record; otherwise it is unchecked, so a Codex session whose terminal core has removed, or that runs outside this core, reads unchecked unless another terminal of this core still labelled with it has finished or holds a shell. When core's terminal list is read, a listed Claude name is judged by the registry, and those two never call it gone while a terminal labelled with it reports no status, has not finished and does not hold a shell: it is unchecked. When core's terminal list cannot be read, on core or after a failed proof with core's variables set, neither calls a listed name gone: each that is not running is unchecked, with core's reason unless it is a subagent or its own source is unavailable, so while the list fails no Claude session there is called gone.
- `status-entry-off-shape`: an Items bullet starts with a bold run that begins with a status word but is not `**WORD**` or `**WORD:**`; `query items` skips it.
- `items-section-missing`: CURRENT has no `## Items` section, so it has no entries.

`tool check` also reports the packages the workspace can see, with absolute paths: `package-contract`, `package-tool-missing`, `package-tool-not-executable`, `package-guide-missing`, `package-name-reserved` and `package-duplicate` are errors, `package-requires-missing` a warning, `package-tool-undeclared` information. [PACKAGES.md](PACKAGES.md) has the table.

In a workspace whose charter declares `Modules: software`, whether or not the software package loads, `tool check` also warns on the method's records for work items that name a pull request or a merge (`#<n>` after PR, pull request or as, or a SHA after merged, merge commit or main at): `record-note-missing`, a done item with no `measurements.md` or `t<N>-measurements.md` in its directory; `record-logs-missing`, a done item with a note but no raw log beside it (a `*.log` or `*.jsonl` file, or any file under a `logs/` or `runs/` directory) and no line in a note's prose that starts `Raw logs: none,` followed by a reason (a `-`, `*` or `+` list marker before it, or the label in bold as `**Raw logs:**`, is accepted); a STATUS whose frontmatter sets the top-level key `method: none` (the value exactly `none`, unquoted, optionally followed by a space and a `#` comment) marks an item that was not a method task and skips both of these; `record-note-stale`, a done or in-progress item's note that says not landed in its first 40 lines while STATUS is done and its `## Outcome` says `merged as #<n>`, `landed as #<n>`, `merged <sha>`, `merge commit <sha>`, `fast-forwarded to main` or `live at <sha>` (a `not` or `yet` before `merged` in the same sentence cancels it; a sentence ends at `.`, `!` or `?` and a space, a blank line or a list item, not at a line break inside a paragraph), or while the note's own head names a merge SHA. Only the first line carrying a Status label within those 40 lines is judged, and later Status lines are ignored; that line is landed, whatever stale phrase it also carries, when its first word after the label is `landed` (any punctuation after it) or it says `merged as #<n>`, `#<n> merged` or `merged <sha>`, and the head's other lines are judged on their own. The message quotes the stale phrase and the landed phrase as the files write them. The check reads files only and calls no gh.

`check --status` prints each drift as a `DRIFT` line and counts entries as `query items` does: only `## Items` entries in core's shape. Its footer names the sources read: the Claude registry, then Codex through Herdr on the TUI and with no host, or Codex through herdr-core on core and after a failed proof with core's variables set, each with `unchecked (<reason>)` when unavailable. On herdr-core, when core's terminal list is read, a `GONE` line names the terminal still labelled with the session when it has finished or holds a shell (`; its terminal t9 has finished`), as every Codex `GONE` line there does; a listed session whose labelled terminal reports no status prints `unchecked <name> (its terminal <address> reports no status)` on a line of its own, and so does a listed Codex session, not a subagent, that is neither running nor gone and has no terminal that reports no status, as `unchecked <name> (no terminal of this core shows it running)`. When core's terminal list cannot be read, on core or after a failed proof with core's variables set, a listed Claude session that is not running joins the shared `unchecked` line, and the footer gives core's reason. A Claude session the registry shows live stays live whatever its terminal reports: an inventory entry's `agent` says whether core has a status record, not whether the session lives. `ORPHANED` counts every running session whose folder is the workspace's as a Shepherd present, a delegate included, so a delegate launched in the workspace folder itself hides the line. The JSON gains `host` (`tui`, `core` or `none`) beside `sources`, and `sources.core` holds core's whole inventory.

For a fresh machine, follow [SETUP.md](SETUP.md).

### Query

`tool query` answers questions from one workspace's files for a programmatic caller, the scheduled heartbeat first. It never writes and takes no lock. `tool start` remains what a session reads at open; the query is not a substitute for it.

It reads under a fixed contract, and nothing else:

1. Directory discovery: an `lstat` of the launch directory and of each ancestor, and of their `.shepherd`, to find the launch workspace and the root of its tree; a launch directory that is a symlink is not a workspace. It enumerates no sibling workspace. Only `--all` discovers the whole tree, as `tool check` does.
2. Configuration: the user config file, which every query reads (an invalid one exits 2, as for every tool); and the workspace's own `.shepherd/config.json`, read only by `autonomy` and `sessions`. Enclosing workspace configs are never read.
3. Record contents under the workspace's `.shepherd/` only. Every path is checked first: no absolute path, no `..`, and each component is `lstat`ed; a symlink anywhere on the path, or a file of the wrong kind, is refused as `record-unsafe` without reading or enumerating its target.
4. Session sources, machine state outside the record, for `sessions` only.

Every result, with `--json`, carries `schema`, `command`, `query`, `root`, `observed` (the local time when collection started), `retried` (whether the collection ran twice because a file changed), `scope` (`workspace`), `workspace` (`name`, `dir`, `state`) and `problems` (`code`, `file` relative to `.shepherd/` or absolute for a config file, `line` when known, `message`), then the query's own fields. Every documented field is always present, null when unknown. Without `--json` the answer goes to stdout and the problem lines to stderr.

| Situation | Exit |
|---|---|
| Answered, possibly empty, a session source unavailable (`source-unavailable`) or an entry skipped for its shape (`entry-off-shape`) | 0 |
| Not answerable from the record: a needed file missing or unreadable, an open fence, a symlinked record, an invalid checkpoint or config, a duplicate or unknown slug, a lost cursor, an unreadable journal chain, files that kept changing | 1, with the full result and the problems that caused it |
| Usage: unknown query, bad word, slug, `--since` or `--max`, extra arguments, a flag of another command, `--all` with `item` or from a nested workspace, an invalid user config, not a workspace | 2, nothing on stdout |

The scope is the launch workspace (`--cwd` selects another). `--all` answers for every workspace of the tree instead, and is allowed only from its root, the workspace with no `.shepherd/` in any ancestor directory (the master): from a nested workspace it exits 2 naming the root, before any directory is enumerated. A lone workspace is its own root, so `--all` there answers for it alone. `item` takes no `--all`, since a slug names one workspace's item. With `--all` the JSON has `schema`, `command`, `query`, `root`, `"scope": "all"` and `workspaces`, one result per workspace, the root first and then the others by name, each with its own `workspace`, `observed`, `retried`, `problems` and the query's fields. The text form is one block per workspace, headed by its name, and the problem lines name the workspace. The exit is the highest of the workspaces' exits. `sessions --all` reads each session source once and divides what it observed among the workspaces, so its `observed` is the same for all of them.

Observations are not transactional: nothing stops a file from changing while the query reads. The query keeps the size, inode and modification time (in nanoseconds) of every record it reads and the listing of every directory it enumerates, from when it first touches them, and compares them when the collection ends. On any difference it collects once more and says so with `"retried": true`; if something changed again, the second answer comes with one `collection-unstable` problem per changed path, exit 1. Session sources are machine state and are not compared. On filesystems with coarse timestamps, a same-size rewrite within one tick goes unseen; `retried: false` is not proof that nothing moved.

`query items [WORD]` lists the entries of CURRENT's `## Items` section, from its heading to the next `#` or `##` heading, outside fenced code. An entry is a bullet whose first content is a bold run of three or more capital letters (`**NEXT**`, `**NEXT:**`), with its indented continuation lines. Entries are top-level bullets: an indented bullet is a continuation line of the entry above it, not an entry of its own. Each entry has `word`, `known` (one of the five status words), `slug` and `link` (from the first link to a `STATUS.md`; null for a small entry without one), `status` (`path` and `exists`), `text` (the entry without bullet, word and link targets, never cut), `raw` (the source lines unchanged) and `line`/`endLine`. The result also has `file`, `updated` (the `Updated:` value), `noNext` and `section`. A bullet whose bold run starts with a status word but is not exactly `**WORD**` or `**WORD:**` (`**ASK: consulting**`, `**WAITING forge**`) is skipped and reported as `entry-off-shape` with its line, which leaves the exit at 0. A missing section is `items-section-missing` and a link outside `.shepherd/` or through a symlink is `link-unsafe`, both exit 1. The optional word filters the entries.

`query item <slug>` returns one item: the Items entries with that slug, how it was found (`resolved`: `link` from CURRENT, or `directory` from `work/todo`, `work/in-progress` or `work/done` when no entry links it), its `dir`, `state` and `candidates`, and its `STATUS.md` whole as `raw` beside a projection: `frontmatter` (`raw` and the `key: value` `fields`, where an unquoted `#` after whitespace starts a comment and quotes keep it), `title`, `preamble` and `sections` (heading, level, line range and text). Entries linking different directories, or a slug in two buckets, is `item-duplicate`; no entry and no directory is `item-unknown`; a linked directory that is gone is `status-missing`. An unlinked small item is not addressable; `items` carries it whole. Archived items are out of scope. The text form is the path, the frontmatter lines, then each section heading with its lines as written.

`query sessions` reports, side by side and without merging, which sessions CURRENT lists and which each source observes, then the calling session and any drift. `caller` is the session that ran the query, resolved as the checkpoint resolves its writer (`harness`, `id`, `name`, `role`: `shepherd`, `other` or `none`, and `reason` when unnamed or ambiguous); the text form prints `caller: <name> (<role>)`. `drift` holds one record per `session-unrecorded` or `session-gone` finding `tool check` gives (`code`, `name`, `line` when known, `message`), from the same reader, with Claude from the registry and Codex from Herdr on the TUI and from core's inventory on herdr-core, and is empty when `prefix` is null; the text form prints one `drift <code> <message>` line each. `listed` holds the names in CURRENT's `Live sessions` section (`name`, `line`, `text` without the bullet, `retired`, `subagent`, `codex`). `prefix` is the session name prefix a launch here would use: the workspace's own `sessionPrefix`, else the directory name, sanitized as a launch would sanitize it; an invalid `config.json` (`config-invalid`) or a symlinked one (`record-unsafe`) leaves it null, with exit 1. A session belongs to the workspace when its working directory is the workspace directory, or, for a workspace without child workspaces beneath it (`hasChildren`), any directory within it. `claude` lists the live entries of the Claude session registry (`~/.claude/sessions/<pid>.json`), named or not, with `name` (null when the entry has none), `sessionId` (the entry's own field, null when absent), `pid`, `file`, `cwd` and `status`; entries with the same name are all kept. `herdr` lists the agents `herdr agent list` reports, Claude and Codex alike, with `agent`, `sessionId`, `label`, `cwd`, `status` and `name` (a Codex agent's thread name from the Codex session indexes, else Herdr's label; a Claude agent's name from the live registry entry with the same `sessionId`, else its Herdr label; null when none applies); it is available only when the detected host is the Herdr TUI (`TERM_PROGRAM=herdr` and `HERDR_ENV=1`), and elsewhere no `herdr` command runs. `host` is the detected terminal host (`tui`, `core` or `none`, [Terminal host](#terminal-host)). `core` is herdr-core's inventory, read on core with one `terminal.list` request (`all: true`) to the socket that proved the host: every live terminal whose status record says `app` `claude-code` or `codex`, and every terminal, live or finished, labelled `shepherd.session`; `others` counts the rest. A workspace shows the entries whose `shepherd.workspace` label is its directory, and, for entries without that label, those whose launch `cwd` it owns or whose session it lists. Each entry has `address`, `name` (the terminal's), `state`, `agent` (whether core has a status record), `holds` (`finished` when the terminal has finished; else `agent` when core has a status record, `shell` when the terminal's own program is a shell with no command and no script, its `argv` the shell alone or with flags, none of them `-c`, a single-dash cluster with a lowercase `c` or one beginning `--command`, or `unknown`, which a shell running a command or a script and a state other than live also give, so a listed name that is not running, whose labelled terminal is such a shell with no status record, is unchecked, never gone), `harness` (`claude` or `codex`, from the status record only, never from a label), the labels `session`, `item` and `workspace`, `registryName` (the Claude registry entry whose pid is the terminal's or its foreground's), `parent` and `parentState` (what the parent holds, `absent` when core lists none by that address, null with no parent), `cwd`, `status`, `kind`, `msg`, `turn`, `keep`, `outlivesParent`, `listed` and `prefixMatch`; the text form prints `core <harness> <session> <address> <status> <cwd>  (<marks>)`, `-` for no harness and what the terminal holds for no status, then `item=`, `registry=` and the parent's state when it is not an agent. On core, Codex sessions come only from live terminals whose status says `codex`, named by `shepherd.session`, else `codex <address> (unnamed)`; a label alone never makes a running session. A labelled terminal whose status record names another program, or none, is not a running Codex session: its listed Codex name is unchecked, not gone. The `core:` line prints on every host but the TUI: the count, or `unavailable (<reason>)`. Core is unavailable after a failed proof with core's variables set, with the proof's reason, or when `terminal.list` fails, which includes a reply over 1 MiB or slower than one second and a record without an address or with labels that are not an object; listed Codex sessions, and listed Claude sessions that are not running, are then unchecked. Each session and agent has `listed` (the CURRENT line and its retired flag, or null) and `prefixMatch` (whether the name starts with the prefix and a hyphen). `codexNames` says whether the Codex `session_index.jsonl` files were `consulted` (only when Herdr lists a Codex agent), the index files read (`homes`) and the homes that could not be read (`failures`). An unavailable source is reported (`available: false` with its `reason`) and adds `source-unavailable`, which leaves the exit at 0, except the host the tool did not read for: core on the TUI, and Herdr on core or after a failed proof. With no host, both add one.

`query autonomy` reads the workspace's own `.shepherd/config.json`, never an enclosing one, and reports `file`, `present` (whether the file sets the `autonomy` key), `autonomy` (the validated value), `expired` (null without `until`) and `active` (`enabled` and not expired). Expiry is judged against `observed`: an instant `until` holds while `observed` is strictly before it, a bare date through the end of that local day. A missing file is `present: false` and exit 0. An invalid file is `config-invalid` and a symlinked one `record-unsafe`; either gives `present: null`, `active: false` and exit 1, because an invalid grant stops the caller.

`query journal [--since <id|YYYY-MM-DD>] [--max <n|all>]` returns journal entries after a cursor, oldest first, from the chain `journalChain` reads: the archive months under `archive/journal/` in name order, then `journal.md`. Each entry has `id`, `file`, `line`, `day` (its day heading, null above the first one), `time` and `text`. `journal.status` is `missing` without a `journal.md` (`journal-missing`, exit 1), `empty` when the whole chain holds no entries, and `ok` otherwise, including a `journal.md` without entries after a rotation. `since` says which cursor applied (`kind`, `id`, `day`, `found`, `file`, `line`): by default the checkpoint, read as `query checkpoint` reads it. `checkpoint` gives the entries after its `journal.to` when the boundary is found; a boundary not found (an edited certified entry, a pruned archive month, `to` before `from`) is `found: false` and `cursor-lost`, exit 1, with the newest entries returned. `checkpoint-null` (both cursors null) reads from the start of the chain; `checkpoint-invalid` (`checkpoint-invalid`, exit 1) and `none` (no checkpoint, exit 0) give the newest entries. `--since` takes ten lowercase hex characters as an entry id (`id`: the entries after it; an id not in the chain is `cursor-lost`, exit 1, no entries) or a calendar date (`date`: the entries whose day heading is on or after it, so an entry above the first heading is left out); with `--since` the checkpoint is not read. `files` and `unreadable` are the chain as read; an unreadable file (an open fence, a symlink, not a regular file) is `journal-unreadable`, exit 1, with `count` null because the ids after it cannot be trusted. `count` is the number of entries after the cursor; `--max` (default 50, or `all`) keeps the newest, and `truncated` gives `omitted` and the `from` and `to` locations (`file:line`) of the older entries left out, or null. The text form is a `[since ...]` line, one `file:line id text` line per entry and the truncation line.

`query checkpoint` reports what the checkpoint certified: `status` (`none`, `invalid` or `ok`) and `reason`; `revision`, `written`, `session`, `snapshot` and `journal` (`from`, `to`, `count`); the journal `chain` it read (`files`, `unreadable`); the `boundary` (`found` with its `position`, `file` and `line`, `lost` when either cursor is missing or out of order, `null` when both cursors are null, `none` without a valid checkpoint); `entriesSince`, the headed entries after a found boundary or from the start of the chain for a `null` one; `compared`, the number of paths compared: the certified files, the live covered records (the five fixed records and every todo and in-progress `STATUS.md`) and any refused bucket; and `changed`, the differing paths only, each `changed`, `appeared`, `removed` or `unsafe` with its `reason`. The boundary and the changed set come from the same functions `tool start` and the checkpoint dry run use, so they report the same boundary, and the same changed set whenever `work/` is a directory or a symlink. `ok` means the file is structurally valid, nothing more: the broader certification checks `tool start` runs (baseline snapshot, dropped lines, evidence, freshness, lock) are not made. An invalid checkpoint is `checkpoint-invalid` and an unreadable chain file `journal-unreadable` with `entriesSince` null, both exit 1. A lost boundary is reported in `boundary` with exit 0; `query journal` reports it as `cursor-lost`. The work buckets are enumerated through the same symlink check as every record, so a symlinked `work/` or bucket is listed as `unsafe` and its target is never enumerated.

### Init

`tool init` creates `.shepherd/` in the launch directory. Use `--cwd <dir>` to select another root. Nothing that exists is overwritten: existing files, directories and symlinks are kept. Required parent directories are created as needed; symlinked parent directories are supported. A file blocking a required directory or another write error stops the run, reports the failed entry and keeps completed writes. `--json` reports `created`, `kept` and `failed` entries, with paths relative to `.shepherd/`.

Every workspace gets these entries, in order:

| Path | Content |
|------|---------|
| `CURRENT.md` | Work index and first move: run the init conversation |
| `MEMORY.md` | Memory index |
| `journal.md` | Journal, empty, with the daily heading rule |
| `pending.md` | Pending warnings, empty, with the bullet form |
| `docs/INDEX.md` | Documentation index |
| `docs/STATUS-template.md` | Work item status template |
| `archive/INDEX.md` | Archive index |
| `work/todo/`, `work/in-progress/`, `work/done/` | Empty directories |

`--master` adds the shared layer for a root with workspaces beneath it:

| Path | Content |
|------|---------|
| `shared/user.md` | User context skeleton |
| `shared/machine.md` | Machine context skeleton |
| `shared/roster.md` | Roster card: which model, harness and effort to use now |
| `shared/tools.md` | Tool notes skeleton |
| `integrations/shared.md` | Shared module inherited by workspaces beneath the root |

Init writes no `charter.md`. Launch Shepherd afterwards to agree the charter; `shepherd tool guide charter` supplies its questions and shape. Running init again fills only missing entries; adding `--master` to an existing workspace adds the shared layer.

### Doctor

`tool doctor` checks the machine from the launch directory, which need not be a workspace. It reads files and runs one external command, `hc --version`, only when `hc` is on PATH. Each check reports `ok`, `gap` with an edit to apply by hand, or `skip` when a dependency is absent. It never changes settings. `--json` reports check ids, statuses, edits and totals.

| Check id | What it checks |
|----------|----------------|
| `path:claude` | Claude Code is executable on PATH |
| `path:codex` | Codex is executable on PATH; skipped when Codex is not configured |
| `path:herdr` | Herdr is executable on PATH; absence skips this and its hook checks |
| `path:hc` | herdr-core's `hc` is executable on PATH; absence skips this and the version check |
| `path:jq` | `jq` is executable on PATH for the status line |
| `path:shepherd` | Shepherd on PATH resolves to this binary, comparing realpaths |
| `core:version` | `hc --version` reports 0.1.22 or later; the only command doctor runs |
| `host:variables` | Which terminal host's variables the environment carries; both at once is a gap. It reads variables and does not verify the host |
| `packages:base` | The base package location, `packages/` in the binary's checkout, exists and holds at least one package; without it the binary composes without software |
| `config:user` | User config is absent or valid; a configured `codex.homeFile` is readable and names an absolute existing directory; `CODEX_HOME`, if set, is absolute |
| `claude:settings` | Claude settings are absent or a readable JSON object |
| `claude:cross-session-inbound` | `crossSessionInbound` is `"accept"` |
| `claude:status-line` | A command status line mentions `used_percentage` |
| `claude:herdr-hook` | A SessionStart hook names an existing `herdr-agent-state.sh` at an absolute path |
| `codex:home:<path>` | Each Codex home exists and contains `auth.json` |
| `codex:herdr-hook:<path>` | Each home's `hooks.json` has a SessionStart hook naming an existing `herdr-agent-state.sh` at an absolute path |

Claude settings come from `~/.claude/settings.json`, or an absolute `CLAUDE_CONFIG_DIR`. Bad settings skip the dependent Claude checks. Codex homes come from user config, an absolute `CODEX_HOME`, and existing `~/.codex*` directories, deduplicated by realpath. With no Codex configuration or homes, its home check is skipped. If HOME cannot be listed, `codex:home` reports a skip while explicitly selected homes are still checked. An `auth.json` file records a login; it does not prove the token is live.

Printed edits cover installation, PATH, JSON settings, logins and Herdr hooks. Herdr installs Codex hooks into `~/.codex`; for another home, link its `hooks.json` and `herdr-agent-state.sh`. Doctor reports bad user config as gaps; init and guide never read it.

### Guides and exit codes

`tool guide` lists six shipped guides, then the guides of the packages this workspace selects as `<package> <guide>: <description>`. `tool guide <name>` prints a shipped guide to stdout; `tool guide <package>` lists one package's guides and `tool guide <package> <guide>` prints one:

| Name | Purpose |
|------|---------|
| `charter` | The init conversation's questions and the charter's shape |
| `decisions` | The ASK entry's fields with examples, defaults, the two ask limit, parking and promises |
| `handoff` | The handoff steps, what mid-flight means and what the user is told |
| `herdr-core-handoff` | The handoff's verify, release and close on herdr-core |
| `memory` | The memory file format and what each type holds |
| `tools` | Generic traps in Claude Code delegates, the Codex CLI and the shell |

Guide accepts no command flags. Init accepts only `--master` and `--json`; doctor accepts only `--json`. These three commands run without an existing workspace and use the launch directory, selected with `--cwd` if needed. `--model` applies only to launches and is refused with exit 2.

For init, doctor and guide, exit 0 means done. Doctor exits 1 when it finds at least one gap; init exits 1 on a write failure and lists completed writes without rolling them back. Exit 2 means invalid usage, an unknown guide name, a package guide refused (unknown package, undeclared guide, or a package the charter does not name) or a flag belonging to another command. Under `--show-prompt`, a tool refusal exits 1, not 2.

A package tool, `shepherd tool <package> <tool> [args...]`, is routed before the framework parser, so its own flags reach it untouched, and it exits with the tool's code. A refusal (package not selected by the charter, tool not declared, file missing or not executable, contract not 1, the name in two locations, no workspace) exits 2 with one `shepherd:` line. The workspace that authorizes the run is `SHEPHERD_WORKSPACE`, which every launch sets to its launch directory, else the nearest workspace from the working directory upward. The variable authorizes package runs and package guides, and nothing else; it is inherited by nested sessions and forks started from the session, so it never identifies one. [PACKAGES.md](PACKAGES.md) is the contract.

### Configuration

Configuration is layered from the user file at `$XDG_CONFIG_HOME/shepherd/config.json`, or `~/.config/shepherd/config.json` when `XDG_CONFIG_HOME` is unset, followed by `.shepherd/config.json` files from enclosing workspaces through the current workspace. User configuration may set `marks`, `windows`, `start`, `handoffCeilings`, and `codex` values for `home` or `homeFile`, `model`, and `effort`. Workspace configuration may set `marks`, `windows`, `start`, `handoffCeilings`, the noninherited `sessionPrefix`, and the noninherited `autonomy`. `windows.pendingDays` (default 14) is the age in days a `pending.md` bullet must exceed to be reported stale; `start.journalWords` (default 1,500) is the journal budget of `tool start` when `--budget` is not given. Both are positive integers. Unknown or misplaced keys are errors. Run `shepherd --help` for the generated option reference.

`autonomy` records whether the workspace grants the Shepherd autonomous work, for a scheduled caller to read with `tool query autonomy`: `{"enabled": true, "until": "2026-10-20"}`. `enabled` is a boolean and `until` is optional. `until` is either a bare local date `YYYY-MM-DD`, which keeps the grant active through the end of that local day, or an instant `YYYY-MM-DDTHH:MM[:SS]` followed by `Z` or `+HH:MM`/`-HH:MM`, which keeps it active while the time is strictly before that instant. Both forms must be real calendar dates; hours run 00 to 23, minutes and seconds 00 to 59, offsets up to 14 hours. Without `until` an enabled grant does not expire. The key is noninherited: only the workspace's own file sets it, an enclosing workspace's grant never applies, and the user file does not accept it. Nothing in Troupe writes it yet.

`handoffCeilings` maps model IDs to percentages of the context window. Values must be numbers greater than 0 and at most 100; fractional percentages are allowed. Individual entries merge from user to enclosing workspaces to the current workspace, and an invalid entry rejects its entire file with a `ConfigProblem`, like other keys. Exact model IDs win. Reserved entries `claude` and `codex` supply family defaults (45% and 80%), and `default` supplies the conservative fallback (45%) when neither model nor backend identifies a family. Claude IDs and the `opus`, `sonnet`, `haiku` aliases use `claude`; GPT and Codex IDs use `codex`. These family names match exactly or with a hyphen suffix. An absent or unrecognized model uses the selected backend's family value: `o3` and `o4-mini` on Codex use `codex`. An exact model entry still wins. For example, in either configuration layer:

```json
{
  "handoffCeilings": {
    "claude": 45,
    "codex": 80,
    "default": 45,
    "claude-opus-4-6": 48,
    "gpt-5.6-sol": 85
  }
}
```

The built-in Claude figure is the midpoint of the previous 40 to 50% advice. Codex/GPT starts at 80%. Configuration lets each model's observed behavior determine its ceiling.

## Terminal host

One function decides which terminal host a process runs in, `detectHost` in `lib/shepherd/host.ts`. The launcher decides by it for every launch and preview, `tool start` and `tool check` in its three forms call it once per run, and `query sessions` calls it. The rule: `TERM_PROGRAM=herdr` and `HERDR_ENV=1` means the Herdr TUI; else `HC_TERMINAL_ID` set and `hc get` shows a live terminal whose pid is an ancestor of this process means herdr-core; else none.

The TUI answer carries the pane from `HERDR_PANE_ID` and comes from variables alone. `hostFromEnv` reads only variables and answers TUI, none, or that the proof is needed; it never answers herdr-core. The proof reads the record `hc get` shows as `terminal.get` over the core's Unix socket and never runs `hc`, because an `hc` command can start a core and a socket connect starts nothing. The sockets are tried in order, and the first that answers wins: `HC_TERMINAL_SOCKET`, `HC_SOCKET`, then the first line of `core.lock` under `${XDG_STATE_HOME:-$HOME/.local/state}/herdr-core/${HC_SESSION:-default}/`. Each connect and each reply has one second. Then `ps -o ppid= -p <pid>` walks up from this process, at most 64 steps, stopping at pid 1. A none after a failed proof carries one of these reasons: `no core socket answered`, `terminal <id> not found`, `terminal <id> has finished`, `this process does not run inside terminal <id>`, `the ancestor walk failed: <ps error>`, `the ancestor walk passed 64 steps`. A none without `HC_TERMINAL_ID` has no reason. Every answer says whether both hosts' variables are present (`HERDR_ENV=1` and `HC_TERMINAL_ID`): a TUI started inside a core terminal is the TUI, and a core started from a TUI pane, whose terminals say `TERM_PROGRAM=ghostty`, is herdr-core once proven. Detection never throws.

A resumed or forked conversation keeps the system prompt of its first launch until the conversation is compacted, and with it that launch's `Terminal host` line and its host module: the launcher composes a new prompt for the host the resume runs in, and the harness does not put it before the model (seen once, on a Claude resume; not checked with a fork or with Codex, which are treated the same). Resuming in the other host a conversation first launched in the Herdr TUI or in herdr-core is not supported: a host change needs a fresh conversation. At an interactive resume or fork inside a host the launcher prints one line on stdout before the harness starts, naming the host and saying so: `shepherd: terminal host: <host>; a resumed or forked conversation keeps the system prompt of its first launch, so if that launch was in another host, start a fresh conversation here`. In print mode the same line goes to stderr, so stdout stays the answer; a preview prints none, and outside both hosts there is none. The line prints for every resume that passes through the launcher (what the launcher calls a resume: `--resume`, `--continue`, `--from-pr`, `--teleport` and Claude's `--fork-session` with `--resume`; Codex `resume` and `fork`), and the launcher knows nothing of the first launch's host. A conversation resumed by the harness directly, or from its own picker, gets no line. At an interactive Codex launch in a core terminal, a resume included, the launcher prints on stdout before the harness starts, after that line where there is one: `shepherd: a Codex Shepherd on herdr-core is not supported in this version: shepherd tool will report no terminal host from its shell`, because Codex's sandbox refuses the `ps` the proof walks with. It does not block the launch; in print mode and in a preview there is no such line.

## Backends

Shepherd declares Claude first, so Claude is the default. Select Codex with `--backend codex`; backend selection is never taken from the environment. Both backends receive the same prompt layers, but the generated context header names the selected backend. Codex receives the composed prompt as `developer_instructions`. Backend executables are found on `PATH`.

The Claude child receives neither a framework-root variable nor an inherited project-directory variable. Both backends receive `SHEPHERD_WORKSPACE`, the launch directory, which authorizes package tool runs and package guides. Claude settings contain only the declared rules, any enclosing-workspace additions, one `Bash(shepherd tool <package> <tool> *)` rule per read tool of a selected package, and `Bash(shepherd tool guide *)` once a selected package declares a guide. Codex gets no package rules: it takes no per-session rules, and an exec-policy allow would run a tool outside the sandbox, so under `workspace-write` a tool that needs the network or writes outside the workspace may escalate; [PACKAGES.md](PACKAGES.md) says how to add a prompt rule by hand. Codex inherits its own configuration and adds `--skip-git-repo-check` for print mode outside a Git worktree.

## Evals

Shepherd evals run on demand to show whether Shepherd's behaviour is heading the right way; no change needs a result before it merges. `bun run evals:shepherd` builds the current tree into scratch, runs six synthetic trials and writes the result for the exact source hash, which you commit with its evidence. An informational CI check reports a committed result for a pull request's source and fails only on a record that does not verify. See [SHEPHERD-EVALS.md](SHEPHERD-EVALS.md).
