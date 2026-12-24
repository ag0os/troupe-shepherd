import { afterEach, describe, expect, test } from "bun:test";
import { utimesSync } from "node:fs";
import { join } from "node:path";
import { type Config, DEFAULT_HANDOFF_CEILINGS, DEFAULT_START } from "./config";
import type { CoreReply } from "./core-socket";
import type { Host } from "./host";
import { sessionView } from "./session-view";
import {
	type CoreTerminal,
	claudeRegistry,
	claudeSessions,
	codexThreadNames,
	coreEvidence,
	coreInventory,
	herdrSessions,
	latestClaudeTranscriptMtime,
	nameByTitle,
	namedSessions,
	type Running,
	runningSessions,
	silentTerminals,
} from "./sessions";
import {
	agyTerminal,
	fakeToolEnv,
	jsonCommandResult,
	makeTree,
} from "./test-support";

const cleanups: Array<() => void> = [];

afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

function fixture(files: Record<string, string>) {
	const result = makeTree(files);
	cleanups.push(result.cleanup);
	return result.root;
}

function config(codex: Config["codex"] = {}): Config {
	return {
		marks: { opening: 1, charter: 1, current: 1, shared: 1 },
		windows: { doneDays: 1, currentStaleDays: 1, pendingDays: 14 },
		start: { ...DEFAULT_START },
		handoffCeilings: { ...DEFAULT_HANDOFF_CEILINGS },
		codex,
		problems: [],
	};
}

describe("Claude adapter", () => {
	test("excludes only a recent newest transcript born after the record", () => {
		const script = `
			import { spyOn } from "bun:test";
			import * as fs from "node:fs";
			let birthtimeMs = 1000;
			let mtimeMs = 4000;
			spyOn(fs, "readdirSync").mockImplementation(() => ["previous.jsonl", "newest.jsonl"]);
			spyOn(fs, "statSync").mockImplementation((path) => path.endsWith("newest.jsonl")
				? { birthtimeMs, mtimeMs }
				: { birthtimeMs: 1000, mtimeMs: 2000 });
			const { latestClaudeTranscriptMtime } = await import(${JSON.stringify(join(import.meta.dir, "sessions.ts"))});
			const result = [];
			for (const [birth, modified, clock] of [
				[1000, 4000, 5000],
				[0, 4000, 5000],
				[-1000, 4000, 5000],
				[3000, 4000, 304000],
				[3000, 4000, 304001],
				[3000, 4000, 3999],
			]) {
				birthtimeMs = birth;
				mtimeMs = modified;
				result.push(latestClaudeTranscriptMtime({ home: "/home" }, "/work", {
					lastRecord: 2500, now: new Date(clock),
				}));
			}
			console.log(JSON.stringify(result));
		`;
		const child = Bun.spawnSync([process.execPath, "-e", script]);
		expect(child.exitCode).toBe(0);
		expect(JSON.parse(child.stdout.toString())).toEqual([
			4000, 4000, 4000, 2000, 4000, 4000,
		]);
	});

	test("keeps named live sessions and skips malformed, dead and unnamed entries", () => {
		const home = fixture({
			".claude/sessions/101.json": JSON.stringify({
				name: "forge-task-001",
				cwd: "/work/forge",
				status: "working",
				pid: 101,
			}),
			".claude/sessions/102.json": JSON.stringify({
				name: "dead-task-001",
				pid: 102,
			}),
			".claude/sessions/103.json": JSON.stringify({ pid: 103 }),
			".claude/sessions/104.json": "{partial",
			".claude/sessions/note.json": JSON.stringify({
				name: "wrong-file-001",
				pid: 101,
			}),
		});

		expect(
			claudeSessions(fakeToolEnv({ home, alivePids: [101, 103] })),
		).toEqual({
			available: true,
			sessions: [
				{
					name: "forge-task-001",
					cwd: "/work/forge",
					status: "working",
					harness: "claude",
				},
			],
		});
	});

	test("reports a missing registry as unavailable", () => {
		const home = fixture({ "unrelated.txt": "" });
		expect(claudeSessions(fakeToolEnv({ home }))).toEqual({
			available: false,
			reason: "Claude session registry not found",
		});
	});

	test("finds the newest transcript for the encoded working directory", () => {
		const cwd = "/work/forge one";
		const key = cwd.replace(/[^A-Za-z0-9]/g, "-");
		const first = new Date("2026-10-05T10:00:00Z");
		const newest = new Date("2026-10-05T11:00:00Z");
		const home = fixture({
			[`.claude/projects/${key}/first.jsonl`]: "",
			[`.claude/projects/${key}/newest.jsonl`]: "",
			[`.claude/projects/${key}/note.txt`]: "",
		});
		utimesSync(
			join(home, ".claude/projects", key, "first.jsonl"),
			first,
			first,
		);
		utimesSync(
			join(home, ".claude/projects", key, "newest.jsonl"),
			newest,
			newest,
		);

		expect(latestClaudeTranscriptMtime({ home }, cwd)).toBe(newest.getTime());
		expect(latestClaudeTranscriptMtime({ home }, "/missing")).toBeUndefined();
	});
});

describe("Herdr adapter", () => {
	test("parses known harness agents and passes the exact command", async () => {
		const home = fixture({});
		const calls: string[][] = [];
		const toolEnv = fakeToolEnv({
			home,
			env: { HERDR_ENV: "1", TERM_PROGRAM: "herdr" },
			runCommand: async ({ argv }) => {
				calls.push(argv);
				return jsonCommandResult({
					result: {
						agents: [
							{
								agent: "claude",
								agent_session: { value: "abc" },
								name: "pane-label",
								cwd: "/one",
								agent_status: "idle",
							},
							{ agent: "other", name: "ignored" },
						],
					},
				});
			},
		});

		const result = await herdrSessions(toolEnv);
		expect(calls).toEqual([["herdr", "agent", "list"]]);
		expect(result).toMatchObject({
			available: true,
			sessions: [
				{
					name: "pane-label",
					cwd: "/one",
					status: "idle",
					harness: "claude",
				},
			],
		});
	});

	test("is unavailable outside Herdr and on command or JSON failures", async () => {
		const home = fixture({});
		expect(await herdrSessions(fakeToolEnv({ home }))).toEqual({
			available: false,
			reason: "not inside Herdr",
		});

		for (const result of [
			{ exitCode: 1, stdout: "", stderr: "failure" },
			{ exitCode: 0, stdout: "{broken", stderr: "" },
		]) {
			const adapter = await herdrSessions(
				fakeToolEnv({
					home,
					env: { HERDR_ENV: "1", TERM_PROGRAM: "herdr" },
					runCommand: async () => result,
				}),
			);
			expect(adapter.available).toBeFalse();
		}
	});

	test("times out a command that never resolves", async () => {
		const home = fixture({});
		const result = await herdrSessions(
			fakeToolEnv({
				home,
				env: { HERDR_ENV: "1", TERM_PROGRAM: "herdr" },
				runCommand: () => new Promise(() => {}),
			}),
			5,
		);
		expect(result).toEqual({
			available: false,
			reason: "herdr agent list timed out",
		});
	});
});

describe("Codex adapter", () => {
	test("reads all homes defensively and keeps the last rename", () => {
		const home = fixture({
			".codex/session_index.jsonl": [
				JSON.stringify({ id: "one", thread_name: "old-name" }),
				"",
				"{partial",
				JSON.stringify({ id: "one", thread_name: "new-name" }),
			].join("\n"),
			".codex-work/session_index.jsonl": `${JSON.stringify({ id: "two", thread_name: "work-name" })}\n`,
			"configured/session_index.jsonl": `${JSON.stringify({ id: "three", thread_name: "configured-name" })}\n`,
			"environment/session_index.jsonl": `${JSON.stringify({ id: "four", thread_name: "environment-name" })}\n`,
		});
		const names = codexThreadNames(
			fakeToolEnv({
				home,
				env: { CODEX_HOME: join(home, "environment") },
			}),
			config({ home: join(home, "configured") }),
		);

		expect(Object.fromEntries(names)).toEqual({
			one: "new-name",
			two: "work-name",
			three: "configured-name",
			four: "environment-name",
		});
	});

	test("reads a configured home file", () => {
		const home = fixture({
			"active-home": "\n~/.account\nignored\n",
			".account/session_index.jsonl": JSON.stringify({
				id: "account",
				thread_name: "account-name",
			}),
		});
		const names = codexThreadNames(
			fakeToolEnv({ home }),
			config({ homeFile: join(home, "active-home") }),
		);
		expect(names.get("account")).toBe("account-name");
	});

	test("names Herdr Codex agents from indexes with both fallbacks", async () => {
		const home = fixture({
			".claude/sessions/.keep": "",
			".codex/session_index.jsonl": JSON.stringify({
				id: "named-id",
				thread_name: "index-name",
			}),
		});
		const result = await runningSessions(
			fakeToolEnv({
				home,
				env: { HERDR_ENV: "1", TERM_PROGRAM: "herdr" },
				runCommand: async () =>
					jsonCommandResult({
						result: {
							agents: [
								{
									agent: "codex",
									agent_session: { value: "named-id" },
									cwd: "/named",
									agent_status: "working",
								},
								{
									agent: "codex",
									agent_session: { value: "label-id" },
									name: "pane-label",
								},
								{
									agent: "codex",
									agent_session: { value: "1234567890" },
								},
							],
						},
					}),
			}),
			config(),
		);

		expect(result.codex).toMatchObject({ available: true });
		expect(result.sessions.map(({ name }) => name)).toEqual([
			"index-name",
			"pane-label (Herdr label; session unnamed)",
			"codex 12345678 (unnamed)",
		]);
	});

	test("makes Codex unavailable whenever Herdr is unavailable", async () => {
		const home = fixture({ "unrelated.txt": "" });
		const result = await runningSessions(fakeToolEnv({ home }), config());
		expect(result.sessions).toEqual([]);
		expect(result.claude.available).toBeFalse();
		expect(result.herdr).toEqual({
			available: false,
			reason: "not inside Herdr",
		});
		expect(result.codex).toEqual(result.herdr);
	});
});

describe("claudeRegistry", () => {
	test("keeps nameSource, null when the entry has none, and namedSessions marks only a derived name", () => {
		const home = fixture({
			".claude/sessions/101.json": JSON.stringify({
				pid: 101,
				sessionId: "a",
				name: "forge-1015",
				nameSource: "derived",
				cwd: "/w",
			}),
			".claude/sessions/102.json": JSON.stringify({
				pid: 102,
				sessionId: "b",
				name: "forge-1016",
				cwd: "/w",
			}),
		});
		const registry = claudeRegistry(
			fakeToolEnv({ home, alivePids: [101, 102] }),
		);
		if (!registry.available) throw new Error("registry unavailable");
		expect(
			registry.sessions
				.map(({ pid, nameSource }) => ({ pid, nameSource }))
				.sort((left, right) => left.pid - right.pid),
		).toEqual([
			{ pid: 101, nameSource: "derived" },
			{ pid: 102, nameSource: null },
		]);
		const named = namedSessions(registry);
		if (!named.available) throw new Error("named sessions unavailable");
		expect(
			named.sessions.sort((left, right) => left.name.localeCompare(right.name)),
		).toStrictEqual([
			{
				name: "forge-1015",
				cwd: "/w",
				status: "?",
				harness: "claude",
				derived: true,
			},
			{ name: "forge-1016", cwd: "/w", status: "?", harness: "claude" },
		]);
	});
});

const SELF_TERMINAL = "t1k";
const SELF_SHELL = 70001;

type Call = { socket: string; method: string; params: unknown };

/** A terminal record as `terminal.list` gives it, with made up values. */
function terminal(address: string, fields: Record<string, unknown> = {}) {
	const pid = Number(fields.pid ?? 71000);
	return {
		address,
		name: null,
		state: "live",
		pid,
		parent: null,
		cwd: "/work/w",
		labels: {},
		title: "",
		turn: 0,
		keep: false,
		notify: false,
		die_with_parent: false,
		argv: ["/bin/zsh", "-l"],
		status: null,
		foreground: { argv: ["/bin/zsh", "-l"], cwd: "/work/w", name: "zsh", pid },
		...fields,
	};
}

/**
 * A core terminal's ToolEnv: detection proves `t1k` through fakes, and
 * `terminal.list` answers `terminals`. Every way out is recorded; a command
 * fails the case.
 */
function coreCase(
	home: string,
	terminals: unknown[],
	env: Record<string, string> = {},
	list?: () => Promise<CoreReply>,
) {
	const requests: Call[] = [];
	const commands: string[][] = [];
	const walked: number[] = [];
	const socket = join(home, "scratch-core", "hc.sock");
	const toolEnv = fakeToolEnv({
		home,
		env: {
			TERM_PROGRAM: "ghostty",
			HC_TERMINAL_ID: SELF_TERMINAL,
			HC_TERMINAL_SOCKET: socket,
			...env,
		},
		runCommand: async ({ argv }) => {
			commands.push([...argv]);
			throw new Error(`no command runs in a core case: ${argv.join(" ")}`);
		},
		coreRequest: async (path, method, params) => {
			requests.push({ socket: path, method, params });
			if (method === "terminal.get")
				return {
					jsonrpc: "2.0",
					id: 1,
					result: terminal(SELF_TERMINAL, { pid: SELF_SHELL }),
				};
			if (method === "terminal.list")
				return list
					? list()
					: {
							jsonrpc: "2.0",
							id: 1,
							result: { terminals, hidden_finished: 0, machines: [] },
						};
			throw new Error(`unexpected core method ${method}`);
		},
		parentPid: async (pid) => {
			walked.push(pid);
			if (pid === process.pid) return SELF_SHELL;
			throw new Error(`no parent known for ${pid}`);
		},
	});
	return { toolEnv, requests, commands, walked, socket };
}

describe("herdr-core source", () => {
	test("a labelled shell is in the inventory and not live", async () => {
		const home = fixture({ ".claude/sessions/.keep": "" });
		const { toolEnv } = coreCase(home, [
			terminal("t9", { labels: { "shepherd.session": "build-1" } }),
		]);
		const result = await runningSessions(toolEnv, config());
		expect(result.core).toMatchObject({
			available: true,
			terminals: [
				{
					address: "t9",
					session: "build-1",
					agent: false,
					holds: "shell",
					harness: null,
				},
			],
		});
		expect(result.sessions).toEqual([]);
	});

	test("a leaked HERDR_ENV in a core terminal runs no herdr command", async () => {
		const home = fixture({ ".claude/sessions/.keep": "" });
		const { toolEnv, commands } = coreCase(home, [], { HERDR_ENV: "1" });
		const result = await runningSessions(toolEnv, config());
		expect(commands.filter(([bin]) => bin === "herdr" || bin === "hc")).toEqual(
			[],
		);
		expect(result.herdr).toEqual({
			available: false,
			reason: "not inside Herdr",
		});
	});
	test("coreInventory sends one terminal.list with all to the proven socket and runs no command", async () => {
		const home = fixture({});
		const { toolEnv, requests, commands, socket } = coreCase(home, []);
		const host: Host = {
			kind: "core",
			terminal: SELF_TERMINAL,
			socket,
			mismatch: false,
		};
		expect(await coreInventory(toolEnv, host)).toEqual({
			available: true,
			reason: null,
			terminals: [],
			others: 0,
		});
		expect(requests).toEqual([
			{ socket, method: "terminal.list", params: { all: true } },
		]);
		expect(commands).toEqual([]);
	});

	test("lists agents and labelled terminals and counts the rest", async () => {
		const home = fixture({ ".claude/sessions/.keep": "" });
		const session = (name: string) => ({ "shepherd.session": name });
		const { toolEnv } = coreCase(home, [
			terminal(SELF_TERMINAL, { pid: SELF_SHELL }),
			terminal("t2a", { pid: 72000 }),
			terminal("t2b", {
				pid: 72001,
				argv: ["node", "server.js"],
				foreground: { argv: ["node", "server.js"], name: "node", pid: 72001 },
			}),
			terminal("t2c", {
				pid: 72002,
				status: { app: "codex", state: "working" },
				foreground: { argv: ["codex"], name: "codex", pid: 72002 },
			}),
			terminal("t2d", { pid: 72003, labels: session("kept-1") }),
			terminal("t2e", {
				pid: 72004,
				state: "finished",
				labels: session("ended-1"),
				foreground: undefined,
			}),
			terminal("t2f", {
				pid: 72005,
				labels: session("starting-1"),
				foreground: { argv: ["claude"], name: "2.1.334", pid: 72105 },
			}),
			terminal("t2g", {
				pid: 72006,
				argv: ["codex"],
				labels: session("silent-1"),
				foreground: { argv: ["codex"], name: "codex", pid: 72006 },
			}),
			terminal("t2h", {
				pid: 72007,
				state: "finished",
				status: { app: "codex", state: "idle" },
				foreground: undefined,
			}),
		]);
		const { core, sessions } = await runningSessions(toolEnv, config());
		if (!core.available) throw new Error(core.reason);
		expect(
			core.terminals.map(({ address, agent, holds, harness, session }) => ({
				address,
				agent,
				holds,
				harness,
				session,
			})),
		).toEqual([
			{
				address: "t2c",
				agent: true,
				holds: "agent",
				harness: "codex",
				session: null,
			},
			{
				address: "t2d",
				agent: false,
				holds: "shell",
				harness: null,
				session: "kept-1",
			},
			{
				address: "t2e",
				agent: false,
				holds: "finished",
				harness: null,
				session: "ended-1",
			},
			{
				address: "t2f",
				agent: false,
				holds: "unknown",
				harness: null,
				session: "starting-1",
			},
			{
				address: "t2g",
				agent: false,
				holds: "unknown",
				harness: null,
				session: "silent-1",
			},
		]);
		expect(core.others).toBe(4);
		expect(sessions.map(({ name }) => name)).toEqual(["codex t2c (unnamed)"]);
	});

	test("only claude-code, codex and antigravity give a harness, never an inherited name", async () => {
		const home = fixture({});
		const app = (name: string) => ({ app: name, state: "working" });
		const { toolEnv } = coreCase(home, [
			terminal("t8a", { status: app("toString") }),
			terminal("t8b", { status: app("constructor") }),
			terminal("t8c", { status: app("__proto__") }),
			terminal("t8d", {
				labels: { "shepherd.session": "odd-1" },
				status: app("toString"),
			}),
		]);
		const { core, sessions } = await runningSessions(toolEnv, config());
		if (!core.available) throw new Error(core.reason);
		expect(
			core.terminals.map(({ address, harness, session }) => ({
				address,
				harness,
				session,
			})),
		).toEqual([{ address: "t8d", harness: null, session: "odd-1" }]);
		expect(core.others).toBe(3);
		expect(sessions).toEqual([]);
	});

	test("Running gains only live Codex terminals with a status, named by their label", async () => {
		const home = fixture({
			".claude/sessions/4242.json": JSON.stringify({
				pid: 4242,
				name: "ws-1013",
				sessionId: "c-1",
				cwd: "/work/w",
				status: "busy",
			}),
			".claude/sessions/4250.json": JSON.stringify({
				pid: 4250,
				name: "claude-twin",
				cwd: "/work/other",
				status: "idle",
			}),
		});
		const { toolEnv } = coreCase(home, [
			terminal("t3a", {
				labels: { "shepherd.session": "build-1" },
				status: { app: "codex", state: "working" },
				cwd: "/work/repo",
			}),
			terminal("t3b", { status: { app: "codex", state: "idle" } }),
			terminal("t3c", {
				pid: 4242,
				labels: { "shepherd.session": "ws-1013" },
				status: { app: "claude-code", state: "working" },
				foreground: { argv: ["claude"], name: "2.1.334", pid: 4242 },
			}),
			terminal("t3d", { labels: { "shepherd.session": "label-only" } }),
			terminal("t3e", {
				pid: 4250,
				labels: { "shepherd.session": "cdx-2" },
				status: { app: "codex", state: "working" },
				foreground: { argv: ["codex"], name: "codex", pid: 4250 },
			}),
		]);
		const result = await runningSessions(
			{ ...toolEnv, pidAlive: (pid) => pid === 4242 || pid === 4250 },
			config(),
		);
		expect(
			result.core.terminals.find(({ address }) => address === "t3e")
				?.registryName,
		).toBe("claude-twin");
		const codex: Running[] = [
			{
				name: "build-1",
				cwd: "/work/repo",
				status: "working",
				harness: "codex",
			},
			{
				name: "codex t3b (unnamed)",
				cwd: "/work/w",
				status: "idle",
				harness: "codex",
			},
			{
				name: "cdx-2",
				cwd: "/work/w",
				status: "working",
				harness: "codex",
			},
		];
		expect(
			result.sessions
				.filter(({ harness }) => harness === "claude")
				.map(({ name }) => name)
				.sort(),
		).toEqual(["claude-twin", "ws-1013"]);
		expect(result.sessions.slice(2)).toEqual(codex);
		expect(result.codex).toEqual({ available: true, sessions: codex });
	});

	// AG1: an agy terminal core shows live is a running session of harness
	// antigravity in every state, also behind the runner that stays its parent.
	test("a live agy terminal with a status is Running, named by its label", async () => {
		const home = fixture({ ".claude/sessions/.keep": "" });
		const states = ["idle", "working", "blocked", "done", "error"];
		const { toolEnv } = coreCase(home, [
			...states.map((state) =>
				agyTerminal(`t-${state}`, {
					labels: { "shepherd.session": `agy-${state}` },
					status: { app: "antigravity", state, title: "Some other title" },
				}),
			),
			agyTerminal("t7a", {
				labels: { "shepherd.session": "agy-runner" },
				foreground: { argv: ["shepherd"], name: "shepherd", pid: 41540 },
			}),
			agyTerminal("t7b", {
				state: "finished",
				labels: { "shepherd.session": "agy-ended" },
				foreground: undefined,
			}),
		]);
		const { sessions, codex } = await runningSessions(toolEnv, config());
		expect(sessions).toEqual([
			...states.map(
				(state): Running => ({
					name: `agy-${state}`,
					cwd: "/work/w",
					status: state,
					harness: "antigravity",
				}),
			),
			{
				name: "agy-runner",
				cwd: "/work/w",
				status: "idle",
				harness: "antigravity",
			},
		]);
		expect(codex).toEqual({ available: true, sessions: [] });
	});

	// AG2: agy titles a conversation from its first message, so the inventory
	// names no terminal by one: it carries a title shaped as a session name for
	// the lists to match, and shows no other.
	test("an unlabelled agy terminal goes by its address and carries a title shaped as a session name only", async () => {
		const home = fixture({ ".claude/sessions/.keep": "" });
		const titled = (address: string, title?: string) =>
			agyTerminal(address, {
				status: { app: "antigravity", state: "done", title },
			});
		const { toolEnv } = coreCase(home, [
			titled("t7a", "agy-probe-2"),
			titled("t7b", "Reply ready to message"),
			titled("t7c", "Fix agy-probe-2"),
			titled("t7d"),
		]);
		const { core, sessions } = await runningSessions(toolEnv, config());
		expect(sessions.map(({ name, title }) => [name, title])).toEqual([
			["antigravity t7a (unnamed)", "agy-probe-2"],
			["antigravity t7b (unnamed)", undefined],
			["antigravity t7c (unnamed)", undefined],
			["antigravity t7d (unnamed)", undefined],
		]);
		expect(
			core.terminals.map(({ session, title }) => [session, title]),
		).toEqual([
			[null, "agy-probe-2"],
			[null, undefined],
			[null, undefined],
			[null, undefined],
		]);
		expect(JSON.stringify(core)).not.toContain("Reply ready");
	});

	// AG21: a title names a session only when it is one of the names given.
	test("nameByTitle names the sessions whose title is one of the names", async () => {
		const home = fixture({ ".claude/sessions/.keep": "" });
		const titled = (address: string, title: string, labels = {}) =>
			agyTerminal(address, {
				labels,
				status: { app: "antigravity", state: "idle", title },
			});
		const { toolEnv } = coreCase(home, [
			titled("t7a", "ws-agy-1"),
			titled("t7b", "Follow-up"),
			titled("t7c", "ws-agy-1", { "shepherd.session": "ws-agy-2" }),
		]);
		const { sessions } = await runningSessions(toolEnv, config());
		expect(
			nameByTitle(sessions, new Set(["ws-agy-1"])).map(({ name }) => name),
		).toEqual(["ws-agy-1", "antigravity t7b (unnamed)", "ws-agy-2"]);
	});

	// AG22: the unnamed agy terminal is a live one with no label whose title is
	// no name given; a finished one, a labelled one or another program is not.
	test("coreEvidence gives the first live agy terminal nobody names", async () => {
		const home = fixture({ ".claude/sessions/.keep": "" });
		const others = [
			agyTerminal("t7a", { labels: { "shepherd.session": "ws-agy-2" } }),
			agyTerminal("t7b", {
				status: { app: "antigravity", state: "idle", title: "ws-agy-1" },
			}),
			agyTerminal("t7c", { state: "finished", status: null }),
			terminal("t7d", { status: { app: "codex", state: "idle" } }),
		];
		const unnamed = async (terminals: unknown[]) => {
			const { toolEnv } = coreCase(home, terminals);
			const { host, core } = await runningSessions(toolEnv, config());
			const evidence = coreEvidence(host, core, new Set(["ws-agy-1"]));
			return evidence?.available ? evidence.unnamedAgy : "unavailable";
		};
		expect(await unnamed(others)).toBeUndefined();
		expect(
			await unnamed([
				...others,
				agyTerminal("t7e", {
					status: { app: "antigravity", state: "done", title: "Follow-up" },
				}),
				agyTerminal("t7f"),
			]),
		).toBe("t7e");
	});

	// AG14: A Codex or Claude terminal's title never names it, whatever its shape.
	test("a title shaped as a session name does not name a Codex or Claude terminal", async () => {
		const home = fixture({ ".claude/sessions/.keep": "" });
		const { toolEnv } = coreCase(
			home,
			["codex", "claude-code"].map((app, index) =>
				terminal(`t7${index}`, {
					status: { app, state: "idle", title: "ws-1013" },
				}),
			),
		);
		const { core, sessions } = await runningSessions(toolEnv, config());
		expect(sessions.map(({ name }) => name)).toEqual(["codex t70 (unnamed)"]);
		expect(core.terminals.map((entry) => "title" in entry)).toEqual([
			false,
			false,
		]);
	});

	// AG15: A labelled agy terminal goes by its label even when its title is
	// another valid session name, and carries no `title`.
	test("an agy terminal's label wins over a title shaped as a session name", async () => {
		const home = fixture({ ".claude/sessions/.keep": "" });
		const { toolEnv } = coreCase(home, [
			agyTerminal("t7a", {
				labels: { "shepherd.session": "ws-agy-1" },
				status: { app: "antigravity", state: "idle", title: "ws-agy-2" },
			}),
		]);
		const { core, sessions } = await runningSessions(toolEnv, config());
		expect(sessions.map(({ name }) => name)).toEqual(["ws-agy-1"]);
		expect(core.terminals.map((entry) => "title" in entry)).toEqual([false]);
	});

	test("names the registry entry whose pid is the terminal's program or its foreground", async () => {
		const home = fixture({
			".claude/sessions/4301.json": JSON.stringify({
				pid: 4301,
				name: "own-program",
				cwd: "/w",
			}),
			".claude/sessions/4302.json": JSON.stringify({
				pid: 4302,
				name: "inside-shell",
				cwd: "/w",
			}),
		});
		const claude = { app: "claude-code", state: "done" };
		const { toolEnv } = coreCase(home, [
			terminal("t4a", {
				pid: 4301,
				status: claude,
				foreground: { argv: ["claude"], name: "2.1.334", pid: 4301 },
			}),
			terminal("t4b", {
				pid: 74000,
				status: claude,
				foreground: { argv: ["claude"], name: "2.1.334", pid: 4302 },
			}),
			terminal("t4c", { pid: 74001, status: claude }),
		]);
		const { core } = await runningSessions(
			{ ...toolEnv, pidAlive: (pid) => pid === 4301 || pid === 4302 },
			config(),
		);
		expect(
			core.terminals.map(({ address, registryName, harness }) => ({
				address,
				registryName,
				harness,
			})),
		).toEqual([
			{ address: "t4a", registryName: "own-program", harness: "claude" },
			{ address: "t4b", registryName: "inside-shell", harness: "claude" },
			{ address: "t4c", registryName: null, harness: "claude" },
		]);
	});

	test("reads the parent's state from the same list, and the record's other fields", async () => {
		const home = fixture({});
		const child = (address: string, parent: string | null) =>
			terminal(address, {
				parent,
				labels: { "shepherd.session": `child-${address}` },
				status: { app: "codex", state: "blocked", kind: "ask", msg: "ok?" },
				turn: 3,
				keep: false,
				die_with_parent: parent !== null,
			});
		const { toolEnv } = coreCase(home, [
			terminal("p1", { status: { app: "claude-code", state: "working" } }),
			terminal("p2", {}),
			terminal("p3", {
				foreground: { argv: ["vim"], name: "vim", pid: 75000 },
			}),
			terminal("p4", { state: "finished", foreground: undefined }),
			terminal("p5", { state: undefined }),
			terminal("p6", { state: "starting" }),
			child("c1", "p1"),
			child("c2", "p2"),
			child("c3", "p3"),
			child("c4", "p4"),
			child("c5", "gone"),
			child("c6", null),
			child("c7", "p5"),
			child("c8", "p6"),
		]);
		const { core } = await runningSessions(toolEnv, config());
		const children = core.terminals.filter(({ address }) =>
			address.startsWith("c"),
		);
		expect(
			children.map(({ address, parent, parentState, outlivesParent }) => [
				address,
				parent,
				parentState,
				outlivesParent,
			]),
		).toEqual([
			["c1", "p1", "agent", false],
			["c2", "p2", "shell", false],
			["c3", "p3", "unknown", false],
			["c4", "p4", "finished", false],
			["c5", "gone", "absent", false],
			["c6", null, null, true],
			["c7", "p5", "unknown", false],
			["c8", "p6", "unknown", false],
		]);
		expect(children[0]).toEqual({
			address: "c1",
			name: null,
			state: "live",
			agent: true,
			holds: "agent",
			harness: "codex",
			session: "child-c1",
			item: null,
			workspace: null,
			registryName: null,
			parent: "p1",
			parentState: "agent",
			cwd: "/work/w",
			status: "blocked",
			kind: "ask",
			msg: "ok?",
			turn: 3,
			keep: false,
			outlivesParent: false,
		});
	});

	test("an entry holds what its own record says when a later record repeats its address", async () => {
		const home = fixture({ ".claude/sessions/.keep": "" });
		const { toolEnv } = coreCase(home, [
			{
				address: "t9",
				state: "starting",
				pid: 42,
				cwd: "/fixture",
				labels: { "shepherd.session": "ws-build" },
				status: null,
				foreground: { name: "codex", argv: ["codex"], pid: 42 },
			},
			{
				address: "t9",
				state: "finished",
				pid: 42,
				cwd: "/fixture",
				labels: {},
				status: null,
			},
		]);
		const result = await runningSessions(toolEnv, config());
		expect(
			result.core.terminals.map(({ address, holds, session }) => [
				address,
				holds,
				session,
			]),
		).toEqual([["t9", "unknown", "ws-build"]]);
		expect(result.sessions).toEqual([]);
		const view = sessionView({
			listed: [
				{
					name: "ws-build",
					line: 3,
					retired: false,
					subagent: false,
					codex: true,
				},
			],
			running: result.sessions,
			sources: { claude: result.claude, codex: result.codex },
			workspace: { dir: "/fixture", hasChildren: false, prefix: "ws" },
			writer: null,
			updatedName: null,
			silentTerminals: silentTerminals(result.core),
		});
		expect(view.gone).toEqual([]);
		expect(view.unchecked.map(({ name, reason }) => [name, reason])).toEqual([
			["ws-build", "its terminal t9 reports no status"],
		]);
	});

	test("a failed terminal.list makes core and Codex unavailable with its reason", async () => {
		const home = fixture({});
		for (const [list, reason] of [
			[
				async () => {
					throw new Error("scratch: no reply in time");
				},
				"terminal.list failed: scratch: no reply in time",
			],
			[
				async () => ({
					jsonrpc: "2.0" as const,
					id: 1,
					error: { code: -32601, message: "method not found" },
				}),
				"terminal.list failed: method not found",
			],
			[
				async () => ({ jsonrpc: "2.0" as const, id: 1, result: {} }),
				"terminal.list failed: the reply holds no terminal list",
			],
			[
				async () => ({
					jsonrpc: "2.0" as const,
					id: 1,
					result: {
						terminals: [
							terminal("t9", { status: { app: "codex", state: "idle" } }),
							{ ...terminal("t1b"), address: 7 },
						],
					},
				}),
				"terminal.list failed: a record has no address",
			],
			[
				async () => ({
					jsonrpc: "2.0" as const,
					id: 1,
					result: {
						terminals: [terminal("t9", { labels: "shepherd.session=build-1" })],
					},
				}),
				"terminal.list failed: terminal t9 has labels that are not an object",
			],
		] as const) {
			const { toolEnv } = coreCase(home, [], {}, list);
			const result = await runningSessions(toolEnv, config());
			expect(result.host.kind).toBe("core");
			expect(result.core).toEqual({ available: false, reason, terminals: [] });
			expect(result.codex).toEqual({ available: false, reason });
			expect(result.herdr).toEqual({
				available: false,
				reason: "not inside Herdr",
			});
		}
	});

	test("a failed proof with core's variables makes Codex unavailable with its reason", async () => {
		const home = fixture({});
		const { toolEnv, requests } = coreCase(home, []);
		const result = await runningSessions(
			{
				...toolEnv,
				parentPid: async () => {
					throw new Error("operation not permitted");
				},
			},
			config(),
		);
		const reason = "the ancestor walk failed: operation not permitted";
		expect(result.host).toEqual({ kind: "none", reason, mismatch: false });
		expect(result.core).toEqual({ available: false, reason, terminals: [] });
		expect(result.codex).toEqual({ available: false, reason });
		expect(requests.map(({ method }) => method)).toEqual(["terminal.get"]);
	});

	test("outside core the core source says why and Codex stays with Herdr", async () => {
		const home = fixture({});
		const none = await runningSessions(fakeToolEnv({ home }), config());
		expect(none.core).toEqual({
			available: false,
			reason: "not inside herdr-core",
			terminals: [],
		});
		const tui = await runningSessions(
			fakeToolEnv({
				home,
				env: { HERDR_ENV: "1", TERM_PROGRAM: "herdr" },
				runCommand: async () => jsonCommandResult({ result: { agents: [] } }),
			}),
			config(),
		);
		expect(tui.host.kind).toBe("tui");
		expect(tui.core).toEqual(none.core);
		expect(tui.codex).toEqual({ available: true, sessions: [] });
	});

	test("a shell in the foreground that is not the terminal's own program reports no status", async () => {
		const home = fixture({});
		const { toolEnv } = coreCase(home, [
			terminal("t6a", {
				pid: 76000,
				argv: ["codex"],
				labels: { "shepherd.session": "nested-1" },
				foreground: { argv: ["/bin/zsh"], name: "zsh", pid: 76001 },
			}),
			terminal("t6b", {
				pid: 76002,
				labels: { "shepherd.session": "login-1" },
				foreground: { argv: ["-zsh"], name: null, pid: 76002 },
			}),
		]);
		const { core } = await runningSessions(toolEnv, config());
		expect(
			core.terminals.map(({ address, holds }) => [address, holds]),
		).toEqual([
			["t6a", "unknown"],
			["t6b", "shell"],
		]);
	});

	test("a shell that runs a command or a script is not a shell the terminal holds", async () => {
		const home = fixture({});
		const shell = (
			address: string,
			foreground: Record<string, unknown>,
		): ReturnType<typeof terminal> =>
			terminal(address, {
				labels: { "shepherd.session": `run-${address}` },
				foreground: { pid: 71000, ...foreground },
			});
		const { toolEnv } = coreCase(home, [
			shell("t3a", {
				name: "bash",
				argv: [
					"sh",
					"-c",
					'cd . ; claude --permission-mode auto "Say hi and stop."',
				],
			}),
			shell("t3b", {
				name: "bash",
				argv: ["/bin/sh", "/scratch/launch/launch.sh"],
			}),
			shell("t3c", { name: "nu", argv: ["nu", "--command", "ls"] }),
			shell("t3d", { name: "sh", argv: ["sh", "-c"] }),
			shell("t3e", { name: "bash", argv: ["bash", "-lc"] }),
			shell("t3f", { name: "zsh", argv: ["zsh", "-ic"] }),
			shell("t3g", { name: "fish", argv: ["fish", "--command=ls"] }),
			shell("t3h", { name: "nu", argv: ["nu", "--commands"] }),
			shell("t3i", { name: "zsh" }),
			shell("t3j", { name: "zsh", argv: "zsh -l" }),
			shell("t3k", { name: "zsh", argv: [] }),
			shell("t3l", { name: "zsh", argv: ["zsh", 7] }),
			shell("t3m", { name: null, argv: ["/bin/zsh", null] }),
			shell("t3n", { name: "zsh", argv: ["/bin/zsh"] }),
			shell("t3o", { name: "zsh", argv: ["/bin/zsh", "-l"] }),
			shell("t3p", { name: null, argv: ["-zsh"] }),
			shell("t3q", { name: "bash", argv: ["bash", "--norc", "-x", "-"] }),
			shell("t3r", { name: "bash", argv: ["bash", "-cl"] }),
			shell("t3s", { name: "bash", argv: [7] }),
			shell("t3t", { name: "bash", argv: ["bash", "-C"] }),
			shell("t3u", { name: "bash", argv: ["bash", "-lcx"] }),
		]);
		const { core } = await runningSessions(toolEnv, config());
		expect(
			core.terminals.map(({ address, holds }) => [address, holds]),
		).toEqual([
			["t3a", "unknown"],
			["t3b", "unknown"],
			["t3c", "unknown"],
			["t3d", "unknown"],
			["t3e", "unknown"],
			["t3f", "unknown"],
			["t3g", "unknown"],
			["t3h", "unknown"],
			["t3i", "unknown"],
			["t3j", "unknown"],
			["t3k", "unknown"],
			["t3l", "unknown"],
			["t3m", "unknown"],
			["t3n", "shell"],
			["t3o", "shell"],
			["t3p", "shell"],
			["t3q", "shell"],
			["t3r", "unknown"],
			["t3s", "unknown"],
			["t3t", "shell"],
			["t3u", "unknown"],
		]);
	});

	test("coreEvidence leaves a name out of ended beside an open terminal of its label, in either order of core's list", () => {
		const host: Host = {
			kind: "core",
			terminal: SELF_TERMINAL,
			socket: "/scratch/core/hc.sock",
			mismatch: false,
		};
		const record = (
			address: string,
			holds: CoreTerminal["holds"],
			harness: CoreTerminal["harness"],
		): CoreTerminal => ({
			address,
			name: null,
			state: holds === "finished" ? "finished" : "live",
			agent: holds === "agent",
			holds,
			harness,
			session: "cdx-relaunched",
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
		});
		const finished = record("t7a", "finished", null);
		const open = record("t7b", "agent", "claude");
		for (const terminals of [
			[finished, open],
			[open, finished],
		]) {
			expect(
				coreEvidence(
					host,
					{ available: true, reason: null, terminals, others: 0 },
					new Set(),
				),
			).toEqual({ available: true, ended: new Set() });
		}
	});

	test("a labelled Codex terminal is Running at idle before its first turn and at done or idle after one", async () => {
		const home = fixture({});
		const codex = (address: string, state: string, turn: number) =>
			terminal(address, {
				labels: { "shepherd.session": `cdx-${address}` },
				reported: true,
				turn,
				status: { app: "codex", state },
				foreground: { argv: ["codex"], name: "codex", pid: 71000 },
			});
		const { toolEnv } = coreCase(home, [
			codex("t4a", "idle", 0),
			codex("t4b", "done", 1),
			codex("t4c", "idle", 1),
		]);
		const { sessions } = await runningSessions(toolEnv, config());
		expect(sessions.map(({ name, status }) => [name, status])).toEqual([
			["cdx-t4a", "idle"],
			["cdx-t4b", "done"],
			["cdx-t4c", "idle"],
		]);
	});

	test("a live record with no foreground or no pid, and no status, holds unknown", async () => {
		const home = fixture({});
		const label = (name: string) => ({ "shepherd.session": name });
		const { foreground: _, ...noForeground } = terminal("t5a", {
			labels: label("starting-1"),
		});
		const { toolEnv } = coreCase(home, [
			noForeground,
			terminal("t5b", { pid: null, labels: label("lost-1") }),
			terminal("t5c", {
				pid: null,
				labels: label("lost-2"),
				foreground: { argv: ["/bin/zsh", "-l"], name: "zsh", pid: null },
			}),
		]);
		const { core } = await runningSessions(toolEnv, config());
		expect(
			core.terminals.map(({ address, holds }) => [address, holds]),
		).toEqual([
			["t5a", "unknown"],
			["t5b", "unknown"],
			["t5c", "unknown"],
		]);
	});

	test("silentTerminals names each session whose first such terminal reports no status", async () => {
		const home = fixture({});
		const label = (name: string) => ({ "shepherd.session": name });
		const { toolEnv } = coreCase(home, [
			terminal("t7a", {
				labels: label("quiet-1"),
				foreground: { argv: ["codex"], name: "codex", pid: 77000 },
			}),
			terminal("t7b", {
				labels: label("quiet-1"),
				foreground: { argv: ["codex"], name: "codex", pid: 77001 },
			}),
			terminal("t7c", { labels: label("kept-1") }),
			terminal("t7d", {
				state: "finished",
				labels: label("ended-1"),
				foreground: undefined,
			}),
			terminal("t7e", {
				labels: label("working-1"),
				status: { app: "codex", state: "working" },
			}),
			terminal("t7f", { state: undefined, labels: label("stateless-1") }),
			terminal("t7g", { state: "starting", labels: label("starting-1") }),
		]);
		const { core } = await runningSessions(toolEnv, config());
		expect([...silentTerminals(core)]).toEqual([
			["quiet-1", "t7a"],
			["stateless-1", "t7f"],
			["starting-1", "t7g"],
		]);
	});
});
