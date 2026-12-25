import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { CommandRequest, CommandResult } from "troupe";
import type { Config } from "./config";
import { type CoreReply, coreRequest } from "./core-socket";
import { detectHost, type EnvHost, type Host, hostFromEnv } from "./host";
import { ITEM_LABEL, SESSION_LABEL, WORKSPACE_LABEL } from "./labels";
import { isSessionName } from "./status-parse";

export type Running = {
	name: string;
	cwd: string;
	status: string;
	harness: "claude" | "codex" | "antigravity";
	/** Claude Code made the name up; nobody gave it. */
	derived?: true;
	/**
	 * On an unlabelled Antigravity session only, its `CoreTerminal.title`; it is
	 * also the `name` once `nameByTitle` has matched it.
	 */
	title?: string;
};

export type AdapterResult =
	| { available: true; sessions: Running[] }
	| { available: false; reason: string };

export type ToolEnv = {
	cwd: string;
	home: string;
	env: Readonly<Record<string, string | undefined>>;
	now: Date;
	clock: () => Date;
	execPath?: string;
	/** The base package location doctor reports; the binary's own by default. */
	packageBase?: string;
	runCommand: (request: CommandRequest) => Promise<CommandResult>;
	pidAlive: (pid: number) => boolean;
	/** One request to a core socket; `coreRequest` in core-socket.ts when absent. */
	coreRequest?: (
		socket: string,
		method: string,
		params: Record<string, unknown>,
	) => Promise<CoreReply>;
	/** The parent of a process; `ps -o ppid= -p <pid>` through `runCommand` when absent. */
	parentPid?: (pid: number) => Promise<number>;
};

export type RunningSessionsResult = {
	sessions: Running[];
	claude: AdapterResult;
	herdr: AdapterResult;
	codex: AdapterResult;
	core: CoreResult;
	/** The host the sources were read for: it says which host Codex came through. */
	host: Host;
};

/** What a terminal holds: an agent's status record, or, without one, what core shows. */
export type Holds = "agent" | "shell" | "unknown" | "finished";

/** One terminal of core's inventory. */
export type CoreTerminal = {
	address: string;
	/** The terminal's own name, not the session's. */
	name: string | null;
	state: string;
	/** Whether the record has a status record. */
	agent: boolean;
	holds: Holds;
	/** From the status record's `app` only, never from a label. */
	harness: Running["harness"] | null;
	session: string | null;
	/**
	 * The title of an unlabelled Antigravity terminal's conversation, only when
	 * it is shaped as a session name: agy makes titles up from the first
	 * message, so it names the session only when the lists have it.
	 */
	title?: string;
	item: string | null;
	workspace: string | null;
	/** The Claude registry entry whose pid is the record's `pid` or `foreground.pid`. */
	registryName: string | null;
	parent: string | null;
	/** What the parent terminal holds, `absent` when core lists none by that address. */
	parentState: Holds | "absent" | null;
	cwd: string | null;
	status: string | null;
	kind: string | null;
	msg: string | null;
	turn: unknown;
	keep: boolean | null;
	outlivesParent: boolean | null;
};

/**
 * Core's inventory: every live terminal whose status `app` is `claude-code`,
 * `codex` or `antigravity`, and every terminal, live or finished, labelled
 * with a session. `others` counts the terminals core holds beyond it.
 */
export type CoreResult =
	| {
			available: true;
			reason: null;
			terminals: CoreTerminal[];
			others: number;
	  }
	| { available: false; reason: string; terminals: [] };

export const NOT_CORE = "not inside herdr-core";

type HerdrAgent = {
	agent?: string;
	agent_session?: { value?: string };
	cwd?: string;
	agent_status?: string;
	name?: string;
};

export type HerdrResult = AdapterResult & { agents?: HerdrAgent[] };

function text(file: string): string {
	return readFileSync(file, "utf8");
}

function reason(error: unknown): string {
	return error instanceof Error ? error.message : "unknown error";
}

function expandHome(path: string, home: string): string {
	if (path === "~") return home;
	if (path.startsWith("~/")) return join(home, path.slice(2));
	return path;
}

export type RegistryEntry = {
	name: string | null;
	sessionId: string | null;
	pid: number;
	file: string;
	cwd: string | null;
	status: string | null;
	/** How Claude Code named the session; "derived" names were made up, not given. */
	nameSource: string | null;
};

export type RegistryResult =
	| { available: true; sessions: RegistryEntry[] }
	| { available: false; reason: string };

/**
 * Entries of the Claude session registry whose process is alive, named or not.
 * An entry is read with `read`, and skipped when that gives no JSON.
 */
export function claudeRegistry(
	toolEnv: ToolEnv,
	read: (file: string) => string = text,
): RegistryResult {
	const dir = join(toolEnv.home, ".claude", "sessions");
	if (!existsSync(dir)) {
		return { available: false, reason: "Claude session registry not found" };
	}

	const sessions: RegistryEntry[] = [];
	let files: string[];
	try {
		files = readdirSync(dir);
	} catch (error) {
		return {
			available: false,
			reason: `Claude session registry could not be read: ${reason(error)}`,
		};
	}
	for (const file of files) {
		if (!/^\d+\.json$/.test(file)) continue;
		try {
			const entry = JSON.parse(read(join(dir, file))) as Record<
				string,
				unknown
			>;
			const pid = Number(entry.pid);
			if (!Number.isFinite(pid) || !toolEnv.pidAlive(pid)) continue;
			sessions.push({
				name: entry.name ? String(entry.name) : null,
				sessionId: typeof entry.sessionId === "string" ? entry.sessionId : null,
				pid,
				file,
				cwd: typeof entry.cwd === "string" ? entry.cwd : null,
				status: typeof entry.status === "string" ? entry.status : null,
				nameSource:
					typeof entry.nameSource === "string" ? entry.nameSource : null,
			});
		} catch {
			// A malformed entry or a dead process does not invalidate the registry.
		}
	}
	return { available: true, sessions };
}

/** The named registry entries as running Claude sessions. */
export function namedSessions(registry: RegistryResult): AdapterResult {
	if (!registry.available) return registry;
	return {
		available: true,
		sessions: registry.sessions.flatMap(
			({ name, cwd, status, nameSource }): Running[] =>
				name === null
					? []
					: [
							{
								name,
								cwd: cwd ?? "",
								status: status ?? "?",
								harness: "claude",
								...(nameSource === "derived" ? { derived: true } : {}),
							},
						],
		),
	};
}

/** Live Claude sessions from the harness registry. */
export function claudeSessions(
	toolEnv: ToolEnv,
	read?: (file: string) => string,
): AdapterResult {
	return namedSessions(claudeRegistry(toolEnv, read));
}

/** Newest Claude transcript modification time for sessions launched in cwd. */
export function latestClaudeTranscriptMtime(
	toolEnv: Pick<ToolEnv, "home">,
	cwd: string,
	excludeRunningSession?: { lastRecord: number; now: Date },
): number | undefined {
	const key = cwd.replace(/[^A-Za-z0-9]/g, "-");
	const dir = join(toolEnv.home, ".claude", "projects", key);
	try {
		const transcripts = readdirSync(dir)
			.filter((file) => file.endsWith(".jsonl"))
			.flatMap((file) => {
				try {
					return [statSync(join(dir, file))];
				} catch {
					return [];
				}
			});
		transcripts.sort((a, b) => b.mtimeMs - a.mtimeMs);
		const newest = transcripts[0];
		if (!newest) return undefined;
		if (excludeRunningSession) {
			const { lastRecord, now } = excludeRunningSession;
			const age = now.getTime() - newest.mtimeMs;
			if (
				newest.birthtimeMs > 0 &&
				newest.birthtimeMs > lastRecord &&
				age >= 0 &&
				age <= 5 * 60_000
			) {
				return transcripts[1]?.mtimeMs ?? lastRecord;
			}
		}
		return newest.mtimeMs;
	} catch {
		return undefined;
	}
}

function asRunning(agent: HerdrAgent): Running | undefined {
	if (agent.agent !== "claude" && agent.agent !== "codex") return undefined;
	const id = agent.agent_session?.value ?? "";
	return {
		name:
			agent.name ??
			(agent.agent === "codex"
				? `codex ${id.slice(0, 8)} (unnamed)`
				: `claude ${id.slice(0, 8)} (unnamed)`),
		cwd: agent.cwd ?? "",
		status: agent.agent_status ?? "?",
		harness: agent.agent,
	};
}

/**
 * Herdr's agent list, available only when the host is the Herdr TUI; with no
 * host given, the one the variables name. Elsewhere it runs no command.
 */
export async function herdrSessions(
	toolEnv: ToolEnv,
	timeoutMs = 10_000,
	host: Host | EnvHost = hostFromEnv(toolEnv.env),
): Promise<HerdrResult> {
	if (host.kind !== "tui") {
		return { available: false, reason: "not inside Herdr" };
	}

	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const timedOut = new Promise<never>((_, reject) => {
			timer = setTimeout(
				() => reject(new Error("herdr agent list timed out")),
				timeoutMs,
			);
		});
		const result = await Promise.race([
			toolEnv.runCommand({ argv: ["herdr", "agent", "list"] }),
			timedOut,
		]);
		if (result.exitCode !== 0) {
			return {
				available: false,
				reason: `herdr agent list exited ${result.exitCode}`,
			};
		}
		const parsed = JSON.parse(result.stdout) as {
			result?: { agents?: unknown };
		};
		if (!Array.isArray(parsed.result?.agents)) {
			return {
				available: false,
				reason: "herdr agent list returned invalid JSON",
			};
		}
		const agents = parsed.result.agents.filter(
			(value): value is HerdrAgent =>
				typeof value === "object" && value !== null,
		);
		return {
			available: true,
			sessions: agents.flatMap((agent) => {
				const session = asRunning(agent);
				return session ? [session] : [];
			}),
			agents,
		};
	} catch (error) {
		return { available: false, reason: reason(error) };
	} finally {
		if (timer) clearTimeout(timer);
	}
}

export type CodexFailure = { home: string; reason: string };

export type CodexIndex = {
	names: Map<string, string>;
	homes: string[];
	failures: CodexFailure[];
};

function configuredCodexHome(
	toolEnv: ToolEnv,
	config: Config,
	failures: CodexFailure[],
): string | undefined {
	if (config.codex.home) return expandHome(config.codex.home, toolEnv.home);
	if (!config.codex.homeFile) return undefined;
	const homeFile = expandHome(config.codex.homeFile, toolEnv.home);
	try {
		const line = text(homeFile)
			.split("\n")
			.find((candidate) => candidate.trim());
		if (!line) {
			failures.push({ home: homeFile, reason: "codex.homeFile names no home" });
			return undefined;
		}
		return expandHome(line.trim(), toolEnv.home);
	} catch (error) {
		failures.push({
			home: homeFile,
			reason: `codex.homeFile could not be read: ${reason(error)}`,
		});
		return undefined;
	}
}

function codexHomes(
	toolEnv: ToolEnv,
	config: Config,
	failures: CodexFailure[],
): string[] {
	const homes = new Set<string>();
	const add = (path: string | undefined) => {
		if (!path) return;
		const expanded = expandHome(path, toolEnv.home);
		if (isAbsolute(expanded)) homes.add(expanded);
	};
	add(toolEnv.env.CODEX_HOME);
	add(configuredCodexHome(toolEnv, config, failures));
	try {
		for (const entry of readdirSync(toolEnv.home, { withFileTypes: true })) {
			if (!entry.isDirectory() || !entry.name.startsWith(".codex")) continue;
			const home = join(toolEnv.home, entry.name);
			if (existsSync(join(home, "session_index.jsonl"))) homes.add(home);
		}
	} catch {
		// Explicit Codex homes can still be read when the home directory cannot.
	}
	return [...homes];
}

/**
 * Codex thread names from every eligible home, with the last rename winning,
 * beside the index files read and the homes that could not be read.
 */
export function codexIndex(toolEnv: ToolEnv, config: Config): CodexIndex {
	const names = new Map<string, string>();
	const homes: string[] = [];
	const failures: CodexFailure[] = [];
	for (const home of codexHomes(toolEnv, config, failures)) {
		const file = join(home, "session_index.jsonl");
		let content: string;
		try {
			content = text(file);
		} catch (error) {
			// One unreadable home does not hide indexes from the other homes.
			failures.push({ home, reason: reason(error) });
			continue;
		}
		homes.push(file);
		for (const line of content.split("\n")) {
			try {
				const entry = JSON.parse(line) as Record<string, unknown>;
				if (
					typeof entry.id === "string" &&
					typeof entry.thread_name === "string"
				) {
					names.set(entry.id, entry.thread_name);
				}
			} catch {
				// Blank and partial trailing lines are normal for an active index.
			}
		}
	}
	return { names, homes, failures };
}

/** Codex thread names from every eligible home, with the last rename winning. */
export function codexThreadNames(
	toolEnv: ToolEnv,
	config: Config,
): Map<string, string> {
	return codexIndex(toolEnv, config).names;
}

/** Herdr's Codex agents as running sessions, named from the Codex index. */
export function codexAgents(
	herdr: HerdrResult,
	names: ReadonlyMap<string, string>,
): AdapterResult {
	if (!herdr.available) return { available: false, reason: herdr.reason };
	const sessions = (herdr.agents ?? [])
		.filter((agent) => agent.agent === "codex")
		.map((agent): Running => {
			const id = agent.agent_session?.value ?? "";
			return {
				name:
					names.get(id) ??
					(agent.name
						? `${agent.name} (Herdr label; session unnamed)`
						: `codex ${id.slice(0, 8)} (unnamed)`),
				cwd: agent.cwd ?? "",
				status: agent.agent_status ?? "?",
				harness: "codex",
			};
		});
	return { available: true, sessions };
}

function codexSessions(
	toolEnv: ToolEnv,
	config: Config,
	herdr: HerdrResult,
): AdapterResult {
	if (!herdr.available) return { available: false, reason: herdr.reason };
	return codexAgents(herdr, codexThreadNames(toolEnv, config));
}

const SHELLS = new Set([
	"sh",
	"bash",
	"zsh",
	"fish",
	"dash",
	"ksh",
	"mksh",
	"tcsh",
	"csh",
	"nu",
]);

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringOr(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

function label(record: Record<string, unknown>, key: string): string | null {
	const labels = record.labels;
	if (!isObject(labels)) return null;
	const value = labels[key];
	return typeof value === "string" && value !== "" ? value : null;
}

/** The program a terminal's foreground runs, by its title, else its argv[0]. */
function foregroundProgram(foreground: Record<string, unknown>): string | null {
	const argv = Array.isArray(foreground.argv) ? foreground.argv : [];
	const title = stringOr(foreground.name) ?? stringOr(argv[0]);
	if (title === null) return null;
	return title.replace(/^-/, "").split("/").pop() ?? null;
}

/** A flag that makes a shell run a command: `-c`, `-lc`, `--command=ls`. */
function isCommandFlag(arg: string): boolean {
	return /^-[^-]*c/.test(arg) || arg.startsWith("--command");
}

/**
 * Whether an argv is a shell alone or with flags: every argument after the
 * first begins with `-` and none runs a command. An argv that is not a
 * non-empty list of strings is not shown to be bare.
 */
function isBareShell(argv: unknown): boolean {
	if (!Array.isArray(argv) || argv.length === 0) return false;
	if (!argv.every((arg) => typeof arg === "string")) return false;
	return argv
		.slice(1)
		.every((arg: string) => arg.startsWith("-") && !isCommandFlag(arg));
}

/**
 * `finished` only for a finished state; a state that is neither live nor
 * finished, absent included, is `unknown`. A live terminal with no status
 * record holds `shell` only when its own program is a shell with no command
 * and no script, as core's root shell test has it; a shell that runs one may
 * be a wrapper around a harness, and holds `unknown`.
 */
function holdsOf(record: Record<string, unknown>): Holds {
	if (record.state === "finished") return "finished";
	if (record.state !== "live") return "unknown";
	if (isObject(record.status)) return "agent";
	const foreground = record.foreground;
	if (
		isObject(foreground) &&
		typeof record.pid === "number" &&
		foreground.pid === record.pid &&
		isBareShell(foreground.argv)
	) {
		const program = foregroundProgram(foreground);
		if (program !== null && SHELLS.has(program)) return "shell";
	}
	return "unknown";
}

function harnessOf(record: Record<string, unknown>): Running["harness"] | null {
	const status = record.status;
	if (!isObject(status)) return null;
	if (status.app === "claude-code") return "claude";
	if (status.app === "codex") return "codex";
	if (status.app === "antigravity") return "antigravity";
	return null;
}

/** Why a listed record cannot be read, or null when it can. */
function malformed(record: unknown): string | null {
	if (!isObject(record) || typeof record.address !== "string")
		return "a record has no address";
	if (record.labels !== undefined && !isObject(record.labels))
		return `terminal ${record.address} has labels that are not an object`;
	return null;
}

function failed(reason: string): CoreResult {
	return { available: false, reason, terminals: [] };
}

/**
 * Core's inventory, read with one `terminal.list` request (`all: true`, so
 * finished terminals are in it) to the socket that proved the host. Runs no
 * command. The registry annotates entries with `registryName` and decides
 * nothing.
 */
export async function coreInventory(
	toolEnv: ToolEnv,
	host: Extract<Host, { kind: "core" }>,
	registry: RegistryResult = claudeRegistry(toolEnv),
): Promise<CoreResult> {
	const request = toolEnv.coreRequest ?? coreRequest;
	let reply: CoreReply;
	try {
		reply = await request(host.socket, "terminal.list", { all: true });
	} catch (error) {
		return failed(`terminal.list failed: ${reason(error)}`);
	}
	if (!("result" in reply)) {
		const message = isObject(reply.error)
			? stringOr(reply.error.message)
			: null;
		return failed(
			`terminal.list failed: ${message ?? "core answered an error"}`,
		);
	}
	const list = isObject(reply.result) ? reply.result.terminals : undefined;
	if (!Array.isArray(list)) {
		return failed("terminal.list failed: the reply holds no terminal list");
	}
	for (const record of list) {
		const problem = malformed(record);
		if (problem) return failed(`terminal.list failed: ${problem}`);
	}
	const records = list as Record<string, unknown>[];
	// For parents only: an entry's own `holds` comes from its own record.
	const holds = new Map(
		records.map((record) => [record.address as string, holdsOf(record)]),
	);
	const byPid = new Map<number, string>();
	if (registry.available) {
		for (const { pid, name } of registry.sessions) {
			if (name !== null) byPid.set(pid, name);
		}
	}
	const terminals = records.flatMap((record): CoreTerminal[] => {
		const harness = harnessOf(record);
		const session = label(record, SESSION_LABEL);
		const live = record.state === "live";
		if (!(live && harness !== null) && session === null) return [];
		const status = isObject(record.status) ? record.status : null;
		const foreground = isObject(record.foreground) ? record.foreground : null;
		const title =
			harness === "antigravity" && session === null
				? stringOr(status?.title)
				: null;
		const parent = stringOr(record.parent);
		const pids = [record.pid, foreground?.pid].filter(
			(pid): pid is number => typeof pid === "number",
		);
		return [
			{
				address: record.address as string,
				name: stringOr(record.name),
				state: stringOr(record.state) ?? "?",
				agent: status !== null,
				holds: holdsOf(record),
				harness,
				session,
				...(title !== null && isSessionName(title) ? { title } : {}),
				item: label(record, ITEM_LABEL),
				workspace: label(record, WORKSPACE_LABEL),
				registryName:
					pids.map((pid) => byPid.get(pid)).find((name) => name) ?? null,
				parent,
				parentState: parent === null ? null : (holds.get(parent) ?? "absent"),
				cwd: stringOr(record.cwd),
				status: stringOr(status?.state),
				kind: stringOr(status?.kind),
				msg: stringOr(status?.msg),
				turn: record.turn ?? null,
				keep: typeof record.keep === "boolean" ? record.keep : null,
				outlivesParent:
					typeof record.die_with_parent === "boolean"
						? !record.die_with_parent
						: null,
			},
		];
	});
	return {
		available: true,
		reason: null,
		terminals,
		others: records.length - terminals.length,
	};
}

/**
 * The session a terminal is matched by: its label, else its title when that is
 * one of `titles`, the names a title may stand for (`titleNames`).
 */
export function terminalSession(
	{ session, title }: Pick<CoreTerminal, "session" | "title">,
	titles: ReadonlySet<string>,
): string | null {
	if (session !== null) return session;
	return title !== undefined && titles.has(title) ? title : null;
}

/** Sessions with those whose title is one of `titles` named by it. */
export function nameByTitle(
	running: readonly Running[],
	titles: ReadonlySet<string>,
): Running[] {
	return running.map((session) =>
		session.title !== undefined && titles.has(session.title)
			? { ...session, name: session.title }
			: session,
	);
}

/** Core's live terminals whose status record names one harness. */
function liveTerminals(
	core: CoreResult,
	of: Running["harness"],
): CoreTerminal[] {
	return core.terminals.filter(
		({ state, holds, harness }) =>
			state === "live" && holds === "agent" && harness === of,
	);
}

/**
 * Core's live terminals of one harness as running sessions, named by their
 * label. A label alone never makes one, and no Claude terminal does: the
 * registry already has Claude.
 */
export function coreSessions(
	core: CoreResult,
	of: Exclude<Running["harness"], "claude">,
): AdapterResult {
	if (!core.available) return { available: false, reason: core.reason };
	return {
		available: true,
		sessions: liveTerminals(core, of).map(
			({ address, session, title, cwd, status }) => ({
				name: session ?? `${of} ${address} (unnamed)`,
				cwd: cwd ?? "",
				status: status ?? "?",
				harness: of,
				...(title === undefined ? {} : { title }),
			}),
		),
	};
}

/**
 * Session names whose terminal shows neither an agent nor a confirmed end, by
 * session label: what reports no status may still run a harness.
 */
export function silentTerminals(core: CoreResult): Map<string, string> {
	const names = new Map<string, string>();
	for (const { session, holds, address } of core.terminals) {
		if (session !== null && holds === "unknown" && !names.has(session))
			names.set(session, address);
	}
	return names;
}

/**
 * What core's terminals say of listed names, where Codex is read through
 * herdr-core: `ended` names each session with a terminal under its label that
 * has finished or holds a shell, and none that holds `unknown` or `agent`;
 * `unnamedAgy` is the address of the first live Antigravity terminal that
 * neither its label nor its title names, which may run any of them.
 */
export type CoreEvidence =
	| { available: true; ended: ReadonlySet<string>; unnamedAgy?: string }
	| { available: false; reason: string };

/**
 * Core's evidence for `sessionView`, or undefined where Codex is not read
 * through core; `titles` as for `terminalSession`.
 */
export function coreEvidence(
	host: Host,
	core: CoreResult,
	titles: ReadonlySet<string>,
): CoreEvidence | undefined {
	if (!codexThroughCore(host)) return undefined;
	if (!core.available) return { available: false, reason: core.reason };
	const ended = new Set<string>();
	const open = new Set<string>();
	for (const { session, holds } of core.terminals) {
		if (session === null) continue;
		if (holds === "finished" || holds === "shell") ended.add(session);
		else open.add(session);
	}
	for (const session of open) ended.delete(session);
	const unnamed = liveTerminals(core, "antigravity").find(
		(terminal) => terminalSession(terminal, titles) === null,
	);
	return {
		available: true,
		ended,
		...(unnamed ? { unnamedAgy: unnamed.address } : {}),
	};
}

/** Core's availability for a host that is not core, or a failed proof. */
export function coreOutside(host: Host): CoreResult {
	return failed(host.kind === "none" && host.reason ? host.reason : NOT_CORE);
}

/** Whether Codex is read through herdr-core: on core, and after a failed proof. */
export function codexThroughCore(host: Host): boolean {
	return host.kind === "core" || (host.kind === "none" && host.reason !== null);
}

/**
 * Collect running sessions and the availability of every source, for the
 * given host or the one detected. Claude comes from the registry on every
 * host. Codex comes from Herdr on the TUI and from core's inventory on core;
 * after a failed proof it is unavailable with core's reason. Antigravity
 * comes from core's inventory only. Herdr is read only on the TUI.
 */
export async function runningSessions(
	toolEnv: ToolEnv,
	config: Config,
	given?: Host,
): Promise<RunningSessionsResult> {
	const host = given ?? (await detectHost(toolEnv));
	const registry = claudeRegistry(toolEnv);
	const claude = namedSessions(registry);
	const herdr = await herdrSessions(toolEnv, undefined, host);
	const core =
		host.kind === "core"
			? await coreInventory(toolEnv, host, registry)
			: coreOutside(host);
	const codex = codexThroughCore(host)
		? coreSessions(core, "codex")
		: codexSessions(toolEnv, config, herdr);
	const antigravity = coreSessions(core, "antigravity");
	return {
		sessions: [
			...(claude.available ? claude.sessions : []),
			...(codex.available ? codex.sessions : []),
			...(antigravity.available ? antigravity.sessions : []),
		],
		claude,
		herdr,
		codex,
		core,
		host,
	};
}
