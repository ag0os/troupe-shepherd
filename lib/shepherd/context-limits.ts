import type { Backend, ClaudeSettings } from "troupe";
import { backendOptions } from "./session-name";

/** The steps of the context notices, in tokens, as the hook takes them. */
export type ContextLimits = {
	/** The first notice, which is the handoff ceiling. */
	first: number;
	/** The distance between two notices. */
	every: number;
	/** From here a notice takes no reason to go on. */
	last: number;
	/** Claude Code's compaction window. */
	window: number;
};

/**
 * The numbers of every interactive Claude Shepherd. Nothing changes them: no
 * variable, configuration key or flag. The last call leaves room for one large
 * batch of reads and a handoff before the compaction.
 */
export const CONTEXT_LIMITS: ContextLimits = {
	first: 450_000,
	every: 50_000,
	last: 550_000,
	window: 700_000,
};

/** The ceiling of a Claude delegate, which has Claude Code's own window. */
export const CLAUDE_DELEGATE_CEILING = 300_000;

/** Claude Code compacts this far below its window, whatever the window. */
const COMPACTION_RESERVE = 33_000;

export const compactionAt = ({ window }: ContextLimits) =>
	window - COMPACTION_RESERVE;

export const thousands = (tokens: number) => `${Math.round(tokens / 1000)}K`;

/** `path` as one word for a shell, whatever it holds. */
export function shellQuote(path: string): string {
	return `'${path.replaceAll("'", "'\\''")}'`;
}

/**
 * The Claude settings that carry the notices. `|| true` is essential:
 * a binary older than the command answers it with exit 2, which ends the turn
 * on `PostToolBatch`, refuses the prompt on `UserPromptSubmit` and blocks every
 * compaction on `PreCompact`. The guard hides stderr and the exit code, not
 * stdout, so the command prints nothing there but its answer. The numbers are
 * arguments, so a running session keeps those its header states when the
 * binary is rebuilt under it.
 */
export function contextSettings(binary: string): ClaudeSettings {
	const { first, every, last, window } = CONTEXT_LIMITS;
	const hooks = [
		{
			type: "command",
			command: `${shellQuote(binary)} tool context-notice ${first} ${every} ${last} ${window} 2>/dev/null || true`,
			timeout: 3,
			onFailure: "continue",
		},
	];
	return {
		autoCompactWindow: window,
		precomputeCompactionEnabled: false,
		// By default Claude Code compacts a session above 200K tokens that has
		// been idle for about an hour, and a coordinator waits for hours.
		idleCompaction: false,
		hooks: {
			PostToolBatch: [{ hooks }],
			UserPromptSubmit: [{ hooks }],
			SessionStart: [{ matcher: "resume|compact", hooks }],
			PreCompact: [{ hooks }],
		},
	};
}

const given = (options: readonly string[], flag: string) =>
	options.some((token) => token === flag || token.startsWith(`${flag}=`));

/** Whether a launch is an interactive Claude session, which gets the notices. */
export function hasContextNotices(
	backend: Backend,
	mode: string,
	passthrough: readonly string[],
): boolean {
	const options = backendOptions(passthrough);
	return (
		backend === "claude" &&
		mode === "interactive" &&
		!options.includes("-p") &&
		!options.includes("--print")
	);
}

/**
 * Whether the user's own `--settings` takes the place of Shepherd's, notices
 * included: Claude Code reads only the last one.
 */
export const replacesSettings = (passthrough: readonly string[]) =>
	given(backendOptions(passthrough), "--settings");

/**
 * The lines a launch prints when something it was given overrides those
 * settings: one for the window, one for all of them. Neither refuses the
 * launch, and a variable is named without its value.
 */
export function contextOverrideLines(
	passthrough: readonly string[],
	env: Readonly<Record<string, string | undefined>>,
): string[] {
	const options = backendOptions(passthrough);
	const window = thousands(CONTEXT_LIMITS.window);
	const overriding = [
		...(given(options, "--autocompact") ? ["--autocompact after --"] : []),
		...(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW
			? ["CLAUDE_CODE_AUTO_COMPACT_WINDOW in the environment"]
			: []),
	];
	return [
		...(overriding.length > 0
			? [
					`shepherd: ${overriding.join(" and ")} overrides the ${window} compaction window the context notices count on, so compaction may come before the last call; start without it`,
				]
			: []),
		...(replacesSettings(passthrough)
			? [
					`shepherd: --settings after -- replaces the settings Shepherd passes: this session has no context notices, no ${window} compaction window and none of Shepherd's allow rules`,
				]
			: []),
	];
}
