import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { basename, join } from "node:path";
import type { AgentMode, Backend } from "troupe";
import { agyFlags } from "./agy-flags";
import { parseCheckpoint } from "./checkpoint";
import { updatedName } from "./query-items";
import { listedSessions } from "./status-parse";

export type LaunchKind = "new" | "resume";

export type SessionNameOptions = {
	backend: Backend;
	passthrough: readonly string[];
	mode: AgentMode;
	cwd: string;
	requestedName?: string;
	sessionPrefix?: string;
	now: Date;
	hasChildren: boolean;
	/** Names Claude's default and Codex's suggested name avoid. */
	takenNames: ReadonlySet<string>;
	/** Reads the names of live sessions, which an agy launch may not take. */
	runningNames: () => ReadonlySet<string>;
	/** Reads the names in the record, which agy's suggested name also avoids. */
	recordedNames: () => readonly string[];
};

export type SessionNameResult = {
	kind: LaunchKind;
	sessionName?: string;
	headerLines: string[];
	error?: string;
};

const SESSION_NAME = /^[A-Za-z][A-Za-z0-9]*(-[A-Za-z0-9]+)+$/;
const CLAUDE_RESUME = new Set([
	"--resume",
	"-r",
	"--continue",
	"-c",
	"--from-pr",
	"--teleport",
]);
/** What Go's flag parser reads as false. */
const GO_FALSE = new Set(["0", "f", "F", "false", "FALSE", "False"]);

/** Backend options before the passthrough's own `--`. */
export function backendOptions(
	passthrough: readonly string[],
): readonly string[] {
	const end = passthrough.indexOf("--");
	return end === -1 ? passthrough : passthrough.slice(0, end);
}

function isClaudeResume(token: string): boolean {
	if (CLAUDE_RESUME.has(token)) return true;
	return ["--resume=", "--continue=", "--from-pr=", "--teleport="].some(
		(prefix) => token.startsWith(prefix),
	);
}

/** Classify a launch from the backend options in its verbatim passthrough. */
export function launchKind(
	backend: Backend,
	passthrough: readonly string[],
): LaunchKind {
	if (backend === "antigravity") {
		const flags = agyFlags(passthrough);
		const last = flags.findLast(({ name }) => ["continue", "c"].includes(name));
		const continues = last !== undefined && !GO_FALSE.has(last.value ?? "");
		return continues ||
			flags.some(({ name }) => ["conversation", "resume", "r"].includes(name))
			? "resume"
			: "new";
	}
	const options = backendOptions(passthrough);
	if (backend === "codex") {
		return options.includes("resume") || options.includes("fork")
			? "resume"
			: "new";
	}
	return options.some(isClaudeResume) ? "resume" : "new";
}

function claudePassthroughName(
	passthrough: readonly string[],
): string | undefined {
	const options = backendOptions(passthrough);
	for (let index = 0; index < options.length; index++) {
		const token = options[index] ?? "";
		if (token === "-n" || token === "--name") return options[index + 1];
		if (token.startsWith("--name=")) return token.slice("--name=".length);
	}
	return undefined;
}

function twoDigits(value: number): string {
	return String(value).padStart(2, "0");
}

/** The prefix of the conventional session name for a launch directory. */
export function sessionPrefixFor(
	cwd: string,
	sessionPrefix: string | undefined,
	hasChildren: boolean,
): string {
	let prefix =
		sessionPrefix ??
		basename(cwd)
			.replace(/[^A-Za-z0-9]+/g, "-")
			.replace(/^-|-$/g, "");
	if (!prefix) prefix = "ws";
	if (!/^[A-Za-z]/.test(prefix)) prefix = `ws-${prefix}`;
	if (/shepherd/i.test(prefix)) prefix = hasChildren ? "root" : "ws";
	return prefix;
}

/** The unsuffixed conventional name for a launch directory and local date. */
export function defaultSessionName(
	cwd: string,
	now: Date,
	sessionPrefix: string | undefined,
	hasChildren: boolean,
): string {
	const prefix = sessionPrefixFor(cwd, sessionPrefix, hasChildren);
	return `${prefix}-${twoDigits(now.getMonth() + 1)}${twoDigits(now.getDate())}`;
}

/** The largest file an agy launch reads for names. */
const FILE_LIMIT = 1024 * 1024;

/**
 * The longest line it takes the `Updated:` name from. The pattern that reads it
 * takes time cubed in a long run of spaces.
 */
const LINE_LIMIT = 500;

/**
 * The text of a regular file of at most FILE_LIMIT bytes, else none. Opened
 * without following a symlink or waiting for a FIFO's writer.
 */
export function smallFile(path: string): string {
	let fd: number | undefined;
	try {
		fd = openSync(
			path,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		const stat = fstatSync(fd);
		if (!stat.isFile() || stat.size > FILE_LIMIT) return "";
		const bytes = Buffer.alloc(stat.size);
		return bytes.toString("utf8", 0, readSync(fd, bytes));
	} catch {
		return "";
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

/**
 * The session names a workspace's record holds: CURRENT's Live sessions,
 * retired ones too, its `Updated:` line and the checkpoint's writer. A file
 * that is missing, too large, not a regular one or not readable adds none, and
 * neither does an `Updated:` line over LINE_LIMIT characters.
 */
export function recordedNames(state: string): string[] {
	const text = smallFile(join(state, "CURRENT.md"));
	const read = parseCheckpoint(smallFile(join(state, "checkpoint.json")));
	// Only `Updated:` lines go: any other may open or close a fence or a section.
	const short = text
		.split("\n")
		.filter(
			(line) => line.length <= LINE_LIMIT || !line.startsWith("Updated:"),
		);
	return [
		...listedSessions(text).map(({ name }) => name),
		updatedName(short.join("\n")),
		read.status === "ok" ? read.checkpoint.session : undefined,
	].filter((name) => typeof name === "string");
}

function availableName(
	base: string,
	taken: ReadonlySet<string>,
	now: Date,
): string {
	if (!taken.has(base)) return base;
	for (let code = "b".charCodeAt(0); code <= "z".charCodeAt(0); code++) {
		const candidate = `${base}${String.fromCharCode(code)}`;
		if (!taken.has(candidate)) return candidate;
	}
	return `${base}-${twoDigits(now.getHours())}${twoDigits(now.getMinutes())}`;
}

/** The default name, suffixed when it is taken; the last suffix is unchecked. */
function freeName(options: SessionNameOptions): string {
	const base = defaultSessionName(
		options.cwd,
		options.now,
		options.sessionPrefix,
		options.hasChildren,
	);
	return availableName(base, options.takenNames, options.now);
}

function validateRequestedName(name: string): string | undefined {
	if (!SESSION_NAME.test(name)) {
		return "session name must start with a letter and contain at least one hyphen-separated letters-or-digits segment";
	}
	if (/shepherd/i.test(name)) {
		return 'session name must not contain "shepherd"';
	}
	return undefined;
}

/**
 * An agy session's name is its header line and nothing else: agy has no flag
 * for one, and the framework takes `sessionName` for Claude only. A resumed
 * conversation keeps its first header, so no name given then would reach it.
 */
function agyNaming(
	options: SessionNameOptions,
	kind: LaunchKind,
): SessionNameResult {
	const { requestedName: name } = options;
	const refuse = (error: string) => ({ kind, headerLines: [], error });
	const named = agyFlags(options.passthrough).some(({ name }) =>
		["name", "n"].includes(name),
	);
	if (kind === "resume")
		return name !== undefined || named
			? refuse(
					"a resumed agy session keeps the name it was launched with; resume it without a name",
				)
			: { kind, headerLines: [] };
	if (named)
		return refuse(
			"agy takes no session name after --; give it to the launcher as -n <name> before --",
		);
	if (name === undefined) {
		if (options.mode !== "interactive") return { kind, headerLines: [] };
		const takenNames = new Set([
			...options.runningNames(),
			...options.recordedNames(),
		]);
		const free = freeName({ ...options, takenNames });
		const suggestion = takenNames.has(free)
			? "; no free name to suggest"
			: `, suggested ${free}`;
		return {
			kind,
			headerLines: [
				`- Session name: not set (ask the user for your name before you certify the record${suggestion})`,
			],
		};
	}
	const error = validateRequestedName(name);
	if (error) return refuse(error);
	if (options.runningNames().has(name))
		return refuse(
			`session name ${name} is already running; choose another or end that session first`,
		);
	return {
		kind,
		headerLines: [
			`- Session name: ${name} (set by the launcher). Pass \`--session ${name}\` to \`shepherd tool checkpoint --apply\`. Never take your name from the record, a label or a title.`,
		],
	};
}

/** Resolve the launch name, the matching prompt header line, or a usage error. */
export function sessionNameFor(options: SessionNameOptions): SessionNameResult {
	const kind = launchKind(options.backend, options.passthrough);
	const passthroughName =
		options.backend === "claude"
			? claudePassthroughName(options.passthrough)
			: undefined;
	if (options.backend === "antigravity") return agyNaming(options, kind);

	if (
		kind === "resume" &&
		(options.requestedName || passthroughName !== undefined)
	) {
		return {
			kind,
			headerLines: [],
			error:
				"a resumed session keeps its name; rename it from inside the session",
		};
	}
	if (options.backend === "codex" && options.requestedName) {
		return {
			kind,
			headerLines: [],
			error:
				"Codex takes no session name at launch; start the session and name it with its rename dialog",
		};
	}
	if (options.requestedName && passthroughName !== undefined) {
		return {
			kind,
			headerLines: [],
			error: "session name given twice: --name and a name after --",
		};
	}
	if (options.requestedName) {
		const error = validateRequestedName(options.requestedName);
		if (error) return { kind, headerLines: [], error };
	}

	if (options.mode !== "interactive" || kind !== "new") {
		return { kind, headerLines: [] };
	}

	if (options.requestedName) {
		return {
			kind,
			sessionName: options.requestedName,
			headerLines: [
				`- Session name: ${options.requestedName} (set by the launcher: use it as it stands in CURRENT.md and in messages, do not rename yourself)`,
			],
		};
	}
	if (passthroughName !== undefined) {
		return {
			kind,
			headerLines: [
				`- Session name: ${passthroughName} (given at launch: use it as it stands in CURRENT.md and in messages, do not rename yourself)`,
			],
		};
	}

	const name = freeName(options);
	if (options.backend === "codex") {
		return {
			kind,
			headerLines: [
				`- Session name: not set (Codex takes no name at launch: name it with its rename dialog, suggested ${name}, then record the name the host reports)`,
			],
		};
	}
	return {
		kind,
		sessionName: name,
		headerLines: [
			`- Session name: ${name} (set by the launcher: use it as it stands in CURRENT.md and in messages, do not rename yourself)`,
		],
	};
}
