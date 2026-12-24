import {
	type AdapterResult,
	type CoreEvidence,
	NOT_CORE,
	type Running,
} from "./sessions";
import type { ListedSession, UncheckedSession } from "./status-parse";
import { ownsDirectory } from "./tree";

export type Drift = {
	code: "session-unrecorded" | "session-gone";
	name: string;
	line?: number;
	message: string;
};

type Source = Pick<AdapterResult, "available"> & { reason?: string };

export type SessionViewInput = {
	listed: readonly ListedSession[];
	running: readonly Running[];
	/** The sources read; a harness left out is unchecked. */
	sources: Partial<Record<Running["harness"], Source>>;
	workspace: { dir: string; hasChildren: boolean; prefix: string };
	writer: string | null;
	updatedName: string | null;
	/**
	 * Who counts as listed and which directories this workspace answers for
	 * when finding unlisted sessions; status passes the whole tree's view.
	 */
	unlistedScope?: {
		listedNames: ReadonlySet<string>;
		owner: (cwd: string) => boolean;
	};
	/**
	 * Session names whose labelled terminal shows no status and no confirmed
	 * end, each with its terminal's address: a listed one is unchecked
	 * unless running.
	 */
	silentTerminals?: ReadonlyMap<string, string>;
	/**
	 * Given where Codex is read through herdr-core. Unavailable, a listed name
	 * that is not running, not a subagent, and whose own source is available is
	 * unchecked with core's reason; available, a listed Codex or Antigravity
	 * name that is not running and has no silent terminal is gone only when it
	 * is `ended`.
	 */
	core?: CoreEvidence;
};

export type SessionView = {
	shepherds: Running[];
	ok: string[];
	gone: ListedSession[];
	unchecked: UncheckedSession[];
	retiredButRunning: Running[];
	unlisted: Running[];
	drift: Drift[];
};

const NOT_READ = "source not read here";

/** Why a listed session is unchecked when its terminal reports nothing. */
function silentReason(address: string): string {
	return `its terminal ${address} reports no status`;
}

/** Why a listed Codex or Antigravity session that core shows no end of is unchecked. */
export const NO_CORE_TERMINAL = "no terminal of this core shows it running";

/** Whether an unchecked reason is a silent terminal's. */
function isSilentReason(reason: string): boolean {
	return /^its terminal \S+ reports no status$/.test(reason);
}

/**
 * Whether an unchecked reason prints on the session's own line: it is that
 * session's evidence, or `NOT_CORE`, which only a listed Antigravity session
 * gives and the footer does not.
 */
export function isOwnReason(reason: string): boolean {
	return (
		isSilentReason(reason) || reason === NO_CORE_TERMINAL || reason === NOT_CORE
	);
}

function harnessOf(session: ListedSession): Running["harness"] {
	if (session.antigravity) return "antigravity";
	return session.codex ? "codex" : "claude";
}

/** Classify one workspace's listed and running sessions and name any drift. */
export function sessionView(input: SessionViewInput): SessionView {
	const { listed, running, sources, workspace, writer, updatedName } = input;
	const owns = (cwd: string) =>
		ownsDirectory(workspace.dir, workspace.hasChildren, cwd);
	const prefixed = (name: string) => name.startsWith(`${workspace.prefix}-`);
	const runningNames = new Set(running.map(({ name }) => name));
	const active = listed.filter(({ retired }) => !retired);
	const unavailable = (session: ListedSession): string | undefined => {
		if (session.subagent) return "subagent";
		const harness = harnessOf(session);
		if (harness === "antigravity" && runningNames.has(session.name))
			return undefined;
		const source = sources[harness];
		if (!source) return NOT_READ;
		if (!source.available) return source.reason ?? NOT_READ;
		if (runningNames.has(session.name)) return undefined;
		const terminal = input.silentTerminals?.get(session.name);
		if (terminal !== undefined) return silentReason(terminal);
		const core = input.core;
		if (core === undefined) return undefined;
		if (!core.available) return core.reason;
		return harness !== "claude" && !core.ended.has(session.name)
			? NO_CORE_TERMINAL
			: undefined;
	};
	const checked = active.filter((session) => !unavailable(session));
	const shepherds = running.filter(
		(session) =>
			!session.derived && owns(session.cwd) && prefixed(session.name),
	);
	const listedNames = new Set(listed.map(({ name }) => name));
	const scope = input.unlistedScope ?? { listedNames, owner: owns };
	const listedLive = [...new Set(active.map(({ name }) => name))];
	const shepherdNames = shepherds.map(({ name }) => name).join(", ") || "none";
	const drift: Drift[] = [
		...shepherds
			.filter(
				({ name }) =>
					name !== writer && name !== updatedName && !listedNames.has(name),
			)
			.map(
				({ name }): Drift => ({
					code: "session-unrecorded",
					name,
					message: `${name} is running here but the record names ${writer ?? "no writer"} (checkpoint), ${updatedName ?? "no name"} (Updated:) and lists ${listedLive.join(", ") || "nobody"} (Live sessions)`,
				}),
			),
		...checked
			.filter(({ name }) => prefixed(name) && !runningNames.has(name))
			.map(
				({ name, line }): Drift => ({
					code: "session-gone",
					name,
					line,
					message: `${name} is listed live (CURRENT.md:${line}) but not running; running Shepherd: ${shepherdNames}`,
				}),
			),
	];
	return {
		shepherds,
		ok: checked
			.filter(({ name }) => runningNames.has(name))
			.map(({ name }) => name),
		gone: checked.filter(({ name }) => !runningNames.has(name)),
		unchecked: active.flatMap((session) => {
			const reason = unavailable(session);
			return reason ? [{ ...session, reason }] : [];
		}),
		retiredButRunning: listed.flatMap((session) => {
			if (
				!session.retired ||
				active.some((candidate) => candidate.name === session.name)
			)
				return [];
			const found = running.find(({ name }) => name === session.name);
			return found ? [found] : [];
		}),
		unlisted: running.filter(
			(session) =>
				!scope.listedNames.has(session.name) && scope.owner(session.cwd),
		),
		drift,
	};
}
