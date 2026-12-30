import { type Checkpoint, isConversationId } from "./checkpoint";
import type { Config } from "./config";
import { sessionPrefixFor } from "./session-name";
import {
	claudeRegistry,
	codexIndex,
	type Running,
	type ToolEnv,
} from "./sessions";
import { ownsDirectory, type Workspace } from "./tree";

/** The session that ran a tool command, as its harness reports it. */
export type Caller = {
	harness: Running["harness"] | null;
	id: string | null;
	name: string | null;
	role: "shepherd" | "other" | "none";
	reason?: string;
};

const AMBIGUOUS_CALLER =
	"both CLAUDE_PID and CODEX_THREAD_ID are set; pass --session";

const AGY_UNNAMED = "agy sessions state their name with --session";

/** The variables each harness gives its shell to say which session it is. */
const SESSION_VARIABLES: Record<Running["harness"], readonly string[]> = {
	claude: ["CLAUDE_PID", "CLAUDE_CODE_SESSION_ID"],
	codex: ["CODEX_THREAD_ID"],
	// In a subagent the root is the parent's conversation, so it comes first.
	antigravity: [
		"ANTIGRAVITY_ROOT_CONVERSATION_ID",
		"ANTIGRAVITY_CONVERSATION_ID",
	],
};

/**
 * Blanks for the session variables a launch on `backend` would hand down from
 * another harness, so the new session is not taken for the one it was started
 * from. Only those that are set. Between Claude and Codex none is blanked.
 */
export function blankedVariables(
	backend: Running["harness"],
	env: ToolEnv["env"],
): Record<string, string> {
	const foreign =
		backend === "antigravity"
			? [...SESSION_VARIABLES.claude, ...SESSION_VARIABLES.codex]
			: SESSION_VARIABLES.antigravity;
	return Object.fromEntries(
		foreign.filter((name) => env[name]).map((name) => [name, ""]),
	);
}

/**
 * The caller when agy's variables are set, else undefined. A program started
 * from an agy shell inherits them, so beside another harness's they do not say
 * which session is calling: the caller is then nobody, whether or not the
 * other session can be found. A blank variable is not set.
 */
function agyCaller({ env }: ToolEnv): Caller | undefined {
	const set = (name: string) => Boolean(env[name]?.trim());
	const variable = SESSION_VARIABLES.antigravity.find(set);
	const id = variable && env[variable];
	if (!id) return undefined;
	const others = [
		...(SESSION_VARIABLES.claude.some(set) ? ["Claude"] : []),
		...(SESSION_VARIABLES.codex.some(set) ? ["Codex"] : []),
	];
	if (others.length > 0)
		return {
			harness: null,
			id: null,
			name: null,
			role: "none",
			reason: `session variables of ${others.join(", ")} and Antigravity are set; pass --session`,
		};
	return {
		harness: "antigravity",
		id,
		name: null,
		role: "other",
		reason: AGY_UNNAMED,
	};
}

/**
 * An agy conversation id for a line of text, cut to `length`. It comes from the
 * environment as it is, so a value that is no id is not printed: a newline in
 * it would start a line of its own.
 */
export function shownConversation(id: string | null, length?: number): string {
	return isConversationId(id) ? id.slice(0, length) : "(unreadable id)";
}

/** Whether the caller is the agy conversation that wrote the last checkpoint. */
export function isLastWriter(caller: Caller, last?: Checkpoint): boolean {
	return (
		caller.harness === "antigravity" &&
		caller.id !== null &&
		caller.id === last?.agyConversation
	);
}

type ClaudeCaller = {
	id: string;
	name: string | null;
	cwd: string | null;
	reason?: string;
};

/** The registry entry of the Claude session whose shell ran this command. */
function claudeCaller(toolEnv: ToolEnv): ClaudeCaller | undefined {
	const pid = toolEnv.env.CLAUDE_PID;
	const id = toolEnv.env.CLAUDE_CODE_SESSION_ID;
	if (!pid || !/^\d+$/.test(pid) || !id) return undefined;
	const registry = claudeRegistry(toolEnv);
	const entry = registry.available
		? registry.sessions.find(
				({ file, sessionId }) => file === `${pid}.json` && sessionId === id,
			)
		: undefined;
	if (!entry) return undefined;
	const { name, cwd, nameSource } = entry;
	if (!name)
		return { id, name: null, cwd, reason: "Claude session has no name" };
	if (nameSource === "derived")
		return {
			id,
			name: null,
			cwd,
			reason: "name derived by Claude Code; name the session",
		};
	return { id, name, cwd };
}

/**
 * The calling session: Antigravity by its conversation id, named only when that
 * conversation wrote the `last` checkpoint, by the name it gave then; else
 * Claude through its registry entry for CLAUDE_PID, else Codex through
 * CODEX_THREAD_ID and its index, else none. Its role is "shepherd" when its
 * name carries the workspace prefix and, for Claude, its registry directory is
 * the workspace's.
 */
export function callerSession(
	toolEnv: ToolEnv,
	workspace: Pick<Workspace, "dir">,
	config: Config,
	hasChildren: boolean,
	last?: Checkpoint,
): Caller {
	const prefixed = (name: string | null) =>
		name?.startsWith(
			`${sessionPrefixFor(workspace.dir, config.sessionPrefix, hasChildren)}-`,
		) === true;
	const agy = agyCaller(toolEnv);
	if (agy) {
		const name = isLastWriter(agy, last) && last?.session?.trim();
		if (!name) return agy;
		const { harness, id } = agy;
		return { harness, id, name, role: prefixed(name) ? "shepherd" : "other" };
	}
	const claude = claudeCaller(toolEnv);
	const thread = toolEnv.env.CODEX_THREAD_ID || undefined;
	if (claude && thread)
		return {
			harness: null,
			id: null,
			name: null,
			role: "none",
			reason: AMBIGUOUS_CALLER,
		};
	if (claude) {
		const { id, name, cwd, reason } = claude;
		return {
			harness: "claude",
			id,
			name,
			role:
				prefixed(name) &&
				cwd !== null &&
				ownsDirectory(workspace.dir, hasChildren, cwd)
					? "shepherd"
					: "other",
			...(reason === undefined ? {} : { reason }),
		};
	}
	if (thread) {
		const name = codexIndex(toolEnv, config).names.get(thread) ?? null;
		return {
			harness: "codex",
			id: thread,
			name,
			role: prefixed(name) ? "shepherd" : "other",
			...(name === null
				? { reason: "Codex thread has no name; use the rename dialog" }
				: {}),
		};
	}
	return { harness: null, id: null, name: null, role: "none" };
}
