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
	if (session?.antigravity) return session.codex ? "both" : "antigravity";
	return session?.codex ? "codex" : "claude";
};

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

	// AG3: the first harness word of a line decides whether it is an agy line;
	// a longer hyphenated name or a path that holds "agy" is no harness word.
	test("marks a bullet whose first harness word is agy or Antigravity", () => {
		for (const [line, expected] of [
			["w-1: agy, Gemini Hydrogen low, Shepherd", "antigravity"],
			["w-1: Antigravity, Gemini Hydrogen", "antigravity"],
			["`w-1` (antigravity)", "antigravity"],
			["w-1 agy-cli", "antigravity"],
			["w-1: agy, reviews the Claude module", "antigravity"],
			["w-1: agy, reviews the Codex module", "antigravity"],
			["w-1: Claude Code, Opus, the agy slice", "claude"],
			["w-1: claude-code, the agy slice", "claude"],
			["w-agy-1: Opus, Shepherd", "claude"],
			["w-1: Opus, branch refine/agy-sessions", "claude"],
			["w-1: Codex, the agy slice", "codex"],
			["w-1: codex-cli, the Antigravity slice", "codex"],
		])
			expect([line, harness(line ?? "")]).toEqual([line, expected]);
		expect(listedSessions("## Live sessions\n- w-1 agy retired")[0]).toEqual({
			name: "w-1",
			line: 2,
			retired: true,
			subagent: false,
			codex: false,
		});
	});

	// AG9: A line that writes the harness as `agy/<model>` is an Antigravity
	// line, and a branch named `claude/...` or `codex/...` is no harness word.
	test("reads agy/model as agy and a claude/ or codex/ branch as no harness", () => {
		for (const [line, expected] of [
			["w-1: agy/gemini-hydrogen-low, item x", "antigravity"],
			["w-1: Antigravity/gemini-hydrogen", "antigravity"],
			["w-1: branch claude/fix-login, agy", "antigravity"],
			["w-1: branch codex/fix-login, agy", "antigravity"],
		])
			expect([line, harness(line ?? "")]).toEqual([line, expected]);
	});

	// AG10: A file name that holds a harness word is no harness word.
	test("reads no harness in a file name, and one before a full stop", () => {
		for (const [line, expected] of [
			["w-1: edits CLAUDE.md, agy", "antigravity"],
			["w-1: reads agy.md, Claude Code", "claude"],
			["w-1: agy.", "antigravity"],
			["w-1: agy. Serves item x", "antigravity"],
		])
			expect([line, harness(line ?? "")]).toEqual([line, expected]);
	});

	// AG11: A session's own name never says its harness.
	test("reads no harness in the session's own name", () => {
		for (const [line, expected] of [
			["claude-code: agy", "antigravity"],
			["codex-cli: agy", "antigravity"],
			["agy-cli: Claude Code", "claude"],
			["w-agy: Opus", "claude"],
			["agy-1: Opus", "claude"],
		])
			expect([line, harness(line ?? "")]).toEqual([line, expected]);
	});

	// AG12: The harness of a retired session does not mark the active session on
	// the same line.
	test("reads no harness in a retired session's clause", () => {
		for (const [line, expected] of [
			["ws-0 (Claude Code) retired; ws-1, agy", "antigravity"],
			["ws-0 (agy) retired; ws-1, Claude Code", "claude"],
			["ws-1: Shepherd; agy, Gemini", "antigravity"],
		])
			expect([line, harness(line ?? "")]).toEqual([line, expected]);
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
			},
		]);
	});
});
