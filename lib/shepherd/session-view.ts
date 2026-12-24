import {
	type AdapterResult,
	type CoreEvidence,
	NOT_CORE,
	type Running,
} from "./sessions";
import {
	type ListedSession,
	mayBeAgy,
	type UncheckedSession,
} from "./status-parse";
import { ownsDirectory } from "./tree";

export type Drift = {
	code: "session-unrecorded" | "session-gone" | "session-harness-missing";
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
	 * unchecked with core's reason, one whose line names no harness with its
	 * own; available, a listed name that is not running and has no silent
	 * terminal, Claude aside, is gone only when it is `ended`, and unless it is
	 * a Codex one only while no `unnamedAgy` may run it.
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

/** Why an active listed session whose line names no harness is unchecked. */
const NO_HARNESS = "its line names no harness";

/** Why an ended terminal does not show the end of a session agy may run. */
function doubtReason(address: string): string {
	return `its terminal has ended, but unnamed agy terminal ${address} may run it`;
}

/** Any terminal address, in a pattern. */
const ADDRESS = "\\S+";

const OWN_REASONS = [
	silentReason(ADDRESS),
	doubtReason(ADDRESS),
	NO_CORE_TERMINAL,
	NO_HARNESS,
	NOT_CORE,
].map((reason) => new RegExp(`^${reason}$`));

/**
 * Whether an unchecked reason prints on the session's own line: it is that
 * session's evidence or its line's fault, or `NOT_CORE`, which only a listed
 * Antigravity session gives and the footer does not.
 */
export function isOwnReason(reason: string): boolean {
	return OWN_REASONS.some((own) => own.test(reason));
}

/** The harness a listed session's line names, null when it names none. */
function harnessOf(session: ListedSession): Running["harness"] | null {
	if (session.noHarness) return null;
	if (session.antigravity) return "antigravity";
	return session.codex ? "codex" : "claude";
}

/** Classify one workspace's listed and running sessions and name any drift. */
export function sessionView(input: SessionViewInput): SessionView {
	const { listed, running, sources, workspace, writer, updatedName } = input;
	const owns = (cwd: string) =>
		ownsDirectory(workspace.dir, workspace.hasChildren, cwd);
	const prefixed = (name: string) => name.startsWith(`${workspace.prefix}-`);
	// A session named by its title counts only toward a line agy may stand on.
	const given = running.filter(({ name, title }) => name !== title);
	const givenNames = new Set(given.map(({ name }) => name));
	const allNames = new Set(running.map(({ name }) => name));
	const isRunning = (session: ListedSession) =>
		(mayBeAgy(session) ? allNames : givenNames).has(session.name);
	const active = listed.filter(({ retired }) => !retired);
	const unread = (harness: Running["harness"]): string | undefined => {
		const source = sources[harness];
		return source?.available ? undefined : (source?.reason ?? NOT_READ);
	};
	const unavailable = (session: ListedSession): string | undefined => {
		if (session.subagent) return "subagent";
		const live = isRunning(session);
		if (live && mayBeAgy(session)) return undefined;
		const harness = harnessOf(session);
		const problem = harness === null ? undefined : unread(harness);
		if (problem !== undefined) return problem;
		if (live) return undefined;
		const terminal = input.silentTerminals?.get(session.name);
		if (terminal !== undefined) return silentReason(terminal);
		const core = input.core;
		if (harness === null) {
			if (
				!core?.available ||
				!core.ended.has(session.name) ||
				unread("claude") !== undefined
			)
				return NO_HARNESS;
		} else {
			if (core === undefined) return undefined;
			if (!core.available) return core.reason;
			if (harness === "claude") return undefined;
			if (!core.ended.has(session.name)) return NO_CORE_TERMINAL;
			if (harness === "codex") return undefined;
		}
		return core.unnamedAgy === undefined
			? undefined
			: doubtReason(core.unnamedAgy);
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
			.filter((session) => prefixed(session.name) && !isRunning(session))
			.map(
				({ name, line }): Drift => ({
					code: "session-gone",
					name,
					line,
					message: `${name} is listed live (CURRENT.md:${line}) but not running; running Shepherd: ${shepherdNames}`,
				}),
			),
		...active
			.filter(
				(session) =>
					session.noHarness &&
					prefixed(session.name) &&
					unavailable(session) !== undefined &&
					!input.silentTerminals?.has(session.name),
			)
			.map(
				({ name, line }): Drift => ({
					code: "session-harness-missing",
					name,
					line,
					message: `${name} (CURRENT.md:${line}): its first field after the name does not read as one harness, so its end cannot be judged; write claude, codex or agy first, then a comma`,
				}),
			),
	];
	return {
		shepherds,
		ok: checked.filter(isRunning).map(({ name }) => name),
		gone: checked.filter((session) => !isRunning(session)),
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
			const found = given.find(({ name }) => name === session.name);
			return found ? [found] : [];
		}),
		unlisted: running.filter(
			(session) =>
				!scope.listedNames.has(session.name) && scope.owner(session.cwd),
		),
		drift,
	};
}
