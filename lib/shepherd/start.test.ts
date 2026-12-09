import { afterEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkWorkspace } from "./check";
import {
	captureState,
	commitCheckpoint,
	nextCheckpoint,
} from "./checkpoint-write";
import { loadConfig } from "./config";
import { recordFreshness } from "./freshness";
import { TEMPLATES } from "./guides";
import type { Host } from "./host";
import { renderStart, runStart, startJson } from "./start";
import { collectStart } from "./start-collect";
import { fakeToolEnv, makeTree } from "./test-support";
import { words } from "./text";
import { discoverTree } from "./tree";

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});
function fixture(files: Record<string, string> = {}) {
	const f = makeTree(
		Object.fromEntries(
			Object.entries({
				"CURRENT.md":
					"# Current\nUpdated: 2026-10-05\nKeep the important line\n",
				"charter.md": "charter",
				"pending.md": "",
				"MEMORY.md": "memory index",
				"docs/INDEX.md": "docs index",
				"journal.md":
					"## 2026-10-04\n- 09:00 first entry\n- 10:00 second entry\n## 2026-10-05\n- 11:00 newest entry\n",
				...files,
			}).map(([path, text]) => [`.shepherd/${path}`, text]),
		),
	);
	cleanups.push(f.cleanup);
	const tree = discoverTree(f.root);
	const workspace = tree.root;
	const env = fakeToolEnv({ home: f.root });
	const config = loadConfig({
		home: f.root,
		env: {},
		workspaceChain: [f.root],
	});
	const collect = (budget?: number) =>
		collectStart(workspace, env, config, budget);
	const put = (path: string, text: string) => {
		const full = join(workspace.state, path);
		mkdirSync(dirname(full), { recursive: true });
		writeFileSync(full, text);
	};
	const certify = () => {
		const held = captureState(workspace, env);
		commitCheckpoint(
			workspace.state,
			held,
			nextCheckpoint(held, {
				written: env.now.toISOString(),
				session: "test-session",
			}),
		);
	};
	return { tree, workspace, env, config, collect, certify, put };
}

/**
 * Whether this runtime and filesystem report a file's birth time. Bun 1.2.22
 * on Linux reports 0, and the running session's transcript is recognized by
 * a birth time after the last record (sessions.ts), so the rule below cannot
 * hold there and its cases are skipped rather than run against the epoch.
 */
const REPORTS_BIRTHTIME = (() => {
	const dir = mkdtempSync(join(tmpdir(), "shepherd-birthtime-"));
	try {
		const probe = join(dir, "probe");
		writeFileSync(probe, "probe");
		return statSync(probe).birthtimeMs > 0;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
})();

for (const predecessorMinutes of [undefined, 39, 20]) {
	test.skipIf(!REPORTS_BIRTHTIME)(
		`start ignores its fresh transcript with predecessor ${predecessorMinutes} minutes ago while status still measures it`,
		() => {
			const f = fixture();
			const dir = join(
				f.env.home,
				".claude/projects",
				f.workspace.dir.replace(/[^A-Za-z0-9]/g, "-"),
			);
			mkdirSync(dir, { recursive: true });
			const self = join(dir, "self.jsonl");
			writeFileSync(self, "activity");
			// A clock of its own, not the birth time: a second after the write.
			const now = new Date(Date.now() + 1000);
			f.env.clock = () => new Date(now);
			const record = new Date(now.getTime() - 40 * 60_000);
			for (const file of ["CURRENT.md", "journal.md"])
				utimesSync(join(f.workspace.state, file), record, record);
			utimesSync(self, now, now);
			if (predecessorMinutes !== undefined) {
				const predecessor = join(dir, "predecessor.jsonl");
				writeFileSync(predecessor, "old activity");
				const modified = new Date(now.getTime() - predecessorMinutes * 60_000);
				utimesSync(predecessor, modified, modified);
			}
			const data = f.collect();
			expect(data.assessment.freshness).toStartWith(
				predecessorMinutes === 20 ? "STALE? 20 min" : "record up to date",
			);
			expect(renderStart(data, [])).toContain(data.assessment.freshness);
			expect(recordFreshness(f.workspace, f.env)).toStartWith("STALE? 40 min");
		},
	);
}

test("start header uses the local date and UTC-3 offset at 23:30", () => {
	const f = fixture();
	const script = `
		import { collectStart } from ${JSON.stringify(join(import.meta.dir, "start-collect.ts"))};
		import { renderStart } from ${JSON.stringify(join(import.meta.dir, "start.ts"))};
		import { fakeToolEnv } from ${JSON.stringify(join(import.meta.dir, "test-support.ts"))};
		const env = fakeToolEnv({
			home: ${JSON.stringify(f.env.home)},
			clock: () => new Date("2026-10-14T02:30:00Z"),
		});
		const data = collectStart(${JSON.stringify(f.workspace)}, env, ${JSON.stringify(f.config)});
		console.log(JSON.stringify({ now: data.now, text: renderStart(data, []) }));
	`;
	const child = Bun.spawnSync([process.execPath, "-e", script], {
		env: { ...process.env, TZ: "America/Argentina/Salta" },
	});
	expect(child.exitCode).toBe(0);
	const result = JSON.parse(child.stdout.toString());
	expect(result.now).toBe("2026-10-13T23:30:00-03:00");
	expect(result.text).toContain("2026-10-13T23:30:00-03:00");
});

test("no checkpoint prints fallback section dates and RECONCILE", () => {
	const f = fixture();
	const text = renderStart(f.collect(), []);
	expect(text).toContain("RECONCILE");
	expect(text).toContain("last two sections (2026-10-04, 2026-10-05)");
});
// `## Next` closes the view with one step; the rest is the base prompt's to say.
test("start ends with one next step", () => {
	const f = fixture();
	const text = renderStart(f.collect(), []);
	expect(text.split("\n\n## Next\n")[1]).toBe(
		"Run `shepherd tool checkpoint` after you reconcile and at handoff.",
	);
});
test("certified unchanged workspace prints CLEAN", () => {
	const f = fixture();
	f.certify();
	expect(renderStart(f.collect(), [])).toContain("\nCLEAN\n");
});
test("budget retains a contiguous newest suffix and exact cut words and lines", () => {
	const f = fixture();
	const d = f.collect(8);
	expect(d.journal.entries.map((e) => e.line)).toEqual([3, 5]);
	expect(d.journal.cut).toEqual({
		entries: 1,
		words: 4,
		from: "journal.md:2",
		to: "journal.md:2",
	});
	expect(d.journal.text).toStartWith(
		"[cut: 1 earlier entries, 4 words, journal.md lines 2 to 2:",
	);
});
test("zero budget prints the cut notice and uncertified count without entries", () => {
	const d = fixture().collect(0);
	expect(d.journal.entries).toEqual([]);
	expect(d.journal.text.split("\n")).toHaveLength(2);
	expect(d.journal.text.split("\n")[1]).toBe(
		`${d.journal.uncertified} uncertified entries before the reviewed range`,
	);
	expect(d.journal.cut?.entries).toBe(3);
});
test("newest entry over budget is whole including continuation", () => {
	const d = fixture({
		"journal.md":
			"## 2026-10-05\n- old\n- a very long newest entry\n  with a continuation\n",
	}).collect(2);
	expect(d.journal.entries).toHaveLength(1);
	expect(d.journal.text).toContain(
		"a very long newest entry with a continuation",
	);
	expect(d.journal.text).toContain("printed whole");
});
test("stops at an oversized predecessor instead of filling from older entries", () => {
	const d = fixture({
		"journal.md":
			"## 2026-10-05\n- tiny\n- a very large middle entry taking many words\n- newest\n",
	}).collect(5);
	expect(d.journal.entries.map((e) => e.line)).toEqual([4]);
	expect(d.journal.cut?.entries).toBe(2);
});
test("cross file cut reports both file and line endpoints", () => {
	const d = fixture({
		"archive/journal/2026-10.md": "## 2026-10-04\n- archived first\n",
		"journal.md": "## 2026-10-05\n- second\n- newest\n",
	}).collect(2);
	expect(d.journal.text).toContain(
		"archive/journal/2026-10.md:2 to journal.md:2",
	);
});
test("CURRENT over 5000 words and This week section are printed whole", () => {
	const current = `## This week\n${"word ".repeat(5001)}`;
	const f = fixture({ "CURRENT.md": current });
	expect(renderStart(f.collect(0), [])).toContain(current);
});
test("pending non-bullet warnings are printed", () => {
	expect(
		renderStart(
			fixture({ "pending.md": "Warning: preserve this work" }).collect(),
			[],
		),
	).toContain("Warning: preserve this work");
});
const pendingTemplate =
	"# Pending\n\nDiscoveries not yet in their place: one bullet each, date first, then what, then `->` where it goes. Shown whole at\nevery session start. Remove a line when its destination carries it, and journal the move.\n";

test("exact 4.4 pending template prints none when registered", () => {
	const registered = TEMPLATES.find(
		(template) => String(template.path) === "pending.md",
	);
	if (registered) expect(registered.text).toBe(pendingTemplate);
	expect(fixture({ "pending.md": pendingTemplate }).collect().pending).toBe(
		registered ? "none" : pendingTemplate,
	);
	expect(
		fixture({ "pending.md": `${pendingTemplate}Warning\n` }).collect().pending,
	).toBe(`${pendingTemplate}Warning\n`);
});
test("empty and whitespace pending are explicit when a template is registered", () => {
	const registered = TEMPLATES.some(
		(template) => String(template.path) === "pending.md",
	);
	for (const pending of ["", " \t\n"])
		expect(fixture({ "pending.md": pending }).collect().pending).toBe(
			registered ? "(empty file)" : "none",
		);
	const f = fixture();
	rmSync(join(f.workspace.state, "pending.md"));
	expect(f.collect().pending).toBe("none");
});
test("missing CURRENT forces reconciliation", () => {
	const f = fixture();
	f.certify();
	rmSync(join(f.workspace.state, "CURRENT.md"));
	const d = f.collect();
	expect(d.assessment.verdict).toBe("RECONCILE");
	expect(d.current).toBe("CURRENT.md is missing");
});
test("fallback findings warn of misfiled headings", () => {
	const f = fixture();
	expect(
		renderStart(f.collect(), [
			{
				level: "warn",
				code: "journal-heading-order",
				file: "journal.md",
				message: "slip",
			},
		]),
	).toContain("headings may be misfiled; see check findings");
});
test("orphans follow the slice and remain visible at zero budget", () => {
	const d = fixture({
		"journal.md": "- orphan warning\n## 2026-10-05\n- dated\n",
	}).collect(0);
	expect(d.journal.text).toContain(
		"entries without a heading (not certified: give them a heading)\njournal.md:1 orphan warning",
	);
});
function findingsFixture() {
	return fixture({
		"MEMORY.md": "[missing](memories/missing.md)",
		"docs/INDEX.md": "[missing](missing.md)",
		"HANDOFF.md": "legacy briefing",
	});
}

test("check body and JSON match error and warn findings from a certified full fixture", () => {
	const f = findingsFixture();
	f.certify();
	const data = f.collect();
	expect(data.assessment.status).toBe("ok");
	expect(data.assessment.boundary.state).toBe("found");
	expect(data.assessment.dropped).toBeDefined();
	const findings = checkWorkspace(
		f.workspace,
		f.tree,
		f.config,
		f.env.now,
		f.env.home,
		f.env,
	);
	for (const level of ["error", "warn", "info"])
		expect(findings.some((finding) => finding.level === level)).toBe(true);
	const expected = findings
		.filter(({ level }) => level !== "info")
		.sort(
			(a, b) =>
				Number(a.level === "warn") - Number(b.level === "warn") ||
				a.file.localeCompare(b.file),
		);
	const expectedBody = [
		`${expected.filter(({ level }) => level === "error").length} errors, ${expected.filter(({ level }) => level === "warn").length} warnings`,
		...expected.map(
			(finding) =>
				`  ${finding.level.toUpperCase().padEnd(5)} ${finding.file}${finding.line ? `:${finding.line}` : ""}  ${finding.message}`,
		),
	].join("\n");
	const result = runStart(f.workspace, f.tree, f.env, f.config, {
		json: true,
		today: f.env.now,
	});
	expect(result.code).toBe(0);
	expect(JSON.parse(result.text).findings).toEqual(expected);
	const human = runStart(f.workspace, f.tree, f.env, f.config, {
		json: false,
		today: f.env.now,
	}).text;
	const body = human.split("## Check\n")[1]?.split("\n\n## Next")[0];
	expect(body).toBe(expectedBody);
	for (const finding of findings.filter(({ level }) => level === "info"))
		expect(body).not.toContain(finding.message);
});
test("JSON counts each printed source body and findings and sums sources", () => {
	const f = findingsFixture();
	const d = f.collect(4);
	const findings = checkWorkspace(
		f.workspace,
		f.tree,
		f.config,
		f.env.now,
		f.env.home,
		f.env,
	);
	const human = renderStart(d, findings);
	const json = startJson(d, findings);
	expect(json.findings.length).toBeGreaterThan(1);
	expect(json.words.findings).toBeGreaterThan(1);
	for (const [key, heading, next] of [
		["due", "Due", "CURRENT.md"],
		["current", "CURRENT.md", "Pending"],
		["pending", "Pending", "Journal"],
		["journal", "Journal", "MEMORY.md"],
		["memoryIndex", "MEMORY.md", "docs/INDEX.md"],
		["docsIndex", "docs/INDEX.md", "Check"],
		["findings", "Check", "Next"],
	] as const) {
		const body =
			human
				.split(`## ${heading}`)[1]
				?.split("\n")
				.slice(1)
				.join("\n")
				.split(`\n\n## ${next}`)[0] ?? "";
		expect(json.words[key]).toBe(words(body));
	}
	expect(json.words.start).toBe(
		json.words.due +
			json.words.current +
			json.words.pending +
			json.words.journal +
			json.words.memoryIndex +
			json.words.docsIndex,
	);
});

test("configuration supplies budget and explicit budget overrides it", () => {
	const f = fixture();
	f.config.start.journalWords = 4;
	expect(f.collect().journal.entries).toHaveLength(1);
	expect(f.collect(12).journal.entries).toHaveLength(3);
	expect(f.collect(12).journal.cut).toBeUndefined();
});
test("single oversized entry has no cut and binary override is recorded", () => {
	const f = fixture({
		"journal.md": "## 2026-10-05\n- oversized newest entry\n",
	});
	f.env.execPath = "/test/shepherd";
	const d = f.collect(1);
	expect(d.journal.entries).toHaveLength(1);
	expect(d.journal.cut).toBeUndefined();
	expect(d.binary).toBe("/test/shepherd");
	expect(renderStart(d, [])).toContain("binary: /test/shepherd");
});
test("invalid checkpoint is printed and falls back", () => {
	const f = fixture({ "checkpoint.json": "{" });
	const d = f.collect();
	expect(d.journal.mode).toBe("fallback");
	expect(renderStart(d, [])).toContain("invalid checkpoint:");
});
test("nonempty pending remains visible without a registered template", () => {
	const f = fixture({ "pending.md": "# Pending\nWarning: never hide this" });
	expect(f.collect().pending).toBe("# Pending\nWarning: never hide this");
});

test("cut range includes the last cut entry's two continuation lines", () => {
	const d = fixture({
		"journal.md":
			"## 2026-10-05\n- 09:00 aaa\n- 10:00 bbb long\n  first continuation\n\tsecond continuation\n- 11:00 ccc\n",
	}).collect(3);
	expect(d.journal.entries.map((entry) => entry.line)).toEqual([6]);
	expect(d.journal.cut).toEqual({
		entries: 2,
		words: 11,
		from: "journal.md:2",
		to: "journal.md:5",
	});
	expect(d.journal.text).toContain("journal.md lines 2 to 5:");
	expect(startJson(d, []).journal.cut?.to).toBe("journal.md:5");
});
test("cut continuation range stops at blank lines and fenced blocks", () => {
	for (const stop of ["\n  unrelated", "  ```\n  fenced\n  ```"]) {
		const d = fixture({
			"journal.md": `## 2026-10-05\n- cut entry\n  continuation\n${stop}\n- newest\n`,
		}).collect(2);
		expect(d.journal.cut?.to).toBe("journal.md:3");
	}
});
test("no unreviewed entries prints none before orphan warnings", () => {
	const d = fixture({ "journal.md": "- orphan warning\n" }).collect(0);
	expect(d.journal.text).toStartWith("none\nentries without a heading");
	expect(d.journal.text).toContain(
		`${d.journal.uncertified} uncertified entries before the reviewed range`,
	);
});

test("registered pending template distinguishes identical, empty and whitespace in isolation", () => {
	const f = fixture();
	const script = `
		import { mock } from "bun:test";
		import { writeFileSync } from "node:fs";
		import { join } from "node:path";
		const template = ${JSON.stringify(pendingTemplate)};
		mock.module(${JSON.stringify(join(import.meta.dir, "guides.ts"))}, () => ({
			TEMPLATES: [{ path: "pending.md", master: false, text: template }],
		}));
		const { collectStart } = await import(${JSON.stringify(join(import.meta.dir, "start-collect.ts"))});
		const { fakeToolEnv } = await import(${JSON.stringify(join(import.meta.dir, "test-support.ts"))});
		const workspace = ${JSON.stringify(f.workspace)};
		const config = ${JSON.stringify(f.config)};
		const env = fakeToolEnv({ home: workspace.dir });
		const result = [];
		for (const text of [template, "", " \\t\\n"]) {
			writeFileSync(join(workspace.state, "pending.md"), text);
			result.push(collectStart(workspace, env, config).pending);
		}
		console.log(JSON.stringify(result));
	`;
	const child = Bun.spawnSync([process.execPath, "-e", script]);
	expect(child.exitCode).toBe(0);
	expect(JSON.parse(child.stdout.toString())).toEqual([
		"none",
		"(empty file)",
		"(empty file)",
	]);
});

const QUESTION =
	"which mail provider sends the receipts: Alder, the one in use, dearer; or Birch, cheaper, with a two day migration that touches every template and the sending domain's records, so the work waits on it";
const DUE_CURRENT = [
	"# Current",
	"Updated: 2026-10-05",
	"",
	"## Promises",
	"- 2026-10-01 to the user: say when the import finishes",
	"- 2026-10-01 to the bookkeeper: send the corrected totals; due: 2026-10-05",
	"- 2026-10-01 to the user: the summary; due: 2026-02-30",
	"## Items",
	"- **SCHEDULED** renew the sample domain; due: 2026-10-03",
	"- **ASK** which mail provider sends the receipts: Alder, the one in use, dearer; or Birch, cheaper, with a two day migration that touches every template and",
	"  the sending domain's records, so the work waits on it",
	"  since: 2026-10-01; asked: 2026-10-01",
	"  stops: the receipts item",
	"  default: 2026-10-04 stay on Alder (one settings line)",
	"- **ASK** which invoice layout: compact or itemised",
	"  since: 2026-09-20; asked: 2026-09-20, 2026-09-25",
	"  stops: the first invoice run",
	"  default: none: the client sees it",
	"  parked: 2026-09-25",
	"- **SCHEDULED** file the return; due: 2026-10-09",
	"- **SCHEDULED** call the registrar",
	"- **ASK** which font: serif or sans",
	"  since: 2026-09-20; asked: 2026-09-20",
	"  default: none: the user chooses",
	"  parked: 2026-09-25",
	"- **WAITING** on the printer; due: 2026-10-01",
	"- **SCHEDULED** send the reminder; due: 2026-10-04; default: 2026-10-02 send it anyway",
	"  asked: 2026-09-20, 2026-09-25; parked: 2026-09-25",
	"- **ASK** which colour: blue or green",
	"  default: 2026-10-04 keep blue",
	"- **SCHEDULED** pay the invoice; due: 2026-10-06",
	"",
].join("\n");
const DUE_BODY = [
	"Listed, not authorized: core, Work tracking, and shepherd tool guide decisions say what each needs.",
	"SCHEDULED entries due:",
	"  CURRENT.md:9  due 2026-10-03 (2 days ago)  renew the sample domain",
	"  CURRENT.md:27  due 2026-10-04 (1 day ago)  send the reminder",
	"Defaults due:",
	`  CURRENT.md:10  default 2026-10-04 (1 day ago)  ${QUESTION} -> stay on Alder (one settings line)`,
	"Promises due:",
	"  CURRENT.md:6  due 2026-10-05 (today)  2026-10-01 to the bookkeeper: send the corrected totals",
	"Promises open, not due: 2 (CURRENT.md lines 5, 7)",
	"Parked decisions: 1 (CURRENT.md line 15); for you, not for a message",
].join("\n");
const DUE_CODES = ["scheduled-due", "ask-default-due", "promise-due"];
function started(f: ReturnType<typeof fixture>) {
	const options = { today: f.env.now };
	return {
		human: runStart(f.workspace, f.tree, f.env, f.config, {
			...options,
			json: false,
		}).text,
		json: JSON.parse(
			runStart(f.workspace, f.tree, f.env, f.config, { ...options, json: true })
				.text,
		),
	};
}
const sectionBody = (human: string, heading: string) =>
	human.split(`\n## ${heading}\n`)[1]?.split("\n\n## ")[0];

// `## Due` follows the verdict and precedes CURRENT, and reads `none` when nothing is due, open or parked.
test("Due sits between the verdict and CURRENT and reads none when nothing is listed", () => {
	const f = fixture({
		"CURRENT.md":
			"# Current\nUpdated: 2026-10-05\n\n## Items\n- **NEXT** work\n- **SCHEDULED** file the return; due: 2026-10-09\n",
	});
	const { human, json } = started(f);
	const headings = human
		.split("\n")
		.filter((line) => line.startsWith("## "))
		.slice(0, 3);
	expect(headings).toEqual(["## Verdict", "## Due", "## CURRENT.md"]);
	expect(sectionBody(human, "Due")).toBe("none");
	expect(json.due).toEqual({
		status: "ok",
		scheduled: [],
		defaults: [],
		promises: [],
		promisesOpen: null,
		parked: null,
	});
});

// Each due entry appears once, under Due and not under Check; its question is whole; open promises and parks are counted.
test("Due lists each due entry whole, counts open promises and parks, and Check leaves them out", () => {
	const f = fixture({ "CURRENT.md": DUE_CURRENT });
	const findings = checkWorkspace(
		f.workspace,
		f.tree,
		f.config,
		f.env.now,
		f.env.home,
		f.env,
	);
	const due = findings.filter(({ code }) => DUE_CODES.includes(code));
	expect(due.map(({ code, line }) => [code, line])).toEqual([
		["promise-due", 6],
		["scheduled-due", 9],
		["ask-default-due", 10],
		["scheduled-due", 27],
	]);
	const { human, json } = started(f);
	expect(sectionBody(human, "Due")).toBe(DUE_BODY);
	const check = sectionBody(human, "Check") ?? "";
	for (const finding of due) expect(check).not.toContain(finding.message);
	// Every other new warning appears under Check as usual.
	expect(check).toContain(
		"CURRENT.md:21  SCHEDULED entry has no `due: YYYY-MM-DD`",
	);
	// A promise with an invalid due is counted open and reported; a park with one ask is no park;
	// a due default without `since:` is not under Due and its entry warns under Check (choice 4).
	expect(check).toContain("CURRENT.md:7  `due: 2026-02-30` is not a date");
	expect(check).toContain(
		"CURRENT.md:22  open since 2026-09-20, 15 days ago, past the 3-day window, parked 2026-09-25 with fewer than two asks recorded",
	);
	expect(check).toContain(
		"CURRENT.md:29  ASK entry has no `since: YYYY-MM-DD`",
	);
	expect(json.words.findings).toBe(words(check));
	const shown = findings.filter(
		({ level, code }) => level !== "info" && !DUE_CODES.includes(code),
	);
	expect(check.split("\n")[0]).toBe(
		`${shown.filter(({ level }) => level === "error").length} errors, ${shown.filter(({ level }) => level === "warn").length} warnings`,
	);
	expect(check.split("\n")).toHaveLength(shown.length + 1);
	expect(human.split(QUESTION)).toHaveLength(2);
	// The JSON's `due` object matches the printed section, and `findings` keeps every shown finding.
	expect(json.due).toEqual({
		status: "ok",
		scheduled: [
			{ line: 9, date: "2026-10-03", age: 2, text: "renew the sample domain" },
			{ line: 27, date: "2026-10-04", age: 1, text: "send the reminder" },
		],
		defaults: [
			{
				line: 10,
				date: "2026-10-04",
				age: 1,
				text: `${QUESTION} -> stay on Alder (one settings line)`,
			},
		],
		promises: [
			{
				line: 6,
				date: "2026-10-05",
				age: 0,
				text: "2026-10-01 to the bookkeeper: send the corrected totals",
			},
		],
		promisesOpen: { count: 2, lines: [5, 7] },
		parked: { count: 1, lines: [15] },
	});
	expect(
		json.findings.filter(({ code }: { code: string }) =>
			DUE_CODES.includes(code),
		),
	).toEqual(due);
	expect(json.words.due).toBe(words(DUE_BODY));
});

// Due and the findings it takes out of Check use the date runStart is given.
test("Due's ages and the findings left out of Check move with the date", () => {
	const f = fixture({ "CURRENT.md": DUE_CURRENT });
	const tomorrow = new Date(f.env.now.getTime() + 86_400_000);
	const run = (json: boolean) =>
		runStart(f.workspace, f.tree, f.env, f.config, { json, today: tomorrow })
			.text;
	const human = run(false);
	const due = sectionBody(human, "Due") ?? "";
	expect(due).toContain(
		"  CURRENT.md:9  due 2026-10-03 (3 days ago)  renew the sample domain",
	);
	expect(due).toContain(
		"  CURRENT.md:31  due 2026-10-06 (today)  pay the invoice",
	);
	expect(due).toContain(
		"  CURRENT.md:6  due 2026-10-05 (1 day ago)  2026-10-01 to the bookkeeper",
	);
	const check = sectionBody(human, "Check") ?? "";
	expect(check).not.toContain("due 2026-10-06 (today)");
	expect(
		JSON.parse(run(true))
			.findings.filter(({ code }: { code: string }) => code === "scheduled-due")
			.map(({ line, message }: { line: number; message: string }) => [
				line,
				message.split(";")[0],
			]),
	).toEqual([
		[9, "due 2026-10-03 (3 days ago)"],
		[27, "due 2026-10-04 (2 days ago)"],
		[31, "due 2026-10-06 (today)"],
	]);
});

// A default's text runs on through its continuation lines, up to the next field line.
test("a wrapped default is listed whole", () => {
	const f = fixture({
		"CURRENT.md": [
			"## Items",
			"- **ASK** which mail provider: Alder or Birch",
			"  since: 2026-10-01; asked: 2026-10-01",
			"  default: 2026-10-04 stay on Alder (one settings line,",
			"    nothing sent yet)",
			"  stops: the receipts",
			"- **ASK** which layout: compact or wide",
			"  since: 2026-10-01; asked: 2026-10-01",
			"  default: 2026-10-04 keep compact; stops: the report",
			"    the wide one waits",
			"",
		].join("\n"),
	});
	expect(sectionBody(started(f).human, "Due")?.split("\n").slice(1)).toEqual([
		"Defaults due:",
		"  CURRENT.md:2  default 2026-10-04 (1 day ago)  which mail provider: Alder or Birch -> stay on Alder (one settings line, nothing sent yet)",
		"  CURRENT.md:7  default 2026-10-04 (1 day ago)  which layout: compact or wide -> keep compact",
	]);
});

// Open promises and parked decisions use `line N` for one and `lines N, M` for more; only counts print without the fixed line.
test("Due prints counts alone, with their lines, when nothing is due", () => {
	const f = fixture({
		"CURRENT.md":
			"## Promises\n- 2026-10-01 to the user: a\n- 2026-10-01 to the user: b; due: 2026-10-06\n\n## Items\n- **ASK** q\n  since: 2026-10-01; asked: 2026-10-01, 2026-10-02\n  default: none: x\n  parked: 2026-10-02\n- **ASK** r\n  since: 2026-10-01; asked: 2026-10-01, 2026-10-02\n  default: none: x\n  parked: 2026-10-03\n",
	});
	expect(sectionBody(started(f).human, "Due")).toBe(
		"Promises open, not due: 2 (CURRENT.md lines 2, 3)\nParked decisions: 2 (CURRENT.md lines 6, 10); for you, not for a message",
	);
});

// When CURRENT's entries cannot be read, Due says so and never says `none`.
test("Due says why it cannot read CURRENT, and that CURRENT is missing", () => {
	const fenced = fixture({
		"CURRENT.md":
			"## Promises\n- 2026-10-01 to the user: x; due: 2026-10-01\n\n## Items\n```\n- **SCHEDULED** renew; due: 2026-10-01\n",
	});
	const fence = started(fenced);
	expect(sectionBody(fence.human, "Due")).toBe(
		"unreadable: fence opened at line 5 is never closed; close or remove it",
	);
	expect(fence.json.due).toEqual({
		status: "unreadable",
		reason: "fence opened at line 5 is never closed; close or remove it",
		scheduled: [],
		defaults: [],
		promises: [],
		promisesOpen: null,
		parked: null,
	});
	const noItems = fixture({
		"CURRENT.md":
			"# Current\nUpdated: 2026-10-05\n\n## Promises\n- 2026-10-01 to the user: x; due: 2026-10-05\n",
	});
	const bare = started(noItems);
	expect(sectionBody(bare.human, "Due")).toBe(
		"unreadable: CURRENT.md has no `## Items` section",
	);
	// A promise Due could not show stays under Check.
	expect(sectionBody(bare.human, "Check")).toContain(
		"promise due 2026-10-05 (today)",
	);
	const missing = fixture();
	rmSync(join(missing.workspace.state, "CURRENT.md"));
	const gone = started(missing);
	expect(sectionBody(gone.human, "Due")).toBe("none (CURRENT.md is missing)");
	expect(gone.json.due.status).toBe("missing");
	expect(gone.json.words.due).toBe(4);
});

// The verdict is untouched by due work: a certified workspace with due entries stays CLEAN.
test("due work leaves a certified verdict CLEAN", () => {
	const f = fixture({ "CURRENT.md": DUE_CURRENT });
	f.certify();
	expect(started(f).json.verdict).toBe("CLEAN");
});

/**
 * `tool start` counts the prompt of the caller's verified host: on the TUI the
 * header's `- Terminal host:` line (seven words with a pane id) is counted, so
 * an opening fewer than seven words under its mark without that line is over.
 */
test("tool start on the TUI counts the Terminal host line toward the opening mark", () => {
	const { tree, workspace, env, config } = fixture();
	const tui: Host = { kind: "tui", pane: "w3:p12", mismatch: false };
	const today = new Date(2026, 9, 5);
	// Without its seven word host line this TUI opening is 5013, under the mark.
	const opens = 5020;
	const marked = { ...config, marks: { ...config.marks, opening: opens - 3 } };
	const findings = (host?: Host) =>
		(
			JSON.parse(
				runStart(workspace, tree, env, marked, { json: true, today, host })
					.text,
			).findings as { code: string; message: string }[]
		).filter(({ code }) => code === "opening-over-mark");
	expect(findings(tui).map(({ message }) => message)).toEqual([
		expect.stringContaining(
			`a session opens with ${opens} words (prompt 4980, session-start files 40)`,
		),
	]);
	// Without a host the launcher would compose no Herdr module: far under.
	expect(findings()).toEqual([]);
});
