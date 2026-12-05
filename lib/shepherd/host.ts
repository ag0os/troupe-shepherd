import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type CoreReply, coreRequest } from "./core-socket";
import type { ToolEnv } from "./sessions";

/**
 * The terminal host this process runs in. `mismatch` is true whenever both
 * hosts' variables are present (`HERDR_ENV=1` and `HC_TERMINAL_ID`), whatever
 * the answer. A `none` reason is null when no core terminal was named.
 */
export type Host =
	| { kind: "tui"; pane: string | null; mismatch: boolean }
	| { kind: "core"; terminal: string; socket: string; mismatch: boolean }
	| { kind: "none"; reason: string | null; mismatch: boolean };

/** What the variables alone can say: never core, which needs the proof. */
export type EnvHost =
	| Extract<Host, { kind: "tui" | "none" }>
	| { kind: "needs-proof"; terminal: string; mismatch: boolean };

const MAX_ANCESTOR_STEPS = 64;
/** What one step of the ancestor walk may take before the walk gives up, by default. */
export const PARENT_PID_TIMEOUT_MS = 2000;

type Env = ToolEnv["env"];

function value(env: Env, name: string): string | null {
	return env[name] || null;
}

/**
 * The rule's variable clauses: `TERM_PROGRAM=herdr` with `HERDR_ENV=1` is the
 * TUI; else a set `HC_TERMINAL_ID` needs the proof; else none.
 */
export function hostFromEnv(env: Env): EnvHost {
	const terminal = value(env, "HC_TERMINAL_ID");
	const herdr = env.HERDR_ENV === "1";
	const mismatch = herdr && terminal !== null;
	if (herdr && env.TERM_PROGRAM === "herdr")
		return { kind: "tui", pane: value(env, "HERDR_PANE_ID"), mismatch };
	if (terminal !== null) return { kind: "needs-proof", terminal, mismatch };
	return { kind: "none", reason: null, mismatch };
}

/**
 * Which host this process runs in. Core only when the named terminal's record,
 * read over the core's socket, is live and its pid is this process or one of
 * its ancestors. Never runs `hc`, never throws. `stepMs` is what one step of
 * the ancestor walk may take.
 */
export async function detectHost(
	toolEnv: ToolEnv,
	stepMs = PARENT_PID_TIMEOUT_MS,
): Promise<Host> {
	const fromEnv = hostFromEnv(toolEnv.env);
	if (fromEnv.kind !== "needs-proof") return fromEnv;
	const { terminal, mismatch } = fromEnv;
	const none = (reason: string): Host => ({ kind: "none", reason, mismatch });

	const found = await readRecord(toolEnv, terminal);
	if (!found) return none("no core socket answered");
	const record = recordOf(found.reply);
	if (!record) return none(`terminal ${terminal} not found`);
	if (record.state !== "live") return none(`terminal ${terminal} has finished`);
	const outside = `this process does not run inside terminal ${terminal}`;
	if (typeof record.pid !== "number") return none(outside);
	const failure = await ancestorWalk(toolEnv, record.pid, outside, stepMs);
	if (failure) return none(failure);
	return { kind: "core", terminal, socket: found.socket, mismatch };
}

/** The first line of the session's `core.lock`, or null. */
function lockSocket(toolEnv: ToolEnv): string | null {
	const env = toolEnv.env;
	const state =
		value(env, "XDG_STATE_HOME") ?? join(toolEnv.home, ".local", "state");
	const session = value(env, "HC_SESSION") ?? "default";
	try {
		const text = readFileSync(
			join(state, "herdr-core", session, "core.lock"),
			"utf8",
		);
		return text.split("\n", 1)[0]?.trim() || null;
	} catch {
		return null;
	}
}

/** `terminal.get` from the first socket that answers, in the lookup order. */
async function readRecord(
	toolEnv: ToolEnv,
	terminal: string,
): Promise<{ socket: string; reply: CoreReply } | null> {
	const request = toolEnv.coreRequest ?? coreRequest;
	const candidates = [
		() => value(toolEnv.env, "HC_TERMINAL_SOCKET"),
		() => value(toolEnv.env, "HC_SOCKET"),
		() => lockSocket(toolEnv),
	];
	for (const candidate of candidates) {
		const socket = candidate();
		if (!socket) continue;
		try {
			return {
				socket,
				reply: await request(socket, "terminal.get", { terminal }),
			};
		} catch {}
	}
	return null;
}

type TerminalRecord = { state?: unknown; pid?: unknown };

function isObject(x: unknown): x is Record<string, unknown> {
	return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** The record in a reply, as `result.terminal` or as `result`; null for an error. */
function recordOf(reply: CoreReply): TerminalRecord | null {
	if (!("result" in reply) || !isObject(reply.result)) return null;
	if (isObject(reply.result.terminal)) return reply.result.terminal;
	return "state" in reply.result ? reply.result : null;
}

/** `ps -o ppid= -p <pid>` through the ToolEnv's command runner. */
export async function psParentPid(
	runCommand: ToolEnv["runCommand"],
	pid: number,
): Promise<number> {
	const result = await runCommand({
		argv: ["ps", "-o", "ppid=", "-p", String(pid)],
	});
	if (result.exitCode !== 0)
		throw new Error(result.stderr.trim() || `ps exited ${result.exitCode}`);
	const text = result.stdout.trim();
	if (!/^\d+$/.test(text)) throw new Error("no parent pid in ps output");
	return Number(text);
}

/** Null when `target` is this process or an ancestor; otherwise the reason. */
async function ancestorWalk(
	toolEnv: ToolEnv,
	target: number,
	outside: string,
	stepMs: number,
): Promise<string | null> {
	const parentPid =
		toolEnv.parentPid ??
		((pid: number) => psParentPid(toolEnv.runCommand, pid));
	let pid = process.pid;
	for (let steps = 0; ; steps++) {
		if (pid === target) return null;
		if (pid <= 1) return outside;
		if (steps === MAX_ANCESTOR_STEPS)
			return `the ancestor walk passed ${MAX_ANCESTOR_STEPS} steps`;
		try {
			pid = await withinStepTime(parentPid(pid), pid, stepMs);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return `the ancestor walk failed: ${message}`;
		}
	}
}

/**
 * A hung `ps` must not hold the walk: the step's answer, or an error after
 * `stepMs`. A hung `ps` is not stopped here; the runner ends it when the run ends.
 */
function withinStepTime(
	step: Promise<number>,
	pid: number,
	stepMs: number,
): Promise<number> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(new Error(`no parent pid for ${pid} within ${stepMs} ms`)),
			stepMs,
		);
	});
	return Promise.race([step, late]).finally(() => clearTimeout(timer));
}
