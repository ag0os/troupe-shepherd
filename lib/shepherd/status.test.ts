import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_HANDOFF_CEILINGS, DEFAULT_START } from "./config";
import { recordFreshness } from "./freshness";
import {
	type AdapterResult,
	type Running,
	type RunningSessionsResult,
	runningSessions,
} from "./sessions";
import { liveReports } from "./status";
import { agyTerminal, fakeToolEnv, makeTree } from "./test-support";
import { discoverTree } from "./tree";

const cleanups: Array<() => void> = [];

afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

function available(sessions: Running[] = []): AdapterResult {
	return { available: true, sessions };
}

function running(
	sessions: Running[],
	claude: AdapterResult = available(),
	codex: AdapterResult = available(),
): RunningSessionsResult {
	return {
		sessions,
		claude,
		codex,
		herdr: available(),
		core: { available: false, reason: "not inside herdr-core", terminals: [] },
		host: { kind: "none", reason: null, mismatch: false },
	};
}

function session(
	name: string,
	cwd: string,
	harness: Running["harness"] = "claude",
): Running {
	return { name, cwd, harness, status: "working" };
}

function fixture(files: Record<string, string>) {
	const result = makeTree(files);
	cleanups.push(result.cleanup);
	const tree = discoverTree(join(result.root, "root"));
	return { result, tree };
}

describe("liveReports", () => {
	test("classifies every listed and running state", () => {
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md": `## Live sessions
- ok-one
- gone-one: Claude Code
- retired-one retired
- duplicate-one; duplicate-one retired
- helper-one subagent
- codex-one codex`,
		});
		const report = liveReports(
			tree.workspaces,
			tree,
			running([
				session("ok-one", tree.root.dir),
				session("retired-one", tree.root.dir),
				session("duplicate-one", tree.root.dir),
				session("loose-one", join(tree.root.dir, "repo")),
				session("codex-one", tree.root.dir, "codex"),
			]),
			result.root,
			new Map(),
		).byWorkspace.get(tree.root.name);

		expect(report?.ok).toEqual(["ok-one", "duplicate-one", "codex-one"]);
		expect(report?.gone.map(({ name }) => name)).toEqual(["gone-one"]);
		expect(
			report?.unchecked.map(({ name, reason }) => ({ name, reason })),
		).toEqual([{ name: "helper-one", reason: "subagent" }]);
		expect(report?.retiredButRunning.map(({ name }) => name)).toEqual([
			"retired-one",
		]);
		expect(report?.unlisted.map(({ name }) => name)).toEqual(["loose-one"]);
		expect(report?.shepherd).toHaveLength(5);
	});

	test("uses exact ownership for parents and containment for leaves", () => {
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md": "",
			"root/a/.shepherd/CURRENT.md": "",
		});
		const child = tree.workspaces[1];
		if (!child) throw new Error("child workspace missing");
		const reports = liveReports(
			tree.workspaces,
			tree,
			running([
				session("root-one", tree.root.dir),
				session("child-one", join(child.dir, "repo")),
				session("between-one", join(tree.root.dir, "other")),
			]),
			result.root,
			new Map(),
		);

		expect(
			reports.byWorkspace.get(tree.root.name)?.shepherd.map(({ name }) => name),
		).toEqual(["root-one"]);
		expect(
			reports.byWorkspace.get(child.name)?.shepherd.map(({ name }) => name),
		).toEqual(["child-one"]);
		expect(reports.unattributed.map(({ name }) => name)).toEqual([
			"between-one",
		]);
	});

	test("attributes only complete mentioned paths under the injected home", () => {
		const result = makeTree({
			"root/.shepherd/CURRENT.md":
				"Owns ~/Projects/app and ~/Projects/root-only.",
			"root/a/.shepherd/CURRENT.md": "",
		});
		cleanups.push(result.cleanup);
		const tree = discoverTree(join(result.root, "root"));
		const child = tree.workspaces[1];
		if (!child) throw new Error("child workspace missing");
		const home = join(result.root, "home");
		const projects = join(home, "Projects");
		const app = join(projects, "app");
		const rootOnly = join(projects, "root-only");
		const arbitrary = join(result.root, "outside-home");
		const insideRoot = join(tree.root.dir, "other");
		writeFileSync(
			join(tree.root.state, "charter.md"),
			`Also ${arbitrary} and ${insideRoot}.`,
		);
		writeFileSync(join(child.state, "charter.md"), `Owns ${app}.`);

		const reports = liveReports(
			tree.workspaces,
			tree,
			running([
				session("tilde-one", join(app, "src")),
				session("root-only-reference", join(rootOnly, "src")),
				session("absolute-outside-home", join(arbitrary, "repo")),
				session("inside-root-reference", join(insideRoot, "repo")),
			]),
			home,
			new Map(),
		);

		expect(
			reports.byWorkspace.get(child.name)?.unlisted.map(({ name }) => name),
		).toEqual(["tilde-one"]);
		expect(reports.unattributed.map(({ name }) => name)).toEqual([
			"root-only-reference",
			"absolute-outside-home",
			"inside-root-reference",
		]);
	});

	test("matches a running session by name regardless of its harness", () => {
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md":
				"## Live sessions\n- delegate-one codex, coordinated elsewhere",
		});
		const report = liveReports(
			tree.workspaces,
			tree,
			running([session("delegate-one", tree.root.dir, "claude")]),
			result.root,
			new Map(),
		).byWorkspace.get(tree.root.name);

		expect(report?.ok).toEqual(["delegate-one"]);
		expect(report?.gone).toEqual([]);
	});

	test("marks sessions unchecked when their adapter is unavailable", () => {
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md":
				"## Live sessions\n- claude-one: Claude Code\n- codex-one codex",
		});
		const report = liveReports(
			tree.workspaces,
			tree,
			running(
				[],
				{ available: false, reason: "Claude session registry not found" },
				{ available: false, reason: "not inside Herdr" },
			),
			result.root,
			new Map(),
		).byWorkspace.get(tree.root.name);

		expect(report?.gone).toEqual([]);
		expect(
			report?.unchecked.map(({ name, reason }) => ({ name, reason })),
		).toEqual([
			{ name: "claude-one", reason: "Claude session registry not found" },
			{ name: "codex-one", reason: "not inside Herdr" },
		]);
	});

	test("exposes the empty Shepherd state used to report an orphan", () => {
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md": "## Live sessions\n- delegate-one",
		});
		const report = liveReports(
			tree.workspaces,
			tree,
			running([session("delegate-one", join(result.root, "external", "repo"))]),
			result.root,
			new Map(),
		).byWorkspace.get(tree.root.name);

		expect(report?.ok).toEqual(["delegate-one"]);
		expect(report?.shepherd).toEqual([]);
	});
});

const SELF_SHELL = 70001;

/** A live terminal record as core lists it, with made up values. */
function terminal(address: string, fields: Record<string, unknown> = {}) {
	return {
		address,
		name: null,
		state: "live",
		pid: 71000,
		parent: null,
		cwd: "/work/w",
		labels: {},
		die_with_parent: false,
		status: null,
		foreground: { argv: ["/bin/zsh", "-l"], name: "zsh", pid: 71000 },
		...fields,
	};
}

/** Running sessions read in a core terminal whose `terminal.list` gives `terminals`. */
async function onCore(
	home: string,
	terminals: unknown[],
	alive: number[] = [],
) {
	return runningSessions(
		fakeToolEnv({
			home,
			alivePids: alive,
			env: {
				TERM_PROGRAM: "ghostty",
				HC_TERMINAL_ID: "t1k",
				HC_TERMINAL_SOCKET: join(home, "scratch-core", "hc.sock"),
			},
			runCommand: async ({ argv }) => {
				throw new Error(`no command runs in a core case: ${argv.join(" ")}`);
			},
			coreRequest: async (_socket, method) => {
				if (method === "terminal.get")
					return {
						jsonrpc: "2.0",
						id: 1,
						result: terminal("t1k", { pid: SELF_SHELL }),
					};
				if (method === "terminal.list")
					return { jsonrpc: "2.0", id: 1, result: { terminals } };
				throw new Error(`unexpected core method ${method}`);
			},
			parentPid: async (pid) => {
				if (pid === process.pid) return SELF_SHELL;
				throw new Error(`no parent known for ${pid}`);
			},
		}),
		{
			marks: { opening: 1, charter: 1, current: 1, shared: 1 },
			windows: { doneDays: 1, currentStaleDays: 1, pendingDays: 14 },
			start: { ...DEFAULT_START },
			handoffCeilings: { ...DEFAULT_HANDOFF_CEILINGS },
			codex: {},
			problems: [],
		},
	);
}

describe("liveReports on herdr-core", () => {
	test("a labelled Codex terminal on core is live and matches Live sessions", async () => {
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md": "## Live sessions\n- build-1 codex",
			"home/.claude/sessions/.keep": "",
		});
		const home = join(result.root, "home");
		const running = await onCore(home, [
			terminal("t9", {
				cwd: tree.root.dir,
				labels: { "shepherd.session": "build-1" },
				status: { app: "codex", state: "working" },
				foreground: { argv: ["codex"], name: "codex", pid: 71001 },
			}),
		]);
		const report = liveReports(
			tree.workspaces,
			tree,
			running,
			home,
			new Map(),
		).byWorkspace.get(tree.root.name);

		expect(report?.ok).toEqual(["build-1"]);
		expect(report?.gone).toEqual([]);
		expect(report?.unchecked).toEqual([]);
	});

	test("a terminal list with a malformed record leaves a listed Codex session unchecked, not gone", async () => {
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md": "## Live sessions\n- build-1 codex",
			"home/.claude/sessions/.keep": "",
		});
		const home = join(result.root, "home");
		const running = await onCore(home, [
			terminal("t9", {
				cwd: tree.root.dir,
				labels: { "shepherd.session": "build-1" },
				status: { app: "codex", state: "working" },
			}),
			{ ...terminal("t1b"), address: undefined },
		]);
		const report = liveReports(
			tree.workspaces,
			tree,
			running,
			home,
			new Map(),
		).byWorkspace.get(tree.root.name);

		expect(report?.gone).toEqual([]);
		expect(report?.unchecked.map(({ name, reason }) => [name, reason])).toEqual(
			[["build-1", "terminal.list failed: a record has no address"]],
		);
	});

	test("on core a listed Codex name that no terminal of this core carries is unchecked, not gone", async () => {
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md": "## Live sessions\n- root-cdx-1 codex",
			"home/.claude/sessions/.keep": "",
		});
		const home = join(result.root, "home");
		const running = await onCore(home, []);
		const report = liveReports(
			tree.workspaces,
			tree,
			running,
			home,
			new Map(),
		).byWorkspace.get(tree.root.name);

		expect(report?.gone).toEqual([]);
		expect(report?.unchecked.map(({ name, reason }) => [name, reason])).toEqual(
			[["root-cdx-1", "no terminal of this core shows it running"]],
		);
		expect(report?.drift).toEqual([]);
	});

	test("with core's list unread a listed Claude name that is not running is unchecked, not gone", async () => {
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md":
				"## Live sessions\n- root-build-1: Claude Code\n- root-cdx-1 codex",
			"home/.claude/sessions/.keep": "",
		});
		const home = join(result.root, "home");
		const failedList = await onCore(home, [
			{ ...terminal("t1b"), address: undefined },
		]);
		const proof = "the ancestor walk failed: operation not permitted";
		const failedProof: RunningSessionsResult = {
			sessions: [],
			claude: available(),
			herdr: { available: false, reason: "not inside Herdr" },
			codex: { available: false, reason: proof },
			core: { available: false, reason: proof, terminals: [] },
			host: { kind: "none", reason: proof, mismatch: false },
		};
		for (const [running, reason] of [
			[failedList, "terminal.list failed: a record has no address"],
			[failedProof, proof],
		] as const) {
			const report = liveReports(
				tree.workspaces,
				tree,
				running,
				home,
				new Map(),
			).byWorkspace.get(tree.root.name);

			expect(report?.gone).toEqual([]);
			expect(
				report?.unchecked.map(({ name, reason }) => [name, reason]),
			).toEqual([
				["root-build-1", reason],
				["root-cdx-1", reason],
			]);
			expect(report?.drift).toEqual([]);
		}
	});

	test("with core's list unread a live Claude name, a subagent and an unavailable registry keep their answers", async () => {
		const live = fixture({
			"root/.shepherd/CURRENT.md":
				"## Live sessions\n- root-build-1: Claude Code\n- root-helper-1 subagent",
			"home/.claude/sessions/4242.json": JSON.stringify({
				pid: 4242,
				name: "root-build-1",
				cwd: "/repos/tool",
				status: "busy",
			}),
		});
		const liveHome = join(live.result.root, "home");
		const unread = { ...terminal("t1b"), address: undefined };
		const report = liveReports(
			live.tree.workspaces,
			live.tree,
			await onCore(liveHome, [unread], [4242]),
			liveHome,
			new Map(),
		).byWorkspace.get(live.tree.root.name);
		expect(report?.ok).toEqual(["root-build-1"]);
		expect(report?.unchecked.map(({ name, reason }) => [name, reason])).toEqual(
			[["root-helper-1", "subagent"]],
		);

		const blind = fixture({
			"root/.shepherd/CURRENT.md":
				"## Live sessions\n- root-build-1: Claude Code",
		});
		const blindHome = join(blind.result.root, "home");
		const unregistered = liveReports(
			blind.tree.workspaces,
			blind.tree,
			await onCore(blindHome, [unread]),
			blindHome,
			new Map(),
		).byWorkspace.get(blind.tree.root.name);
		expect(
			unregistered?.unchecked.map(({ name, reason }) => [name, reason]),
		).toEqual([["root-build-1", "Claude session registry not found"]]);
	});

	test("on core with the list read a listed Claude name the registry does not show and no terminal carries is gone", async () => {
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md":
				"## Live sessions\n- root-build-1: Claude Code",
			"home/.claude/sessions/.keep": "",
		});
		const home = join(result.root, "home");
		const report = liveReports(
			tree.workspaces,
			tree,
			await onCore(home, []),
			home,
			new Map(),
		).byWorkspace.get(tree.root.name);

		expect(report?.gone.map(({ name }) => name)).toEqual(["root-build-1"]);
		expect(report?.unchecked).toEqual([]);
		expect(report?.drift.map(({ code, name }) => [code, name])).toEqual([
			["session-gone", "root-build-1"],
		]);
	});

	test("on core a listed Codex name is gone only when a terminal labelled with it has finished or holds a shell", async () => {
		const names = [
			"root-cdx-otherapp",
			"root-cdx-noapp",
			"root-cdx-finished",
			"root-cdx-shell",
			"root-cdx-quiet",
			"root-cdx-finished-other",
			"root-cdx-shell-noapp",
			"root-cdx-finished-quiet",
			"root-cdx-shell-quiet",
		];
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md": `## Live sessions\n${names.map((name) => `- ${name} codex`).join("\n")}`,
			"home/.claude/sessions/.keep": "",
		});
		const home = join(result.root, "home");
		const labelled = (
			address: string,
			name: string,
			fields: Record<string, unknown> = {},
		) =>
			terminal(address, {
				cwd: "/repos/tool",
				labels: { "shepherd.session": name },
				...fields,
			});
		const finished = { state: "finished", foreground: undefined };
		const quiet = {
			foreground: { argv: ["codex"], name: "codex", pid: 71000 },
		};
		const claudeApp = { status: { app: "claude-code", state: "working" } };
		const noApp = { status: { state: "working" } };
		const running = await onCore(home, [
			labelled("t2a", "root-cdx-otherapp", claudeApp),
			labelled("t2b", "root-cdx-noapp", noApp),
			labelled("t2c", "root-cdx-finished", finished),
			labelled("t2d", "root-cdx-shell"),
			labelled("t2e", "root-cdx-quiet", quiet),
			labelled("t2f", "root-cdx-finished-other", finished),
			labelled("t2g", "root-cdx-finished-other", claudeApp),
			labelled("t2h", "root-cdx-shell-noapp"),
			labelled("t2i", "root-cdx-shell-noapp", noApp),
			labelled("t2j", "root-cdx-finished-quiet", finished),
			labelled("t2k", "root-cdx-finished-quiet", quiet),
			labelled("t2l", "root-cdx-shell-quiet"),
			labelled("t2m", "root-cdx-shell-quiet", quiet),
		]);
		const report = liveReports(
			tree.workspaces,
			tree,
			running,
			home,
			new Map(),
		).byWorkspace.get(tree.root.name);

		const none = "no terminal of this core shows it running";
		expect(report?.gone.map(({ name }) => name)).toEqual([
			"root-cdx-finished",
			"root-cdx-shell",
		]);
		expect(report?.unchecked.map(({ name, reason }) => [name, reason])).toEqual(
			[
				["root-cdx-otherapp", none],
				["root-cdx-noapp", none],
				["root-cdx-quiet", "its terminal t2e reports no status"],
				["root-cdx-finished-other", none],
				["root-cdx-shell-noapp", none],
				["root-cdx-finished-quiet", "its terminal t2k reports no status"],
				["root-cdx-shell-quiet", "its terminal t2m reports no status"],
			],
		);
		expect(report?.drift.map(({ code, name }) => [code, name])).toEqual([
			["session-gone", "root-cdx-finished"],
			["session-gone", "root-cdx-shell"],
		]);
	});

	test("a listed Codex name is not running for an unlabelled Codex, which stays Running and unlisted", async () => {
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md": "## Live sessions\n- root-cdx-1 codex",
			"home/.claude/sessions/.keep": "",
		});
		const home = join(result.root, "home");
		const running = await onCore(home, [
			terminal("t2c", {
				cwd: "/repos/tool",
				status: { app: "codex", state: "working" },
				foreground: { argv: ["codex"], name: "codex", pid: 71000 },
			}),
		]);
		const reports = liveReports(
			tree.workspaces,
			tree,
			running,
			home,
			new Map(),
		);
		const report = reports.byWorkspace.get(tree.root.name);

		expect(running.sessions.map(({ name }) => name)).toEqual([
			"codex t2c (unnamed)",
		]);
		expect(reports.unattributed.map(({ name }) => name)).toEqual([
			"codex t2c (unnamed)",
		]);
		expect(report?.gone).toEqual([]);
		expect(report?.unchecked.map(({ name, reason }) => [name, reason])).toEqual(
			[["root-cdx-1", "no terminal of this core shows it running"]],
		);
		expect(report?.drift).toEqual([]);
	});

	test("a harness behind a wrapper shell is unchecked until its first status, never gone", async () => {
		const traces = [
			{
				listed: "root-build-1",
				app: "claude-code",
				argv: [
					"sh",
					"-c",
					'cd . ; claude --permission-mode auto "Say hi and stop."',
				],
			},
			{
				listed: "root-cdx-1 codex",
				app: "codex",
				argv: [
					"sh",
					"-c",
					"cd . ; CODEX_HOME='/scratch/codex-home' codex --no-daemon -s workspace-write -a never 'Say ready and stop.'",
				],
			},
		];
		for (const { listed, app, argv } of traces) {
			const { result, tree } = fixture({
				"root/.shepherd/CURRENT.md": `## Live sessions\n- ${listed}`,
				"home/.claude/sessions/.keep": "",
			});
			const home = join(result.root, "home");
			const name = listed.split(" ")[0] ?? "";
			const { foreground: _, ...started } = terminal("t9", {
				cwd: "/repos/tool",
				labels: { "shepherd.session": name },
				reported: false,
			});
			const wrapped = {
				...started,
				foreground: { name: "bash", pid: 71000, argv },
			};
			const reporting = {
				...wrapped,
				reported: true,
				status: { app, state: "working" },
			};
			for (const record of [started, wrapped]) {
				const running = await onCore(home, [record]);
				expect(running.core.terminals.map(({ holds }) => holds)).toEqual([
					"unknown",
				]);
				const report = liveReports(
					tree.workspaces,
					tree,
					running,
					home,
					new Map(),
				).byWorkspace.get(tree.root.name);
				expect(report?.gone).toEqual([]);
				expect(
					report?.unchecked.map(({ name, reason }) => [name, reason]),
				).toEqual([[name, "its terminal t9 reports no status"]]);
				expect(report?.drift).toEqual([]);
			}
			const running = await onCore(home, [reporting]);
			expect(running.core.terminals.map(({ holds }) => holds)).toEqual([
				"agent",
			]);
			if (app === "codex") {
				expect(running.sessions.map(({ name }) => name)).toEqual([name]);
			}
		}
	});

	/**
	 * The report of a root workspace that lists `listed`, over core's
	 * `terminals`, which may be given the workspace's directory.
	 */
	async function agyReport(
		listed: string[],
		terminals: unknown[] | ((dir: string) => unknown[]),
	) {
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md": `## Live sessions\n${listed.map((line) => `- ${line}`).join("\n")}`,
			"home/.claude/sessions/.keep": "",
		});
		const home = join(result.root, "home");
		const running = await onCore(
			home,
			Array.isArray(terminals) ? terminals : terminals(tree.root.dir),
		);
		const report = liveReports(
			tree.workspaces,
			tree,
			running,
			home,
			new Map(),
		).byWorkspace.get(tree.root.name);
		return {
			ok: report?.ok,
			gone: report?.gone.map(({ name }) => name),
			unchecked: report?.unchecked.map(({ name, reason }) => [name, reason]),
			unlisted: report?.unlisted.map(({ name }) => name),
			drift: report?.drift.map(({ code, name }) => [code, name]),
		};
	}
	const labelled = (session: string) => ({
		labels: { "shepherd.session": session },
	});
	const titled = (title: string) => ({
		status: { app: "antigravity", state: "idle", title },
	});

	// AG6: a listed name with a live agy terminal, by label or by title, is
	// live on an agy line and on one that names no harness.
	test("a listed name with a live agy terminal is live, also when its line names no harness", async () => {
		expect(
			await agyReport(
				[
					"root-agy-1: Antigravity, Gemini Hydrogen",
					"root-agy-2",
					"root-agy-3: agy",
					"root-agy-4: Gemini Hydrogen",
				],
				[
					agyTerminal("t9", labelled("root-agy-1")),
					agyTerminal("t1b", labelled("root-agy-2")),
					agyTerminal("t1c", titled("root-agy-3")),
					agyTerminal("t1d", titled("root-agy-4")),
				],
			),
		).toEqual({
			ok: ["root-agy-1", "root-agy-2", "root-agy-3", "root-agy-4"],
			gone: [],
			unchecked: [],
			unlisted: [],
			drift: [],
		});
	});

	// AG21: a title equal to a Claude, Codex or retired line's name, or to none,
	// names nothing: the terminal is unlisted by its address.
	test("an agy title that equals no agy line's name leaves its terminal unlisted by address", async () => {
		expect(
			await agyReport(
				[
					"root-build-1: Claude Code, Opus",
					"root-cdx-1: Codex",
					"root-agy-0 (agy) retired",
				],
				(cwd) =>
					["root-build-1", "root-cdx-1", "root-agy-0", "Follow-up"].map(
						(title, index) =>
							agyTerminal(`t${index}`, { ...titled(title), cwd }),
					),
			),
		).toEqual({
			ok: [],
			gone: ["root-build-1"],
			unchecked: [["root-cdx-1", "no terminal of this core shows it running"]],
			unlisted: [0, 1, 2, 3].map((n) => `antigravity t${n} (unnamed)`),
			drift: [["session-gone", "root-build-1"]],
		});
	});

	// AG21: a title matched by one workspace's agy line does not make another
	// workspace's Claude or retired line of the same name live.
	test("a title counts toward the workspace whose line is agy, not one whose line is Claude", async () => {
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md": "## Live sessions\n- fix-login: agy",
			"root/a/.shepherd/charter.md": "Charter",
			"root/a/.shepherd/CURRENT.md":
				"## Live sessions\n- fix-login: Claude Code, Opus",
			"root/b/.shepherd/charter.md": "Charter",
			"root/b/.shepherd/CURRENT.md": "## Live sessions\n- fix-login retired",
			"home/.claude/sessions/.keep": "",
		});
		const home = join(result.root, "home");
		const { byWorkspace } = liveReports(
			tree.workspaces,
			tree,
			await onCore(home, [agyTerminal("t9", titled("fix-login"))]),
			home,
			new Map(),
		);
		expect(
			tree.workspaces.map(({ name }) => {
				const report = byWorkspace.get(name);
				return [
					report?.ok,
					report?.gone.map((session) => session.name),
					report?.retiredButRunning.map((session) => session.name),
				];
			}),
		).toEqual([
			[["fix-login"], [], []],
			[[], ["fix-login"], []],
			[[], [], []],
		]);
	});

	// AG34: a terminal named by the title of one workspace's agy line carries
	// that name in the sessions of the workspace it runs in, where it is not
	// unlisted, and is not unattributed when it runs outside the tree.
	test("a terminal named by its title carries that name wherever it runs", async () => {
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md": "## Live sessions\n",
			"root/a/.shepherd/charter.md": "Charter",
			"root/a/.shepherd/CURRENT.md": "## Live sessions\n",
			"root/b/.shepherd/charter.md": "Charter",
			"root/b/.shepherd/CURRENT.md":
				"## Live sessions\n- b-agy-1: agy\n- b-agy-2: agy",
			"home/.claude/sessions/.keep": "",
		});
		const home = join(result.root, "home");
		const inside = join(result.root, "root", "a");
		const { byWorkspace, unattributed } = liveReports(
			tree.workspaces,
			tree,
			await onCore(home, [
				agyTerminal("t9", { ...titled("b-agy-1"), cwd: inside }),
				agyTerminal("t1b", { ...titled("b-agy-2"), cwd: "/elsewhere" }),
			]),
			home,
			new Map(),
		);
		const byDir = (dir: string) => {
			const workspace = tree.workspaces.find((entry) => entry.dir === dir);
			return byWorkspace.get(workspace?.name ?? "");
		};
		const a = byDir(inside);
		expect(a?.shepherd.map(({ name }) => name)).toEqual(["b-agy-1"]);
		expect(a?.unlisted).toEqual([]);
		expect(byDir(join(result.root, "root", "b"))?.ok).toEqual([
			"b-agy-1",
			"b-agy-2",
		]);
		expect(unattributed).toEqual([]);
	});

	// AG22: a session resumed by hand has a finished labelled terminal and a
	// live one with neither label nor its name for title.
	test("an ended agy terminal beside an unnamed live one leaves the name unchecked, naming that terminal", async () => {
		const ended = { state: "finished", status: null, foreground: undefined };
		const lines = [
			"root-agy-1: agy, Gemini",
			"root-2: Gemini",
			"root-cdx-1: Codex",
		];
		const finished = ["root-agy-1", "root-2", "root-cdx-1"].map((name, index) =>
			agyTerminal(`t${index}`, { ...labelled(name), ...ended }),
		);
		const doubt =
			"its terminal has ended, but unnamed agy terminal t9 may run it";
		expect(
			await agyReport(lines, [
				...finished,
				agyTerminal("t9", titled("Continue the slice")),
			]),
		).toMatchObject({
			gone: ["root-cdx-1"],
			unchecked: [
				["root-agy-1", doubt],
				["root-2", doubt],
			],
			drift: [
				["session-gone", "root-cdx-1"],
				["session-harness-missing", "root-2"],
			],
		});
		for (const named of [labelled("root-agy-9"), titled("root-agy-9")])
			expect(
				await agyReport(
					[...lines, "root-agy-9: agy"],
					[...finished, agyTerminal("t9", named)],
				),
			).toMatchObject({
				ok: ["root-agy-9"],
				gone: ["root-agy-1", "root-2", "root-cdx-1"],
				unchecked: [],
			});
	});

	// AG19: on core with the registry read, a line that names no harness is not
	// read as Claude: with nothing to show its end it is unchecked.
	test("on core a listed name with no harness and no terminal is unchecked, not gone", async () => {
		expect(await agyReport(["root-build-1", "root-2: Opus"], [])).toEqual({
			ok: [],
			gone: [],
			unchecked: [
				["root-build-1", "its line names no harness"],
				["root-2", "its line names no harness"],
			],
			unlisted: [],
			drift: [
				["session-harness-missing", "root-build-1"],
				["session-harness-missing", "root-2"],
			],
		});
	});

	// AG4: core has to show the end of an agy session before it is gone.
	test("on core a listed agy name is gone only when a terminal labelled with it has finished or holds a shell", async () => {
		const ended = { state: "finished", foreground: undefined };
		const quiet = { status: null };
		expect(
			await agyReport(
				[
					"root-agy-none: agy",
					"root-agy-quiet: agy",
					"root-agy-finished: agy",
					"root-agy-shell: agy",
					"root-agy-both: agy",
				],
				[
					agyTerminal("t2a", { ...labelled("root-agy-quiet"), ...quiet }),
					agyTerminal("t2b", { ...labelled("root-agy-finished"), ...ended }),
					terminal("t2c", labelled("root-agy-shell")),
					agyTerminal("t2d", { ...labelled("root-agy-both"), ...ended }),
					agyTerminal("t2e", { ...labelled("root-agy-both"), ...quiet }),
				],
			),
		).toEqual({
			ok: [],
			gone: ["root-agy-finished", "root-agy-shell"],
			unchecked: [
				["root-agy-none", "no terminal of this core shows it running"],
				["root-agy-quiet", "its terminal t2a reports no status"],
				["root-agy-both", "its terminal t2e reports no status"],
			],
			unlisted: [],
			drift: [
				["session-gone", "root-agy-finished"],
				["session-gone", "root-agy-shell"],
			],
		});
	});

	// AG5: core unread proves no end.
	test("with core's list unread a listed agy name is unchecked, not gone", async () => {
		const reason = "terminal.list failed: a record has no address";
		expect(
			await agyReport(
				["root-agy-1: agy"],
				[
					agyTerminal("t9", labelled("root-agy-1")),
					{ ...agyTerminal("t1b"), address: undefined },
				],
			),
		).toEqual({
			ok: [],
			gone: [],
			unchecked: [["root-agy-1", reason]],
			unlisted: [],
			drift: [],
		});
	});

	test("ORPHANED's blind spot: a delegate launched in the workspace folder counts as a Shepherd present", async () => {
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md": "## Live sessions\n- build-1 codex",
			"home/.claude/sessions/.keep": "",
		});
		const home = join(result.root, "home");
		const running = await onCore(home, [
			terminal("t9", {
				cwd: tree.root.dir,
				labels: { "shepherd.session": "build-1" },
				status: { app: "codex", state: "working" },
			}),
		]);
		const report = liveReports(
			tree.workspaces,
			tree,
			running,
			home,
			new Map(),
		).byWorkspace.get(tree.root.name);

		expect(report?.ok).toEqual(["build-1"]);
		expect(report?.shepherd.map(({ name }) => name)).toEqual(["build-1"]);
	});

	test("unlisted, labelled delegates in a foreign folder are still Running sessions no workspace lists or contains", async () => {
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md": "## Live sessions\n",
			"home/.claude/sessions/4242.json": JSON.stringify({
				pid: 4242,
				name: "claude-far",
				cwd: "/repos/tool",
				status: "busy",
			}),
		});
		const home = join(result.root, "home");
		const labels = (session: string) => ({
			"shepherd.session": session,
			"shepherd.workspace": tree.root.dir,
		});
		const running = await onCore(
			home,
			[
				terminal("t9", {
					cwd: "/repos/tool",
					labels: labels("cdx-far"),
					status: { app: "codex", state: "working" },
				}),
				terminal("t1b", {
					pid: 4242,
					cwd: "/repos/tool",
					labels: labels("claude-far"),
					status: { app: "claude-code", state: "working" },
				}),
			],
			[4242],
		);
		const reports = liveReports(
			tree.workspaces,
			tree,
			running,
			home,
			new Map(),
		);

		expect(reports.unattributed.map(({ name }) => name)).toEqual([
			"claude-far",
			"cdx-far",
		]);
		expect(reports.byWorkspace.get(tree.root.name)?.unlisted).toEqual([]);
	});
});

describe("recordFreshness", () => {
	test("reports current, stale minutes and stale hours", () => {
		const now = new Date("2026-10-05T12:00:00Z");
		for (const [minutes, expected] of [
			[10, "record up to date"],
			[45, "STALE? 45 min"],
			[150, "STALE? 3h"],
		] as const) {
			const fixture = makeTree(
				{
					"home/work/.shepherd/CURRENT.md": "current",
					"home/work/.shepherd/journal.md": "journal",
					"home/.claude/projects/-work/session.jsonl": "activity",
				},
				{
					mtimes: {
						"home/work/.shepherd/CURRENT.md": now,
						"home/work/.shepherd/journal.md": new Date(now.getTime() - 60_000),
						"home/.claude/projects/-work/session.jsonl": new Date(
							now.getTime() + minutes * 60_000,
						),
					},
				},
			);
			cleanups.push(fixture.cleanup);
			const home = join(fixture.root, "home");
			const workspace = {
				name: "work",
				dir: "/work",
				state: join(home, "work", ".shepherd"),
			};
			expect(recordFreshness(workspace, { home })).toStartWith(expected);
		}
	});

	test("uses the newer record and omits workspaces without transcripts", () => {
		const fixture = makeTree(
			{
				"home/work/.shepherd/CURRENT.md": "current",
				"home/work/.shepherd/journal.md": "journal",
				"home/.claude/projects/-work/session.jsonl": "activity",
			},
			{
				mtimes: {
					"home/work/.shepherd/CURRENT.md": "2026-10-05T10:00:00Z",
					"home/work/.shepherd/journal.md": "2026-10-05T11:55:00Z",
					"home/.claude/projects/-work/session.jsonl": "2026-10-05T12:00:00Z",
				},
			},
		);
		cleanups.push(fixture.cleanup);
		const home = join(fixture.root, "home");
		const workspace = {
			name: "work",
			dir: "/work",
			state: join(home, "work", ".shepherd"),
		};

		expect(recordFreshness(workspace, { home })).toStartWith(
			"record up to date",
		);
		expect(
			recordFreshness({ ...workspace, dir: "/missing" }, { home }),
		).toBeUndefined();
	});

	test("returns no line when the transcript directory is empty", () => {
		const { result, tree } = fixture({
			"root/.shepherd/CURRENT.md": "current",
		});
		mkdirSync(
			join(result.root, ".claude", "projects", "-missing-transcripts"),
			{ recursive: true },
		);
		expect(recordFreshness(tree.root, { home: result.root })).toBeUndefined();
	});
});
