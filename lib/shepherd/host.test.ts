import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import type { CommandRequest } from "troupe";
import type { CoreReply } from "./core-socket";
import {
	detectHost,
	type EnvHost,
	type Host,
	hostFromEnv,
	PARENT_PID_TIMEOUT_MS,
	psParentPid,
} from "./host";
import type { ToolEnv } from "./sessions";
import { fakeToolEnv, makeTree } from "./test-support";

const cleanups: Array<() => void> = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

const SELF = process.pid;
const SHELL = 70001;
const HARNESS_PARENT = 70002;
const SOCKET = "/scratch/core-a/hc.sock";

type Env = Record<string, string | undefined>;

/** A live terminal record as `terminal.get` gives it, with made up values. */
function record(fields: Record<string, unknown> = {}) {
	return {
		address: "t1k",
		state: "live",
		pid: SHELL,
		labels: {},
		...fields,
	};
}

type Scenario = {
	env: Env;
	/** Replies by socket path; a missing path rejects as an absent socket. */
	sockets?: Record<string, CoreReply | Error>;
	/** Parent of each pid, as `ps -o ppid=` prints it; a missing pid fails. */
	parents?: Record<number, number>;
};

/** The ToolEnv a scenario runs in, with spies on every way out. */
function scenario({ env, sockets = {}, parents = {} }: Scenario) {
	const tree = makeTree({});
	cleanups.push(tree.cleanup);
	const commands: string[][] = [];
	const requests: Array<{ socket: string; method: string; params: unknown }> =
		[];
	const runCommand = async (request: CommandRequest) => {
		commands.push([...request.argv]);
		const [bin, , , , pid] = request.argv;
		if (bin === "ps") {
			const parent = parents[Number(pid)];
			if (parent === undefined) return { exitCode: 1, stdout: "", stderr: "" };
			return { exitCode: 0, stdout: `  ${parent}\n`, stderr: "" };
		}
		return { exitCode: 127, stdout: "", stderr: "not found" };
	};
	const coreRequest: NonNullable<ToolEnv["coreRequest"]> = async (
		socket,
		method,
		params,
	) => {
		requests.push({ socket, method, params });
		const reply = sockets[socket];
		if (reply === undefined) throw new Error(`no socket at ${socket}`);
		if (reply instanceof Error) throw reply;
		return reply;
	};
	const toolEnv = {
		...fakeToolEnv({ home: tree.root, env, runCommand }),
		coreRequest,
	};
	return { toolEnv, commands, requests, home: tree.root };
}

/** Runs detection and holds that no argv ever started with `hc`. */
async function detect(s: ReturnType<typeof scenario>): Promise<Host> {
	const host = await detectHost(s.toolEnv);
	expect(s.commands.filter((argv) => argv[0] === "hc")).toEqual([]);
	return host;
}

/** Seams that fail the test if detection touches them. */
function throwingEnv(env: Env): ToolEnv {
	const tree = makeTree({});
	cleanups.push(tree.cleanup);
	return {
		...fakeToolEnv({
			home: tree.root,
			env,
			runCommand: async (request) => {
				throw new Error(`ran ${request.argv.join(" ")}`);
			},
		}),
		coreRequest: async () => {
			throw new Error("asked a core socket");
		},
		parentPid: async () => {
			throw new Error("walked the ancestors");
		},
	};
}

const TUI = { TERM_PROGRAM: "herdr", HERDR_ENV: "1", HERDR_PANE_ID: "p_3" };
const CORE = {
	TERM_PROGRAM: "ghostty",
	HC_TERMINAL_ID: "t1k",
	HC_TERMINAL_SOCKET: SOCKET,
	HC_SESSION: "default",
	HC_SCOPE: "local",
};
/** This process runs in a harness started inside the terminal's shell. */
const UNDER_SHELL = {
	[SELF]: HARNESS_PARENT,
	[HARNESS_PARENT]: SHELL,
	[SHELL]: 1,
};
const LIVE = { jsonrpc: "2.0", id: 1, result: record() } as CoreReply;

describe("detection never runs the hc binary", () => {
	test("no path through detection runs hc, whether it proves, fails or skips the proof", async () => {
		const cases: Scenario[] = [
			{ env: TUI },
			{ env: {} },
			{ env: CORE, sockets: { [SOCKET]: LIVE }, parents: UNDER_SHELL },
			{ env: CORE },
			{ env: CORE, sockets: { [SOCKET]: LIVE }, parents: {} },
			{ env: { ...TUI, ...CORE }, sockets: { [SOCKET]: LIVE } },
		];
		for (const c of cases) await detect(scenario(c));
	});
});

describe("the reverse nesting: the TUI started inside a core terminal", () => {
	test("both variable sets with TERM_PROGRAM=herdr is TUI, with no proof attempted", async () => {
		const env = { ...CORE, ...TUI };
		expect(await detectHost(throwingEnv(env))).toEqual({
			kind: "tui",
			pane: "p_3",
			mismatch: true,
		});
	});
});

describe("the leak: a core started from inside a TUI pane", () => {
	test("both variable sets with TERM_PROGRAM=ghostty and the ancestor proven is core", async () => {
		const leaked = {
			HERDR_ENV: "1",
			HERDR_PANE_ID: "p_3",
			CLAUDECODE: "1",
			...CORE,
		};
		const s = scenario({
			env: leaked,
			sockets: { [SOCKET]: LIVE },
			parents: UNDER_SHELL,
		});
		expect(await detect(s)).toEqual({
			kind: "core",
			terminal: "t1k",
			socket: SOCKET,
			mismatch: true,
		});
	});
});

describe("hostFromEnv never returns core", () => {
	test("its return type has no core member", () => {
		type Kinds = EnvHost["kind"];
		const noCore: Extract<Kinds, "core"> extends never ? true : false = true;
		expect(noCore).toBe(true);
	});

	test("over every combination of the variables it reads, the answer is TUI, none or needs proof", () => {
		const values = {
			TERM_PROGRAM: [undefined, "", "herdr", "ghostty", "Apple_Terminal"],
			HERDR_ENV: [undefined, "", "1", "0"],
			HERDR_PANE_ID: [undefined, "p_3"],
			HC_TERMINAL_ID: [undefined, "", "t1k"],
			HC_TERMINAL_SOCKET: [undefined, SOCKET],
			HC_SOCKET: [undefined, "/scratch/core-b/hc.sock"],
			HC_SESSION: [undefined, "work"],
		};
		let combos: Env[] = [{}];
		for (const [name, options] of Object.entries(values)) {
			combos = combos.flatMap((env) =>
				options.map((value) => ({ ...env, [name]: value })),
			);
		}
		expect(combos.length).toBe(5 * 4 * 2 * 3 * 2 * 2 * 2);
		for (const env of combos) {
			const kind = hostFromEnv(env).kind;
			expect(["tui", "none", "needs-proof"]).toContain(kind);
			expect(kind).not.toBe("core");
		}
	});
});

describe("the TUI from variables alone", () => {
	test("TERM_PROGRAM=herdr with HERDR_ENV=1 is TUI with its pane, and touches no seam", async () => {
		expect(await detectHost(throwingEnv(TUI))).toEqual({
			kind: "tui",
			pane: "p_3",
			mismatch: false,
		});
		const { HERDR_PANE_ID: _, ...noPane } = TUI;
		expect(await detectHost(throwingEnv(noPane))).toEqual({
			kind: "tui",
			pane: null,
			mismatch: false,
		});
	});
});

describe("neither host's variables", () => {
	test("is none with no reason, no socket call and no command", async () => {
		for (const env of [
			{},
			{ TERM_PROGRAM: "ghostty" },
			{ TERM_PROGRAM: "ghostty", HERDR_ENV: "1", HERDR_PANE_ID: "p_3" },
			{ TERM_PROGRAM: "herdr", HERDR_ENV: "0" },
			{ HC_TERMINAL_ID: "", HC_TERMINAL_SOCKET: SOCKET },
		])
			expect(await detectHost(throwingEnv(env))).toEqual({
				kind: "none",
				reason: null,
				mismatch: false,
			});
	});
});

describe("core only when the terminal is live and an ancestor", () => {
	const reply = (result: unknown) =>
		({ jsonrpc: "2.0", id: 1, result }) as CoreReply;
	const cases: Array<{
		name: string;
		sockets?: Scenario["sockets"];
		parents?: Scenario["parents"];
		parentPid?: (pid: number) => Promise<number>;
		reason: string | null;
	}> = [
		{
			name: "the record's pid is an ancestor",
			parents: UNDER_SHELL,
			reason: null,
		},
		{
			name: "the record's pid is this process",
			sockets: { [SOCKET]: reply(record({ pid: SELF })) },
			reason: null,
		},
		{
			name: "the record comes inside result.terminal",
			sockets: { [SOCKET]: reply({ terminal: record() }) },
			parents: UNDER_SHELL,
			reason: null,
		},
		{
			name: "the pid is the 64th ancestor",
			sockets: { [SOCKET]: reply(record({ pid: 900064 })) },
			parentPid: async (pid) => (pid === SELF ? 900001 : pid + 1),
			reason: null,
		},
		{
			name: "the core answers with an error",
			sockets: {
				[SOCKET]: {
					jsonrpc: "2.0",
					id: 1,
					error: { message: "no such terminal" },
				},
			},
			reason: "terminal t1k not found",
		},
		{
			name: "the core answers with no record",
			sockets: { [SOCKET]: reply(null) },
			reason: "terminal t1k not found",
		},
		{
			name: "the terminal has finished",
			sockets: { [SOCKET]: reply(record({ state: "finished" })) },
			parents: UNDER_SHELL,
			reason: "terminal t1k has finished",
		},
		{
			name: "the record's pid is not an ancestor",
			sockets: { [SOCKET]: reply(record({ pid: 80123 })) },
			parents: UNDER_SHELL,
			reason: "this process does not run inside terminal t1k",
		},
		{
			name: "the record has no pid",
			sockets: { [SOCKET]: reply(record({ pid: null })) },
			reason: "this process does not run inside terminal t1k",
		},
		{
			name: "ps fails with nothing on stderr",
			parents: { [SELF]: HARNESS_PARENT },
			reason: "the ancestor walk failed: ps exited 1",
		},
		{
			name: "the parent pid seam fails",
			parentPid: async () => {
				throw new Error("ps: operation not permitted");
			},
			reason: "the ancestor walk failed: ps: operation not permitted",
		},
		{
			name: "the walk passes 64 steps",
			parentPid: async (pid) => (pid === SELF ? 900001 : pid + 1),
			sockets: { [SOCKET]: reply(record({ pid: 900065 })) },
			reason: "the ancestor walk passed 64 steps",
		},
	];
	// Each step of the walk has its own time (2000 ms by default): a hung `ps`
	// ends the walk with a reason, and slow steps that each answer in time do not.
	const STEP_MS = 50;
	const slowly =
		(ms: number, parent: (pid: number) => number) => (pid: number) =>
			new Promise<number>((resolve) =>
				setTimeout(() => resolve(parent(pid)), ms),
			);
	const upFromSelf = (pid: number) => (pid === SELF ? 900001 : pid + 1);

	test("the default time of a step is two seconds", () => {
		expect(PARENT_PID_TIMEOUT_MS).toBe(2000);
	});

	test("three steps that each answer inside the step's time reach core, though together they pass it", async () => {
		const s = scenario({
			env: CORE,
			sockets: { [SOCKET]: reply(record({ pid: 900003 })) },
			parents: {},
		});
		s.toolEnv.parentPid = slowly(30, upFromSelf);
		expect(await detectHost(s.toolEnv, STEP_MS)).toEqual({
			kind: "core",
			terminal: "t1k",
			socket: SOCKET,
			mismatch: false,
		});
	});

	test("a second step that never answers ends the walk, naming its pid", async () => {
		const s = scenario({ env: CORE, sockets: { [SOCKET]: LIVE }, parents: {} });
		s.toolEnv.parentPid = (pid) =>
			pid === SELF ? Promise.resolve(900001) : new Promise<number>(() => {});
		expect(await detectHost(s.toolEnv, STEP_MS)).toEqual({
			kind: "none",
			reason: `the ancestor walk failed: no parent pid for 900001 within ${STEP_MS} ms`,
			mismatch: false,
		});
	});

	for (const c of cases)
		test(`${c.name}: ${c.reason ?? "core"}`, async () => {
			const s = scenario({
				env: CORE,
				sockets: c.sockets ?? { [SOCKET]: LIVE },
				parents: c.parents ?? {},
			});
			if (c.parentPid) s.toolEnv.parentPid = c.parentPid;
			expect(await detect(s)).toEqual(
				c.reason === null
					? { kind: "core", terminal: "t1k", socket: SOCKET, mismatch: false }
					: { kind: "none", reason: c.reason, mismatch: false },
			);
			expect(s.requests).toEqual([
				{ socket: SOCKET, method: "terminal.get", params: { terminal: "t1k" } },
			]);
		});

	test("the walk stops at pid 1 and asks for no parent past it", async () => {
		const s = scenario({
			env: CORE,
			sockets: { [SOCKET]: reply(record({ pid: 80123 })) },
			parents: UNDER_SHELL,
		});
		await detect(s);
		expect(s.commands).toEqual(
			[SELF, HARNESS_PARENT, SHELL].map((pid) => [
				"ps",
				"-o",
				"ppid=",
				"-p",
				String(pid),
			]),
		);
	});
});

describe("the socket lookup", () => {
	const OTHER = "/scratch/core-b/hc.sock";
	const LOCKED = "/scratch/core-c/hc.sock";

	function withLock(dir: string, session: string, socket: string) {
		const tree = makeTree({
			[join(dir, "herdr-core", session, "core.lock")]: `${socket}\n4242\n`,
		});
		cleanups.push(tree.cleanup);
		return tree.root;
	}

	test("tries the terminal's socket, then HC_SOCKET, then the lock, and the first that answers wins", async () => {
		const s = scenario({
			env: { ...CORE, HC_SOCKET: OTHER },
			sockets: { [SOCKET]: new Error("refused"), [OTHER]: LIVE },
			parents: UNDER_SHELL,
		});
		expect(await detect(s)).toMatchObject({ kind: "core", socket: OTHER });
		expect(s.requests.map((r) => r.socket)).toEqual([SOCKET, OTHER]);
	});

	test("reads the lock under XDG_STATE_HOME for HC_SESSION", async () => {
		const state = withLock("state", "work", LOCKED);
		const s = scenario({
			env: {
				HC_TERMINAL_ID: "t1k",
				HC_SESSION: "work",
				XDG_STATE_HOME: join(state, "state"),
			},
			sockets: { [LOCKED]: LIVE },
			parents: UNDER_SHELL,
		});
		expect(await detect(s)).toMatchObject({ kind: "core", socket: LOCKED });
	});

	test("reads the default session's lock under the home's .local/state", async () => {
		const s = scenario({
			env: { HC_TERMINAL_ID: "t1k" },
			sockets: { [LOCKED]: LIVE },
			parents: UNDER_SHELL,
		});
		const lock = join(s.home, ".local/state/herdr-core/default/core.lock");
		mkdirSync(dirname(lock), { recursive: true });
		writeFileSync(lock, `${LOCKED}\n`);
		expect(await detect(s)).toMatchObject({ kind: "core", socket: LOCKED });
		expect(s.requests.map((r) => r.socket)).toEqual([LOCKED]);
	});

	test("when no socket answers the answer is none with that reason, and nothing throws", async () => {
		const state = withLock("state", "default", LOCKED);
		const failures = [
			new Error("no such file"),
			new Error("connection refused"),
			new Error("no reply in time"),
			new Error("the reply is not JSON"),
		];
		for (const failure of failures) {
			const s = scenario({
				env: {
					...CORE,
					HC_SOCKET: OTHER,
					XDG_STATE_HOME: join(state, "state"),
				},
				sockets: { [SOCKET]: failure, [OTHER]: failure, [LOCKED]: failure },
				parents: UNDER_SHELL,
			});
			expect(await detect(s)).toEqual({
				kind: "none",
				reason: "no core socket answered",
				mismatch: false,
			});
			expect(s.requests.map((r) => r.socket)).toEqual([SOCKET, OTHER, LOCKED]);
		}
		const bare = scenario({ env: { HC_TERMINAL_ID: "t1k" } });
		expect(await detect(bare)).toEqual({
			kind: "none",
			reason: "no core socket answered",
			mismatch: false,
		});
		expect(bare.requests).toEqual([]);
	});
});

describe("mismatch is true whenever both hosts' variables are set", () => {
	const BOTH = { ...CORE, HERDR_ENV: "1", HERDR_PANE_ID: "p_3" };
	test("the TUI", async () => {
		expect(
			await detect(scenario({ env: { ...BOTH, TERM_PROGRAM: "herdr" } })),
		).toMatchObject({ kind: "tui", mismatch: true });
	});
	test("core", async () => {
		const s = scenario({
			env: BOTH,
			sockets: { [SOCKET]: LIVE },
			parents: UNDER_SHELL,
		});
		expect(await detect(s)).toMatchObject({ kind: "core", mismatch: true });
	});
	test("none", async () => {
		expect(await detect(scenario({ env: BOTH }))).toMatchObject({
			kind: "none",
			mismatch: true,
		});
	});
});

describe("both variable sets with another TERM_PROGRAM take the proof", () => {
	test("a dead socket is none with its reason and mismatch true", async () => {
		for (const TERM_PROGRAM of ["Apple_Terminal", "ghostty", undefined]) {
			const s = scenario({
				env: { ...CORE, HERDR_ENV: "1", TERM_PROGRAM },
				sockets: { [SOCKET]: new Error("connection refused") },
			});
			expect(await detect(s)).toEqual({
				kind: "none",
				reason: "no core socket answered",
				mismatch: true,
			});
			expect(s.requests).toHaveLength(1);
		}
	});
});

describe("TERM_PROGRAM=herdr without HERDR_ENV takes the proof", () => {
	test("with the proof passing it is core", async () => {
		const s = scenario({
			env: { ...CORE, TERM_PROGRAM: "herdr" },
			sockets: { [SOCKET]: LIVE },
			parents: UNDER_SHELL,
		});
		expect(await detect(s)).toEqual({
			kind: "core",
			terminal: "t1k",
			socket: SOCKET,
			mismatch: false,
		});
	});
});

/** Runs a command for real, for the tests of the real seams. */
async function realRun({ argv }: CommandRequest) {
	const child = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe" });
	return {
		exitCode: child.exitCode,
		stdout: child.stdout.toString(),
		stderr: child.stderr.toString(),
	};
}

describe("the real seams", () => {
	test("psParentPid reads this machine's ps for this process's parent", async () => {
		expect(await psParentPid(realRun, process.pid)).toBe(process.ppid);
		await expect(psParentPid(realRun, 2 ** 22 + 7)).rejects.toThrow();
	});

	test("without seams detection reads a real socket and walks with ps through runCommand", async () => {
		const dir = mkdtempSync(join("/tmp", "hch-"));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const path = join(dir, "c.sock");
		const server = createServer((connection) => {
			connection.on("error", () => {});
			connection.on("data", () =>
				connection.end(
					`${JSON.stringify({ jsonrpc: "2.0", id: 1, result: record({ pid: process.ppid }) })}\n`,
				),
			);
		});
		await new Promise<void>((resolve) => server.listen(path, resolve));
		cleanups.push(() => server.close());
		const commands: string[][] = [];
		const toolEnv = fakeToolEnv({
			home: dir,
			env: { HC_TERMINAL_ID: "t1k", HC_TERMINAL_SOCKET: path },
			runCommand: async (request) => {
				commands.push([...request.argv]);
				return realRun(request);
			},
		});
		expect(await detectHost(toolEnv)).toEqual({
			kind: "core",
			terminal: "t1k",
			socket: path,
			mismatch: false,
		});
		expect(commands).toEqual([
			["ps", "-o", "ppid=", "-p", String(process.pid)],
		]);
	});
});
