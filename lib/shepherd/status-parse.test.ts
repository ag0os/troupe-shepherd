import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { checkWorkspace } from "./check";
import {
	DEFAULT_HANDOFF_CEILINGS,
	DEFAULT_MARKS,
	DEFAULT_START,
	DEFAULT_WINDOWS,
} from "./config";
import { localDate } from "./dates";
import { statusItems } from "./query-items";
import { listedSessions, noNext } from "./status-parse";
import { makeTree, OFF_SHAPE_CURRENT } from "./test-support";
import { discoverTree } from "./tree";

describe("statusItems", () => {
	// The status view shows an entry's question and not its fields.
	test("shows wrapped ASK questions without fields before applying the status cut", () => {
		const question =
			"draft: choose the compact version or the expanded version with notes";
		const current =
			"## Items\n- **ASK** [draft](work/in-progress/draft/STATUS.md): choose the compact\n  version or the expanded version with notes\n  since: 2026-03-02\n  asked: 2026-03-02, 2026-03-03\n  stops: the review\n  default: none: the user chooses\n- **NEXT** plain\n  continued\n";
		expect(statusItems(current)).toEqual([
			{ word: "ASK", known: true, text: question, line: 2 },
			{ word: "NEXT", known: true, text: "plain continued", line: 8 },
		]);
		const longQuestion = "x".repeat(151);
		expect(
			statusItems(`## Items\n- **ASK** ${longQuestion}\n  since: 2026-03-02`)[0]
				?.text,
		).toBe(`${"x".repeat(147)}...`);
	});

	// Fields on other status words are ignored: only an ASK's view drops its fields.
	test("prints entries of other status words whole, label-like prose included", () => {
		const current = [
			"## Items",
			"- **WAITING** on the printer vendor; since: 2026-11-18 they have the file",
			"  due: Friday, per their mail",
			"  then collect the proofs",
			"- **SCHEDULED** renew the certificate; due: 2026-12-01",
			"- **NEXT** call fn[0](a, b) before the migration",
			"- **ASK** which layout: compact or detailed",
			"  since: 2026-11-18; asked: 2026-11-18",
			"  stops: the report",
			"  default: none: the user chooses",
			"  parked: 2026-11-20",
			"",
		].join("\n");
		expect(statusItems(current).map(({ text }) => text)).toEqual([
			"on the printer vendor; since: 2026-11-18 they have the file due: Friday, per their mail then collect the proofs",
			"renew the certificate; due: 2026-12-01",
			"call fn[0](a, b) before the migration",
			"which layout: compact or detailed",
		]);
	});

	// The status view marks a parked ASK: a `parked:` date and two `asked:` dates; the mark is inside the cut.
	test("marks a parked ASK before the cut and leaves a park with one ask unmarked", () => {
		const current = [
			"## Items",
			"- **ASK** which layout: compact or detailed",
			"  since: 2026-11-18; asked: 2026-11-18, 2026-11-19",
			"  default: none: the user chooses",
			"  parked: 2026-11-20",
			"- **ASK** which font",
			"  since: 2026-11-18; asked: 2026-11-18",
			"  parked: 2026-11-20",
			`- **ASK** ${"y".repeat(160)}`,
			"  since: 2026-11-18; asked: 2026-11-18, 2026-11-18",
			"  parked: 2026-11-18",
			"",
		].join("\n");
		const items = statusItems(current);
		expect(items.map(({ text }) => text)).toEqual([
			"(parked 2026-11-20) which layout: compact or detailed",
			"which font",
			`(parked 2026-11-18) ${"y".repeat(127)}...`,
		]);
		expect(items[2]?.text).toHaveLength(150);
		expect(Object.keys(items[0] ?? {})).toEqual([
			"word",
			"known",
			"text",
			"line",
		]);
	});

	// The status view judges a park on the day it is given: a park dated after that day is no park.
	test("marks a park only from its own date on the given day", () => {
		const current =
			"## Items\n- **ASK** q\n  since: 2026-11-20; asked: 2026-11-20, 2026-11-21\n  parked: 2026-11-22\n";
		expect(statusItems(current, localDate("2026-11-21"))[0]?.text).toBe("q");
		expect(statusItems(current, localDate("2026-11-22"))[0]?.text).toBe(
			"(parked 2026-11-22) q",
		);
	});

	// Q04: the mark needs a park and two asks, not a valid since (choice 12).
	test("marks a park that has no since", () => {
		expect(
			statusItems(
				"## Items\n- **ASK** q\n  asked: 2026-11-20, 2026-11-21\n  parked: 2026-11-21\n",
				localDate("2026-11-29"),
			)[0]?.text,
		).toBe("(parked 2026-11-21) q");
	});

	test("is the query's entry shape: off-shape entries are skipped", () => {
		expect(
			statusItems(OFF_SHAPE_CURRENT).map(({ word, known, line }) => ({
				word,
				known,
				line,
			})),
		).toEqual([
			{ word: "NEXT", known: true, line: 7 },
			{ word: "CANDIDATE", known: true, line: 10 },
			{ word: "BLOCKED", known: false, line: 11 },
		]);
	});

	test("warns on off-shape entries and keeps the unknown word finding", () => {
		const fixture = makeTree({
			"root/.shepherd/charter.md": "Charter",
			"root/.shepherd/CURRENT.md": OFF_SHAPE_CURRENT,
		});
		try {
			const tree = discoverTree(join(fixture.root, "root"));
			const findings = checkWorkspace(
				tree.root,
				tree,
				{
					marks: { ...DEFAULT_MARKS },
					windows: { ...DEFAULT_WINDOWS },
					start: { ...DEFAULT_START },
					handoffCeilings: { ...DEFAULT_HANDOFF_CEILINGS },
					codex: {},
					problems: [],
				},
				new Date(2026, 9, 15),
			);
			expect(
				findings
					.filter(({ code }) => code.startsWith("status-"))
					.map(({ level, code, line }) => ({ level, code, line })),
			).toEqual([
				{ level: "warn", code: "status-entry-off-shape", line: 8 },
				{ level: "warn", code: "status-entry-off-shape", line: 9 },
				{ level: "warn", code: "status-word-unknown", line: 11 },
			]);
			expect(
				findings.find(({ code }) => code === "status-entry-off-shape")?.message,
			).toBe(
				'entry starts with **ASK: consulting**; the records guide\'s shape is "- **WORD** text"; query items skips it',
			);
		} finally {
			fixture.cleanup();
		}
	});

	test("warns when CURRENT has no Items section", () => {
		const fixture = makeTree({
			"root/.shepherd/charter.md": "Charter",
			"root/.shepherd/CURRENT.md": "Updated: 2026-10-15\n- **NEXT** loose\n",
		});
		try {
			const tree = discoverTree(join(fixture.root, "root"));
			const findings = checkWorkspace(
				tree.root,
				tree,
				{
					marks: { ...DEFAULT_MARKS },
					windows: { ...DEFAULT_WINDOWS },
					start: { ...DEFAULT_START },
					handoffCeilings: { ...DEFAULT_HANDOFF_CEILINGS },
					codex: {},
					problems: [],
				},
				new Date(2026, 9, 15),
			);
			expect(statusItems("Updated: 2026-10-15\n- **NEXT** loose\n")).toEqual(
				[],
			);
			expect(
				findings.find(({ code }) => code === "items-section-missing"),
			).toMatchObject({ level: "warn", file: "CURRENT.md" });
		} finally {
			fixture.cleanup();
		}
	});

	test("finds all five known words in Items and detects no NEXT", () => {
		const text = `**NEXT**: outside Items is prose
## Items
- **NEXT**: first
- **ASK** - second
- **WAITING** (third)
* **SCHEDULED** fourth
- **CANDIDATE**: fifth
## Notes
No NEXT is set`;

		expect(statusItems(text).map(({ word }) => word)).toEqual([
			"NEXT",
			"ASK",
			"WAITING",
			"SCHEDULED",
			"CANDIDATE",
		]);
		expect(noNext(text)).toBeTrue();
	});

	test("counts a legend only inside Items", () => {
		const legend = `## Legend
- **NEXT**: what is next
- **ASK**: waiting on the user
- **WAITING**: waiting elsewhere`;
		expect(statusItems(legend)).toEqual([]);
		expect(
			statusItems(
				`## Items\n- **NEXT**: one\n- **ASK**: two\n- **NEXT**: three`,
			),
		).toHaveLength(3);
	});

	test("takes known and unknown words from Items only", () => {
		const items = statusItems(`- **BLOCKED**: outside
**NEXT**: outside known
## Items
- **CHECK**: inside
### Detail
* **PAUSED** waiting
## Notes
- **OTHER**: outside`);

		expect(
			items.map(({ word, known, line }) => ({ word, known, line })),
		).toEqual([
			{ word: "CHECK", known: false, line: 4 },
			{ word: "PAUSED", known: false, line: 6 },
		]);
	});

	test("detects an unknown word whose colon is inside the bold markers", () => {
		expect(statusItems("## Items\n- **BLOCKED:** needs access")).toEqual([
			{
				word: "BLOCKED",
				known: false,
				text: "needs access",
				line: 2,
			},
		]);
	});

	test("cleans links and bold markers and cuts text to 150 characters", () => {
		const long = "x".repeat(160);
		const items = statusItems(
			`## Items\n- **NEXT**: Read [the plan](docs/plan.md)\n- **CHECK**: ${long}`,
		);

		expect(items[0]?.text).toBe("Read the plan");
		expect(items[1]?.text).toBe(`${"x".repeat(147)}...`);
		expect(items[1]?.text).toHaveLength(150);
	});

	test("reports unknown status words as findings", () => {
		const fixture = makeTree({
			"root/.shepherd/charter.md": "Charter",
			"root/.shepherd/CURRENT.md":
				"Updated: 2026-10-05\n## Items\n- **BLOCKED**: needs access",
		});
		try {
			const tree = discoverTree(join(fixture.root, "root"));
			const findings = checkWorkspace(
				tree.root,
				tree,
				{
					marks: { ...DEFAULT_MARKS },
					windows: { ...DEFAULT_WINDOWS },
					start: { ...DEFAULT_START },
					handoffCeilings: { ...DEFAULT_HANDOFF_CEILINGS },
					codex: {},
					problems: [],
				},
				new Date(2026, 9, 5),
			);
			expect(
				findings.find(({ code }) => code === "status-word-unknown"),
			).toEqual({
				level: "warn",
				code: "status-word-unknown",
				file: "CURRENT.md",
				line: 3,
				message: "unknown status word `BLOCKED`",
			});
		} finally {
			fixture.cleanup();
		}
	});
});

/** The harness the first session of a Live sessions line is read as. */
const harness = (line: string) => {
	const [session] = listedSessions(`## Live sessions\n- ${line}`);
	if (!session) return "no session";
	const marks = [
		...(session.codex ? ["codex"] : []),
		...(session.antigravity ? ["antigravity"] : []),
		...(session.noHarness ? ["none"] : []),
	];
	return marks.length > 0 ? marks.join(" and ") : "claude";
};

/** Each line beside the harness it is read as. */
const harnesses = (cases: readonly (readonly [string, string])[]) =>
	cases.map(([line]) => [line, harness(line)]);

describe("listedSessions", () => {
	test("parses active and retired clauses and retired continuations", () => {
		const sessions = listedSessions(`## Live sessions
- forge-main-1 (took over; forge-old-1 retired)
- done-one ended
  done-two
## Notes
- ignored-one`);

		expect(sessions).toEqual([
			{
				name: "forge-main-1",
				line: 2,
				retired: false,
				subagent: false,
				codex: false,
				noHarness: true,
			},
			{
				name: "forge-old-1",
				line: 2,
				retired: true,
				subagent: false,
				codex: false,
			},
			{
				name: "done-one",
				line: 3,
				retired: true,
				subagent: false,
				codex: false,
			},
			{
				name: "done-two",
				line: 4,
				retired: true,
				subagent: false,
				codex: false,
			},
		]);
	});

	// AG3: the harness of a line is the word its first field begins with, the
	// field that runs from the name to the first comma or semicolon; no word
	// after it counts.
	test("reads the harness from the first field after the name", () => {
		const cases = [
			["w-1: agy, Gemini Hydrogen low, Shepherd", "antigravity"],
			["w-1: Antigravity, Gemini Hydrogen", "antigravity"],
			["`w-1` (antigravity)", "antigravity"],
			["**w-1**: AGY, Gemini", "antigravity"],
			["w-1, agy, Gemini", "antigravity"],
			["w-1 agy-cli", "antigravity"],
			["w-1: agy cli, Gemini", "antigravity"],
			["w-1: agy, reviews the Claude module", "antigravity"],
			["w-1: agy, reviews the Codex module", "antigravity"],
			["w-1: agy, Claude Sonnet 4.6, item x", "antigravity"],
			["w-1: Claude", "claude"],
			["w-1: claude, Opus", "claude"],
			["w-1: Claude Code, Opus, the agy slice", "claude"],
			["w-1: Claude Code (auto mode), Opus", "claude"],
			["w-1: claude-code, the agy slice", "claude"],
			["w-1: claude cli; the agy slice", "claude"],
			["w-1: Claude Code, now on agy", "claude"],
			["w-1: Codex, the agy slice", "codex"],
			["w-1: codex-cli, the Antigravity slice", "codex"],
			["w-1: Codex delegate for evals, GPT", "codex"],
			["w-1", "none"],
			["w-1: Opus 5.5, Claude Code, x", "none"],
			["w-1: Opus, branch refine/agy-sessions", "none"],
			["w-1: reviews the agy slice, Claude Code", "none"],
			["w-1: Opus, serves Antigravity support", "none"],
			["w-1: was codex, now agy", "none"],
			["w-1: pairs with agy, Codex", "none"],
		] as const;
		expect(harnesses(cases)).toEqual(cases.map((entry) => [...entry]));
		expect(listedSessions("## Live sessions\n- w-1 agy retired")[0]).toEqual({
			name: "w-1",
			line: 2,
			retired: true,
			subagent: false,
			codex: false,
		});
	});

	// AG24: marks, spaces and at most one separator stand between the name and
	// its first field. A semicolon ends the clause, so it is never skipped, and
	// a field left empty names no harness. A tilde is no such mark: it strikes a
	// word out or begins a home path, so none stands before or in the harness.
	test("starts the first field past one separator and never past a semicolon", () => {
		const cases = [
			["ws-1, agy", "antigravity"],
			["ws-1 - agy, Gemini", "antigravity"],
			["ws-1 \u2014 agy, Gemini", "antigravity"],
			["ws-1 = agy", "antigravity"],
			["ws-1 | agy | Gemini", "antigravity"],
			["ws-1 > agy", "antigravity"],
			["ws-1 -> agy", "antigravity"],
			["ws-1 => Codex, GPT", "codex"],
			["ws-1 \u2192 Claude Code, Opus", "claude"],
			["**ws-1:** Claude Code, Opus", "claude"],
			["ws-1: _agy_", "antigravity"],
			['"ws-1": agy', "antigravity"],
			["ws-1: ~~Claude Code~~, agy", "none"],
			["ws-1: ~~Codex~~, agy", "none"],
			["ws-1: ~claude, agy", "none"],
			["ws-1: ~agy~", "none"],
			["ws-1: ~agy/notes", "none"],
			["ws-1: Claude ~~Code~~, agy", "none"],
			["ws-1: __Codex__, GPT, task", "codex"],
			["ws-1: __Claude Code__", "claude"],
			['ws-1: "Claude Code", Opus', "claude"],
			["ws-1: \u201cagy\u201d, Gemini", "antigravity"],
			["ws-1: [agy], Gemini", "antigravity"],
			["ws-1: , Claude Code, task", "none"],
			["ws-1: , Codex, task", "none"],
			["ws-1,, Claude Code", "none"],
			["ws-1: ; Claude Code", "none"],
			["ws-1; Claude Code retired", "none"],
			["ws-1 ; Codex retired", "none"],
			["ws-1: - Claude Code", "none"],
			["ws-1:: Claude Code", "none"],
			["ws-1. Claude Code retired", "none"],
			["ws-1:", "none"],
		] as const;
		expect(harnesses(cases)).toEqual(cases.map((entry) => [...entry]));
	});

	// AG25: `Claude` alone is a harness only as the whole field, since agy runs
	// Claude models; `Claude Code` and `Claude CLI` may stand before more text.
	test("reads Claude before anything but Code or CLI as no harness", () => {
		const cases = [
			["w-1: Claude", "claude"],
			["w-1: **Claude**, Opus", "claude"],
			['w-1: "Claude", Opus', "claude"],
			["w-1: Claude.", "claude"],
			["w-1 (claude), runs agy", "claude"],
			["w-1: Claude CLI (auto mode), Opus", "claude"],
			["w-1: claude-code (auto mode), Opus", "claude"],
			["w-1: Claude Code: Opus", "claude"],
			["w-1: Claude Code on x", "claude"],
			["w-1: Claude (Sonnet 4.6), agy", "none"],
			["w-1: Claude: Sonnet 4.6, agy", "none"],
			["w-1: Claude - Sonnet 4.6, agy", "none"],
			['w-1: Claude "Opus", task', "none"],
			["w-1: Claude \u201cOpus\u201d, task", "none"],
			["w-1: Claude [Sonnet 4.6], agy", "none"],
			["w-1: Claude (auto mode), Opus", "none"],
			["w-1: __Claude__ Opus", "none"],
			["w-1 (claude): Opus", "none"],
			["w-1: Claude. Serves item x", "none"],
		] as const;
		expect(harnesses(cases)).toEqual(cases.map((entry) => [...entry]));
	});

	// AG27: what stands in parentheses between the name and a colon is skipped
	// when it names no harness and holds no semicolon.
	test("reads the harness past a parenthetical that names none", () => {
		const cases = [
			["ws-1 (t7): agy, Gemini", "antigravity"],
			["ws-1 (Herdr w2:p3): Claude Code", "claude"],
			["ws-1 (t7, Shepherd): Codex, GPT", "codex"],
			["**ws-1 (t7)**: agy", "antigravity"],
			["ws-1 (shepherd): Opus, Claude Code", "none"],
			["ws-1 (t7): , Claude Code", "none"],
			["ws-1 (t7) Claude Code", "none"],
			["ws-1 (t7), Claude Code", "none"],
			["ws-1 (agy): Gemini", "antigravity"],
			["ws-1 (agy): Claude Code", "none"],
			["ws-1 (was agy): Claude Code", "none"],
			["ws-1 (t7, agy): Claude Code", "none"],
			["ws-1 (took over; ws-0 retired): Claude Code", "none"],
		] as const;
		expect(harnesses(cases)).toEqual(cases.map((entry) => [...entry]));
	});

	// AG17: a first field that also names a different harness, or in which
	// another word follows `Claude` alone (a model name, and agy runs Claude
	// models), names no harness.
	test("reads no harness in a field that names two, nor in a Claude model's name", () => {
		const cases = [
			["w-1: Claude Code on the agy slice", "none"],
			["w-1: codex through claude", "none"],
			["w-1: agy after Claude Code", "none"],
			["w-1: Claude Code, then agy", "claude"],
			["w-1: Codex, was Codex", "codex"],
			["w-1: Codex and codex", "codex"],
			["w-1: Claude Sonnet 4.6 on agy", "none"],
			["w-1: Claude Opus 5.5", "none"],
			["w-1: **Claude** Opus 5.5, item x", "none"],
			["w-1: Claude Sonnet 4.6, agy", "none"],
			["w-1: Claude codebase review", "none"],
		] as const;
		expect(harnesses(cases)).toEqual(cases.map((entry) => [...entry]));
	});

	// AG9, AG26: agy may stand before a model and a slash; `claude/...` and
	// `codex/...` may be branches, so they name no harness at the start of the
	// field and no second one later in it.
	test("reads agy/model as agy and a claude/ or codex/ branch as no harness", () => {
		const cases = [
			["w-1: agy/gemini-hydrogen-low, item x", "antigravity"],
			["w-1: Antigravity/gemini-hydrogen", "antigravity"],
			["w-1: codex/gpt-6, item x", "none"],
			["w-1: codex/fix-login, agy", "none"],
			["w-1: claude/fix-login, agy", "none"],
			["w-1: Claude/sonnet-4.6, agy", "none"],
			["w-1: claude-code/fix-login, agy", "none"],
			["w-1: codex-cli/fix-login, agy", "none"],
			["w-1: Claude Code/opus, item x", "claude"],
			["w-1: branch claude/fix-login, agy", "none"],
			["w-1: branch codex/fix-login, agy", "none"],
			["w-1: Claude Code on codex/fix-login, Opus", "claude"],
			["w-1: agy on claude/fix-login, Gemini", "antigravity"],
			["w-1: Claude Code, now agy/gemini-hydrogen", "claude"],
			["w-1: Claude Code to agy/gemini-hydrogen", "none"],
			["w-1: ~/claude/notes, agy", "none"],
		] as const;
		expect(harnesses(cases)).toEqual(cases.map((entry) => [...entry]));
	});

	// AG10: a harness word is a whole word: a file name, a path or a longer
	// hyphenated word that begins or ends with one is none, and a full stop may
	// follow it.
	test("reads no harness in a file name, and one before a full stop", () => {
		const cases = [
			["w-1: edits CLAUDE.md, agy", "none"],
			["w-1: CLAUDE.md edits, agy", "none"],
			["w-1: reads agy.md, Claude Code", "none"],
			["w-1: agy.md, Claude Code", "none"],
			["w-1: codex-helper, agy", "none"],
			["w-1: Claude Code edits agy.md, Opus", "claude"],
			["w-1: Claude Code on feat/agy, Opus", "claude"],
			["w-1: Claude Code on pre-agy, Opus", "claude"],
			["w-1: Claude Code edits .agy files", "claude"],
			["w-1: agy.", "antigravity"],
			["w-1: agy. Serves item x", "antigravity"],
		] as const;
		expect(harnesses(cases)).toEqual(cases.map((entry) => [...entry]));
	});

	// AG11: A session's own name never says its harness.
	test("reads no harness in the session's own name", () => {
		const cases = [
			["claude-code: agy", "antigravity"],
			["codex-cli: agy", "antigravity"],
			["agy-cli: Claude Code", "claude"],
			["w-agy: Opus", "none"],
			["agy-1: Opus", "none"],
			["w-agy-1: Opus, Shepherd", "none"],
			["claude-1", "none"],
			["codex-1: Shepherd", "none"],
		] as const;
		expect(harnesses(cases)).toEqual(cases.map((entry) => [...entry]));
	});

	// AG12: The harness of a retired session does not mark the active session on
	// the same line, also when the retired name begins with the active one.
	test("reads no harness in a retired session's clause", () => {
		const cases = [
			["ws-0 (Claude Code) retired; ws-1, agy", "antigravity"],
			["ws-0 (agy) retired; ws-1, Claude Code", "claude"],
			["ws-1-old (Claude Code) retired; ws-1, agy", "antigravity"],
			["ws-0 (Claude Code) retired. ws-1: agy", "antigravity"],
			["ws-1: agy, took over; ws-0 (Claude Code) retired", "antigravity"],
			["ws-1; ws-0 (Claude Code) retired", "none"],
			["ws-1: Shepherd; agy, Gemini", "none"],
			["ws-1: Shepherd. agy, took over from ws-0 (retired)", "none"],
		] as const;
		expect(harnesses(cases)).toEqual(cases.map((entry) => [...entry]));
	});

	// AG18: the mark stands on active lines only, and not on a subagent's,
	// whose end is never judged.
	test("marks no harness on an active line only, never on a subagent's", () => {
		expect(
			listedSessions(
				"## Live sessions\n- w-1: Opus; w-0 retired\n- w-2 subagent\n- w-3 retired",
			).map(({ name, noHarness }) => [name, noHarness]),
		).toEqual([
			["w-1", true],
			["w-0", undefined],
			["w-2", undefined],
			["w-3", undefined],
		]);
	});

	// AG23: a line with Claude Code or Codex in its first field reads as that
	// harness, whatever a later field or another session's clause names.
	test("reads a Codex line that names Claude later as Codex, and the reverse", () => {
		const cases = [
			["w-1: Codex, reviews the Claude module", "codex"],
			["w-1: Codex, GPT; w-0 (Claude Code) retired", "codex"],
			["w-1: Codex, reads CLAUDE.md", "codex"],
			["w-claude-1: Codex, GPT", "codex"],
			["w-1: Claude Code, reviews the Codex module", "claude"],
		] as const;
		expect(harnesses(cases)).toEqual(cases.map((entry) => [...entry]));
	});

	test("marks subagent and Codex bullets", () => {
		expect(
			listedSessions(`### Live sessions
* agent-one subagent
* \`agent-two\` codex
* agent-three codex through claude`),
		).toEqual([
			{
				name: "agent-one",
				line: 2,
				retired: false,
				subagent: true,
				codex: false,
			},
			{
				name: "agent-two",
				line: 3,
				retired: false,
				subagent: false,
				codex: true,
			},
			{
				name: "agent-three",
				line: 4,
				retired: false,
				subagent: false,
				codex: false,
				noHarness: true,
			},
		]);
	});
});
