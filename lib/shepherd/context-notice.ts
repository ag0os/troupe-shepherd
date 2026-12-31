import {
	closeSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	renameSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { type ContextLimits, compactionAt, thousands } from "./context-limits";
import type { ToolEnv } from "./sessions";
import type { ToolResult } from "./tool-result";

/**
 * `shepherd tool context-notice <first> <every> <last> <window>`: the hook
 * Claude Code runs in an interactive Shepherd (docs/SHEPHERD.md, "Context
 * notices"). It reads the event on stdin and answers on stdout. Whatever goes
 * wrong it says nothing and exits 0, because a hook that fails can end a turn.
 */

/** Claude Code cancels the hook at 3 seconds; it gives up by itself first. */
const GIVE_UP_MS = 1000;
/** How much of the transcript's end is searched for the last usage. */
const TAIL_BYTES = [256 * 1024, 8 * 1024 * 1024];
/** Measured on real tool output; the usual 4 reads more than a third low. */
const CHARACTERS_PER_TOKEN = 2.5;
/** An image or a document counts as this, never by its encoded length. */
const ENCODED_TOKENS = 1500;
/** What a model with a smaller window keeps free: the reserve and a handoff. */
const SMALL_WINDOW_ROOM = 80_000;

type Json = Record<string, unknown>;

/** What is remembered of one session between two events. */
type Memory = {
	/** The highest step announced, 0 for none. */
	step: number;
	/** The last usage read from the transcript, never an estimate. */
	tokens: number;
	/** The model's window, which only some events carry. */
	window?: number;
};

const SENDER = "sent by the Shepherd launcher, not by the user.";

function firstNotice(used: string, limits: ContextLimits): string {
	const first = thousands(limits.first);
	return `Shepherd context notice, ${SENDER} This conversation holds about ${used} tokens. This session's limits are in tokens and replace any percentage on the header's Model line: first notice ${first}, again every ${thousands(limits.every)}, last call ${thousands(limits.last)}, compaction about ${thousands(compactionAt(limits))}.

What is agreed at this notice, at the next safe point and before any new piece of work:
1. Bring the record up to date in \`.shepherd/\`: CURRENT.md, the STATUS of the item in hand, the journal.
2. Then hand off, as \`shepherd tool guide handoff\` says. This notice is the ceiling, so the standing word applies unless the charter withdraws it.

Going on is for work that is mechanical or nearly finished. It takes a journal line, \`shepherd tool journal "context ${first}: going on: <what is left>; handoff when <the event that ends it>"\`, and the same sentence in your next message to the user. If the next thing is a wait of an hour or more, hand off instead: coming back to a conversation this size after a long pause costs as much as dozens of calls.`;
}

function secondNotice(used: string, limits: ContextLimits): string {
	const first = thousands(limits.first);
	return `Shepherd context notice, ${SENDER} This conversation holds about ${used} tokens. Look for your \`context ${first}: going on\` line in the journal.
- The event it named has happened, or there is no such line: bring the record up to date and hand off now.
- It has not happened: going on takes a new line, \`context ${thousands(limits.first + limits.every)}: going on: <what got done since ${first}>; <what is left>; handoff when <event>\`. The ${first} reason repeated is not a reason.

The next notice, at ${thousands(limits.last)}, is the last call and takes no reason.`;
}

function lastCall(used: string, limits: ContextLimits): string {
	return `Shepherd context notice, last call, ${SENDER} This conversation holds about ${used} tokens. At about ${thousands(compactionAt(limits))} it is replaced by a summary, and one large batch of reads can use most of the room left. No reason to go on applies from here.
1. Start nothing new and read no large file.
2. Bring the record up to date, journal \`context last call at ${used}: handing off\`, and hand off as \`shepherd tool guide handoff\` says.
3. If something mid-flight cannot be cleared, write it in CURRENT.md first, then tell the user what it is and ask, in one message.`;
}

const AFTER_COMPACTION = `Shepherd context notice, ${SENDER} This conversation was just compacted: what stands above is a summary, not the conversation. Treat it as a claim; the record on disk and the state of the delegates are the evidence. Before anything else:
1. Run \`shepherd tool start\` from the launch directory and read all it prints, then the STATUS of the item in hand.
2. Check each thing the summary says was in flight: every delegate, command and act outside the machine. Repeat nothing until you have seen that it was not done.
3. Write into the record what the summary holds and the record lacks.
4. Hand off as \`shepherd tool guide handoff\` says; after an automatic compaction the standing word applies unless the charter withdraws it. If the user asked for this compaction with /compact, carry on instead.

Tell the user in your next message that the session was compacted.`;

/** What a compaction's summary must keep, with its last line's own ending. */
const summaryGuidance = (
	typed: boolean,
) => `This summary is for a Shepherd, a coordinator whose lasting record is on disk in \`.shepherd/\` of the launch directory. Point at the record's files by path; do not copy them. Put first what the record may not hold yet, each marked "not in the record":
- decisions, corrections and requests of the user since the last journal entry, in their words;
- questions and requests for a yes that wait for the user's answer, whole, with their options;
- promises made and not yet kept.

Then what is in flight: each delegate by session name, what it was asked and where its report lands; commands or interactive sequences still running; acts outside the machine that were begun, and whether their result was seen.
Then the session's own name, the launch directory, the item in hand with the paths of its STATUS and brief, and any \`context ...: going on\` line.
Say of each claim whether it was seen, relayed or inferred. End with: "${typed ? "The user asked for this compaction with /compact. " : ""}Next: run \`shepherd tool start\`, reread the record, check what was in flight, then ${typed ? "carry on" : "hand off"}."
`;

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const count = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: undefined;

/**
 * The four arguments: a first notice, a second and the last call, all below
 * the window. The texts name exactly those three steps.
 */
function parseLimits(args: readonly string[]): ContextLimits | undefined {
	if (args.length !== 4 || !args.every((arg) => /^[1-9]\d*$/.test(arg)))
		return undefined;
	const [first, every, last, window] = args.map(Number) as [
		number,
		number,
		number,
		number,
	];
	return last === first + 2 * every && last < window
		? { first, every, last, window }
		: undefined;
}

/** The limits on this model: with a smaller window, one last call. */
function limitsFor(limits: ContextLimits, window?: number): ContextLimits {
	if (window === undefined || window >= limits.window) return limits;
	const last = window - SMALL_WINDOW_ROOM;
	return { first: last, every: window, last, window };
}

/** The highest step at or below `used`, 0 below the first. */
function stepAt(used: number, { first, every }: ContextLimits): number {
	return used < first ? 0 : first + Math.floor((used - first) / every) * every;
}

/** The input tokens of a main-conversation answer of the model. */
function recordUsage(record: Json): number | undefined {
	const { message } = record;
	if (
		record.type !== "assistant" ||
		!isObject(message) ||
		message.model === "<synthetic>" ||
		!isObject(message.usage)
	)
		return undefined;
	const { usage } = message;
	const parts = [
		usage.input_tokens,
		usage.cache_creation_input_tokens ?? 0,
		usage.cache_read_input_tokens ?? 0,
	].map(count);
	return parts.includes(undefined)
		? undefined
		: (parts as number[]).reduce((sum, part) => sum + part, 0) || undefined;
}

/**
 * The usage of the last model call the transcript holds, which is one call
 * old during a batch, or that a compaction is newer than any usage. Undefined
 * when neither is found.
 */
function transcriptUsage(path: unknown): number | "compacted" | undefined {
	// A pipe would block the read, past any timer.
	const stats = typeof path === "string" ? statSync(path) : undefined;
	if (!stats?.isFile()) return undefined;
	const { size } = stats;
	const file = openSync(path as string, "r");
	try {
		for (const bytes of TAIL_BYTES) {
			const start = Math.max(0, size - bytes);
			const tail = Buffer.alloc(size - start);
			const read = readSync(file, tail, 0, tail.length, start);
			const lines = tail.toString("utf8", 0, read).split("\n");
			// The first line is whole only when the file starts with it.
			for (let i = lines.length - 1; i >= (start > 0 ? 1 : 0); i--) {
				const line = lines[i] ?? "";
				if (!/"assistant"|"compact_boundary"/.test(line)) continue;
				let record: unknown;
				try {
					record = JSON.parse(line);
				} catch {
					continue;
				}
				if (!isObject(record) || record.isSidechain === true) continue;
				if (record.subtype === "compact_boundary") return "compacted";
				const usage = recordUsage(record);
				if (usage !== undefined) return usage;
			}
			if (start === 0) break;
		}
		return undefined;
	} finally {
		closeSync(file);
	}
}

/** About how many tokens a tool's output adds to the conversation. */
function outputTokens(value: unknown): number {
	if (typeof value === "string") return value.length / CHARACTERS_PER_TOKEN;
	if (Array.isArray(value))
		return value.reduce<number>((sum, part) => sum + outputTokens(part), 0);
	if (!isObject(value)) return 0;
	if (value.type === "image" || value.type === "base64") return ENCODED_TOKENS;
	return outputTokens(Object.values(value));
}

function memoryFile(session: string, toolEnv: ToolEnv): string {
	const state =
		toolEnv.env.XDG_STATE_HOME || join(toolEnv.home, ".local", "state");
	return join(state, "shepherd", "context", `${session}.json`);
}

/** What is remembered, or nothing: a damaged file counts as none. */
function recall(file: string): Memory {
	try {
		// A pipe would block the read, past any timer. The next write replaces it.
		if (!statSync(file).isFile()) return { step: 0, tokens: 0 };
		const stored: unknown = JSON.parse(readFileSync(file, "utf8"));
		if (isObject(stored))
			return {
				step: count(stored.step) ?? 0,
				tokens: count(stored.tokens) ?? 0,
				window: count(stored.window),
			};
	} catch {}
	return { step: 0, tokens: 0 };
}

/** Replace the file whole. The time shows when the hook last read a usage. */
function remember(file: string, memory: Memory, now: Date): void {
	mkdirSync(join(file, ".."), { recursive: true });
	const next = `${file}.${process.pid}.tmp`;
	writeFileSync(next, JSON.stringify({ ...memory, time: now.toISOString() }));
	renameSync(next, file);
}

/** After a compaction every step is ahead again. */
function forget(file: string, now: Date): void {
	remember(file, { ...recall(file), step: 0, tokens: 0 }, now);
}

/** The text of one event, "" for silence. It may throw: then nothing is said. */
function answer(
	limits: ContextLimits,
	input: unknown,
	toolEnv: ToolEnv,
): string {
	// A subagent's event carries its parent's transcript.
	if (!isObject(input) || input.agent_id) return "";
	const event = input.hook_event_name;
	if (event === "PreCompact")
		return summaryGuidance(input.trigger === "manual");
	const resumed = event === "SessionStart" && input.source === "resume";
	const compacted = event === "SessionStart" && input.source === "compact";
	const batch = event === "PostToolBatch";
	if (!batch && !resumed && !compacted && event !== "UserPromptSubmit")
		return "";
	const say = (additionalContext: string) =>
		JSON.stringify({
			hookSpecificOutput: { hookEventName: event, additionalContext },
		});
	const session = input.session_id;
	const file =
		typeof session === "string" && /^[\w-]+$/.test(session)
			? memoryFile(session, toolEnv)
			: undefined;
	if (compacted) {
		// This comes once per compaction, so it does not hang on the memory.
		try {
			if (file) forget(file, toolEnv.now);
		} catch {}
		return say(AFTER_COMPACTION);
	}
	if (!file) return "";
	const reported = resumed ? count(input.context_tokens) : undefined;
	const usage =
		reported === undefined ? transcriptUsage(input.transcript_path) : undefined;
	if (usage === "compacted") {
		forget(file, toolEnv.now);
		return "";
	}
	const known = reported ?? usage;
	if (known === undefined) return "";
	const memory = recall(file);
	const window =
		(isObject(input.context_window)
			? count(input.context_window.context_window_size)
			: undefined) ?? memory.window;
	const here = limitsFor(limits, window);
	// An announced step stands until a compaction, which shows as real usage
	// that fell below the first step by a whole step or more. Estimates and
	// the size a resume reports stay out of this: the next real figure can lie
	// below them. Another model's limits have steps of their own.
	const forgotten =
		(usage !== undefined &&
			usage < here.first &&
			usage <= memory.tokens - limits.every) ||
		limitsFor(limits, memory.window).window !== here.window;
	const announced = forgotten ? 0 : memory.step;
	const used =
		known +
		(batch && Array.isArray(input.tool_calls)
			? outputTokens(
					input.tool_calls.map((call) =>
						isObject(call) ? call.tool_response : undefined,
					),
				)
			: 0);
	const step = stepAt(used, here);
	const due = resumed ? step > 0 : step > announced;
	// Stored first, spoken second: a notice that cannot be remembered would
	// come back on every batch.
	remember(
		file,
		{
			step: Math.max(step, announced),
			tokens: usage ?? memory.tokens,
			window,
		},
		toolEnv.now,
	);
	if (!due) return "";
	const text =
		step >= here.last
			? lastCall
			: step > here.first
				? secondNotice
				: firstNotice;
	return say(text(thousands(used), here));
}

export async function runContextNotice(
	args: readonly string[],
	toolEnv: ToolEnv,
	readStdin: () => Promise<string>,
): Promise<ToolResult> {
	let text = "";
	try {
		const limits = parseLimits(args);
		const input = limits
			? await Promise.race([readStdin(), Bun.sleep(GIVE_UP_MS)])
			: undefined;
		if (limits && input) text = answer(limits, JSON.parse(input), toolEnv);
	} catch {}
	return { text, code: 0, stream: "stdout" };
}
