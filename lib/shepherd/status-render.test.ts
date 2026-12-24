import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { Host } from "./host";
import type {
	AdapterResult,
	CoreResult,
	CoreTerminal,
	Running,
	RunningSessionsResult,
} from "./sessions";
import { renderStatus, statusJson, statusReport } from "./status-render";
import { makeTree } from "./test-support";
import { discoverTree } from "./tree";

const cleanups: Array<() => void> = [];

afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

function available(sessions: Running[] = []): AdapterResult {
	return { available: true, sessions };
}

test("renders complete workspace blocks and the footer", () => {
	const fixture = makeTree({
		"home/root/.shepherd/charter.md": "Owns ~/projects/app",
		"home/root/.shepherd/CURRENT.md": `Updated: 2026-10-05, 09:00
## Items
- **ASK**: choose an approach
- **CHECK**: verify the result
No NEXT is set
## Live sessions
- delegate-one
- gone-one: Claude Code`,
	});
	cleanups.push(fixture.cleanup);
	const home = join(fixture.root, "home");
	const tree = discoverTree(join(home, "root"));
	const delegate: Running = {
		name: "delegate-one",
		cwd: join(home, "elsewhere"),
		status: "working",
		harness: "claude",
	};
	const loose: Running = {
		name: "loose-one",
		cwd: join(home, "projects/app/repo"),
		status: "idle",
		harness: "claude",
	};
	const running: RunningSessionsResult = {
		sessions: [delegate, loose],
		claude: available([delegate, loose]),
		herdr: { available: false, reason: "not inside Herdr" },
		codex: { available: false, reason: "not inside Herdr" },
		core: { available: false, reason: "not inside herdr-core", terminals: [] },
		host: { kind: "none", reason: null, mismatch: false },
	};

	const text = renderStatus(
		statusReport(tree.workspaces, tree, running, home, new Map()),
		home,
	);

	expect(text).toBe(`
root  (updated 2026-10-05)
  ASK       choose an approach
  CHECK?    verify the result
  (no NEXT is set)
  live      delegate-one
  ORPHANED  delegate-one running, but no Shepherd session runs in this workspace
  GONE      gone-one is listed (CURRENT.md:8) but not running
  UNLISTED  loose-one is running (idle, ~/projects/app/repo) but no CURRENT lists it

1 item(s) waiting on the user's decision (ASK).
1 item(s) use an unknown status word.
Live sessions: 1 workspace(s) with delegates but no Shepherd, 1 listed but not running, 1 running but unlisted.
source: Claude registry; Codex through Herdr: unchecked (not inside Herdr); subagents unchecked.`);
});

test("returns the status JSON shape", () => {
	const fixture = makeTree({
		"home/root/.shepherd/CURRENT.md":
			"Updated: today\n## Items\n- **NEXT**: ship it\n## Live sessions\n- missing-one: Claude Code",
	});
	cleanups.push(fixture.cleanup);
	const home = join(fixture.root, "home");
	const tree = discoverTree(join(home, "root"));
	const unavailable: AdapterResult = {
		available: false,
		reason: "not available",
	};
	const running: RunningSessionsResult = {
		sessions: [],
		claude: unavailable,
		herdr: unavailable,
		codex: unavailable,
		core: { available: false, reason: "not inside herdr-core", terminals: [] },
		host: { kind: "none", reason: null, mismatch: false },
	};

	const json = statusJson(
		statusReport(tree.workspaces, tree, running, home, new Map()),
	);

	expect(json).toEqual({
		workspaces: [
			{
				name: "root",
				updated: "today",
				noNext: false,
				items: [
					{
						word: "NEXT",
						known: true,
						text: "ship it",
						line: 3,
					},
				],
				live: {
					shepherd: [],
					ok: [],
					gone: [],
					unchecked: [
						{
							name: "missing-one",
							line: 5,
							retired: false,
							subagent: false,
							codex: false,
							reason: "not available",
						},
					],
					retiredButRunning: [],
					unlisted: [],
					drift: [],
					record: null,
				},
			},
		],
		unattributed: [],
		host: "none",
		sources: {
			claude: unavailable,
			herdr: unavailable,
			codex: unavailable,
			core: {
				available: false,
				reason: "not inside herdr-core",
				terminals: [],
			},
		},
	});
});

test("aligns record freshness labels without changing the stored value", () => {
	const fixture = makeTree({
		"home/root/.shepherd/CURRENT.md": "Updated: today",
	});
	cleanups.push(fixture.cleanup);
	const home = join(fixture.root, "home");
	const tree = discoverTree(join(home, "root"));
	const unavailable: AdapterResult = {
		available: false,
		reason: "not available",
	};
	const base = statusReport(
		tree.workspaces,
		tree,
		{
			sessions: [],
			claude: unavailable,
			herdr: unavailable,
			codex: unavailable,
			core: {
				available: false,
				reason: "not inside herdr-core",
				terminals: [],
			},
			host: { kind: "none", reason: null, mismatch: false },
		},
		home,
		new Map(),
	);
	const live = base.workspaces[0]?.live;
	if (!live) throw new Error("workspace report missing");

	for (const [record, line] of [
		["record up to date (timestamps)", "  record    up to date (timestamps)"],
		["STALE? 45 min behind", "  STALE?    45 min behind"],
	] as const) {
		live.record = record;
		expect(renderStatus(base, home)).toContain(`\n${line}\n`);
		expect(live.record).toBe(record);
	}
});

const CORE: Host = {
	kind: "core",
	terminal: "t1k",
	socket: "/scratch/core/hc.sock",
	mismatch: false,
};

/** An inventory entry as coreInventory gives it, with made up values. */
function entry(
	address: string,
	holds: CoreTerminal["holds"],
	session: string | null,
	fields: Partial<CoreTerminal> = {},
): CoreTerminal {
	return {
		address,
		name: null,
		state: holds === "finished" ? "finished" : "live",
		agent: holds === "agent",
		holds,
		harness: holds === "agent" ? "codex" : null,
		session,
		item: null,
		workspace: null,
		registryName: null,
		parent: null,
		parentState: null,
		cwd: "/elsewhere",
		status: holds === "agent" ? "working" : null,
		kind: null,
		msg: null,
		turn: 0,
		keep: false,
		outlivesParent: false,
		...fields,
	};
}

/** The status text of one workspace whose CURRENT lists `listed`, read on `host`. */
function statusOn(
	host: Host,
	listed: string[],
	sources: { core: CoreResult; codex: AdapterResult; sessions?: Running[] },
) {
	const fixture = makeTree({
		"home/root/.shepherd/CURRENT.md": `Updated: today\n## Items\n- **NEXT**: ship it\n## Live sessions\n${listed.map((line) => `- ${line}`).join("\n")}`,
	});
	cleanups.push(fixture.cleanup);
	const home = join(fixture.root, "home");
	const tree = discoverTree(join(home, "root"));
	const sessions = sources.sessions ?? [];
	const report = statusReport(
		tree.workspaces,
		tree,
		{
			sessions,
			claude: available(sessions.filter(({ harness }) => harness === "claude")),
			herdr: { available: false, reason: "not inside Herdr" },
			codex: sources.codex,
			core: sources.core,
			host,
		},
		home,
		new Map(),
	);
	return { text: renderStatus(report, home), json: statusJson(report) };
}

function inventory(terminals: CoreTerminal[]): CoreResult {
	return { available: true, reason: null, terminals, others: 0 };
}

test("on core the footer names herdr-core and the JSON its host", () => {
	const core = inventory([entry("t9", "agent", "build-1")]);
	const build: Running = {
		name: "build-1",
		cwd: "/elsewhere",
		status: "working",
		harness: "codex",
	};
	const { text, json } = statusOn(CORE, ["build-1 codex"], {
		core,
		codex: available([build]),
		sessions: [build],
	});
	expect(text).toContain("  live      build-1\n");
	expect(text).toEndWith(
		"source: Claude registry; Codex through herdr-core; subagents unchecked.",
	);
	expect(json.host).toBe("core");
	expect(json.sources.core).toEqual(core);
});

test("a gone session's line names its terminal that has finished or holds a shell", () => {
	const core = inventory([
		entry("t9", "finished", "build-1"),
		entry("t1b", "shell", "build-2"),
		entry("t1c", "finished", "unlisted-1"),
	]);
	const { text } = statusOn(
		CORE,
		["build-1: Claude Code", "build-2: Claude Code"],
		{
			core,
			codex: available(),
		},
	);
	expect(text).toContain(
		[
			"  GONE      build-1 is listed (CURRENT.md:5) but not running; its terminal t9 has finished",
			"  GONE      build-2 is listed (CURRENT.md:6) but not running; its terminal t1b holds a shell",
			"",
		].join("\n"),
	);
	expect(text).not.toContain("unlisted-1");
});

test("a listed session whose terminal reports no status has an unchecked line of its own", () => {
	const core = inventory([
		entry("t9", "unknown", "starting-1"),
		entry("t1b", "unknown", "silent-1"),
		entry("t1c", "unknown", "unlisted-1"),
	]);
	const { text, json } = statusOn(
		CORE,
		["starting-1: Claude Code", "silent-1: Claude Code", "helper-1 subagent"],
		{ core, codex: available() },
	);
	expect(text).toContain(
		[
			"  unchecked starting-1 (its terminal t9 reports no status)",
			"  unchecked silent-1 (its terminal t1b reports no status)",
			"  unchecked helper-1 (subagent, or unavailable session adapter: can't be checked)",
			"",
		].join("\n"),
	);
	expect(text).not.toContain("GONE");
	expect(text).not.toContain("unlisted-1");
	expect(json.workspaces[0]?.live.gone).toEqual([]);
	const alone = statusOn(
		CORE,
		["starting-1: Claude Code", "silent-1: Claude Code"],
		{
			core,
			codex: available(),
		},
	).text;
	expect(alone).toContain(
		"  unchecked silent-1 (its terminal t1b reports no status)\n",
	);
	expect(alone).not.toContain("subagent, or unavailable session adapter");
});

test("core unavailable leaves listed Codex sessions unchecked and says why in the footer", () => {
	for (const [host, reason] of [
		[
			{
				kind: "none",
				reason: "the ancestor walk failed: operation not permitted",
				mismatch: false,
			},
			"the ancestor walk failed: operation not permitted",
		],
		[CORE, "terminal.list failed: scratch: no reply in time"],
	] as const) {
		const { text, json } = statusOn(host, ["build-1 codex"], {
			core: { available: false, reason, terminals: [] },
			codex: { available: false, reason },
		});
		expect(
			json.workspaces[0]?.live.unchecked.map(({ name, reason }) => [
				name,
				reason,
			]),
		).toEqual([["build-1", reason]]);
		expect(text).not.toContain("GONE");
		expect(text).toEndWith(
			`source: Claude registry; Codex through herdr-core: unchecked (${reason}); subagents unchecked.`,
		);
	}
});

test("on the TUI the text keeps Herdr's footer and the JSON gains the host and an unavailable core", () => {
	const core: CoreResult = {
		available: false,
		reason: "not inside herdr-core",
		terminals: [],
	};
	const { text, json } = statusOn(
		{ kind: "tui", pane: "p_3", mismatch: false },
		["build-1 codex"],
		{ core, codex: available() },
	);
	expect(text).toContain(
		"  GONE      build-1 is listed (CURRENT.md:5) but not running\n",
	);
	expect(text).toEndWith(
		"source: Claude registry; Codex through Herdr; subagents unchecked.",
	);
	expect(json.host).toBe("tui");
	expect(json.sources.core).toEqual(core);
});

test("on the TUI a listed Claude name and a listed Codex name that are not running are GONE, not unchecked", () => {
	const { text, json } = statusOn(
		{ kind: "tui", pane: "p_3", mismatch: false },
		["root-build-1: Claude Code", "root-cdx-1 codex"],
		{
			core: {
				available: false,
				reason: "not inside herdr-core",
				terminals: [],
			},
			codex: available(),
		},
	);
	expect(text).toContain(
		[
			"  GONE      root-build-1 is listed (CURRENT.md:5) but not running",
			"  GONE      root-cdx-1 is listed (CURRENT.md:6) but not running",
			"  DRIFT     root-build-1 is listed live (CURRENT.md:5) but not running; running Shepherd: none",
			"  DRIFT     root-cdx-1 is listed live (CURRENT.md:6) but not running; running Shepherd: none",
			"",
		].join("\n"),
	);
	expect(text).not.toContain("  unchecked ");
	expect(json.workspaces[0]?.live.unchecked).toEqual([]);
});

// AG5: only herdr-core shows agy, so elsewhere its line says why it is
// unchecked; the footer names the sources of Claude and Codex.
test("off herdr-core a listed agy session is unchecked on a line of its own", () => {
	const core: CoreResult = {
		available: false,
		reason: "not inside herdr-core",
		terminals: [],
	};
	for (const host of [
		{ kind: "tui", pane: "p_3", mismatch: false },
		{ kind: "none", reason: null, mismatch: false },
	] as const) {
		const { text } = statusOn(host, ["root-agy-1: Antigravity"], {
			core,
			codex: available(),
		});
		expect(text).toContain("  unchecked root-agy-1 (not inside herdr-core)\n");
		expect(text).not.toContain("GONE");
		expect(text).not.toContain("DRIFT");
		expect(text).not.toContain("subagent, or unavailable session adapter");
	}
});

// AG20, AG22: a reason that speaks of one session prints on that session's own
// line, never in the shared one.
test("a name with no harness and an ended one beside an unnamed agy terminal have lines of their own", () => {
	const { text } = statusOn(
		CORE,
		["root-1: Opus", "root-agy-1: agy", "helper-1 subagent"],
		{
			core: inventory([
				entry("t9", "finished", "root-agy-1"),
				entry("t4", "agent", null, { harness: "antigravity" }),
			]),
			codex: available(),
		},
	);
	expect(text).toContain(
		[
			"  DRIFT     root-1 (CURRENT.md:5): its first field after the name does not read as one harness, so its end cannot be judged; write claude, codex or agy first, then a comma",
			"  unchecked root-1 (its line names no harness)",
			"  unchecked root-agy-1 (its terminal has ended, but unnamed agy terminal t4 may run it)",
			"  unchecked helper-1 (subagent, or unavailable session adapter: can't be checked)",
			"",
		].join("\n"),
	);
	expect(text).not.toContain("GONE");
});

test("on core a Codex name no terminal shows running has a line of its own, and with core unavailable a Claude name joins the shared line", () => {
	const none = "no terminal of this core shows it running";
	const read = statusOn(CORE, ["cdx-1 codex", "helper-1 subagent"], {
		core: inventory([]),
		codex: available(),
	});
	expect(read.text).toContain(
		[
			`  unchecked cdx-1 (${none})`,
			"  unchecked helper-1 (subagent, or unavailable session adapter: can't be checked)",
			"",
		].join("\n"),
	);
	expect(read.text).not.toContain("GONE");
	expect(
		read.json.workspaces[0]?.live.unchecked.map(({ name, reason }) => [
			name,
			reason,
		]),
	).toEqual([
		["cdx-1", none],
		["helper-1", "subagent"],
	]);

	const reason = "terminal.list failed: scratch: no reply in time";
	const unread = statusOn(CORE, ["build-1: Claude Code", "cdx-1 codex"], {
		core: { available: false, reason, terminals: [] },
		codex: { available: false, reason },
	});
	expect(unread.text).toContain(
		"  unchecked build-1, cdx-1 (subagent, or unavailable session adapter: can't be checked)\n",
	);
	expect(unread.text).not.toContain("GONE");
	expect(
		unread.json.workspaces[0]?.live.unchecked.map(({ name, reason }) => [
			name,
			reason,
		]),
	).toEqual([
		["build-1", reason],
		["cdx-1", reason],
	]);
});

test("a gone Codex name's line names its terminal that has finished or holds a shell", () => {
	const core = inventory([
		entry("t9", "finished", "cdx-1"),
		entry("t1b", "shell", "cdx-2"),
	]);
	const { text } = statusOn(CORE, ["cdx-1 codex", "cdx-2 codex"], {
		core,
		codex: available(),
	});
	expect(text).toContain(
		[
			"  GONE      cdx-1 is listed (CURRENT.md:5) but not running; its terminal t9 has finished",
			"  GONE      cdx-2 is listed (CURRENT.md:6) but not running; its terminal t1b holds a shell",
			"",
		].join("\n"),
	);
});
