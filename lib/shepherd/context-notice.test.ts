import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeToolEnv } from "./test-support";
import { runTool } from "./tool";

// `shepherd tool context-notice`, the command Claude Code calls as a hook
// (docs/SHEPHERD.md, "Context notices"). The settings that call it are held by
// agents/shepherd.test.ts, and the real command line by context-hook.test.ts.

const root = mkdtempSync(join(tmpdir(), "shepherd-notice-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const REAL = ["450000", "50000", "550000", "700000"];
const K = 1000;

const assistant = (tokens: number, more: object = {}) => ({
	type: "assistant",
	isSidechain: false,
	message: {
		model: "claude-opus-5-6",
		usage: {
			input_tokens: 2,
			cache_creation_input_tokens: 998,
			cache_read_input_tokens: tokens - 1000,
			output_tokens: 777,
		},
	},
	...more,
});
const BOUNDARY = {
	type: "system",
	subtype: "compact_boundary",
	compactMetadata: { preTokens: 668 * K, postTokens: 9922 },
};

let sessions = 0;

/** One session with a transcript, a scratch HOME and a scratch state folder. */
function session() {
	const id = `session-${sessions++}`;
	const base = join(root, id);
	mkdirSync(base);
	const transcript = join(base, "transcript.jsonl");
	const state = join(base, "state");
	const file = join(state, "shepherd", "context", `${id}.json`);
	const env = fakeToolEnv({
		home: join(base, "home"),
		cwd: base,
		env: { XDG_STATE_HOME: state },
	});
	const write = (...records: unknown[]) =>
		writeFileSync(
			transcript,
			records
				.map((r) => `${typeof r === "string" ? r : JSON.stringify(r)}\n`)
				.join(""),
		);
	const raw = async (
		stdin: string,
		args: readonly string[] = REAL,
	): Promise<string> => {
		const result = await runTool(
			["context-notice", ...args],
			{},
			env,
			{},
			async () => stdin,
		);
		// Never anything but exit 0 and stdout: exit 2 would end the turn.
		expect({ code: result.code, stream: result.stream }).toEqual({
			code: 0,
			stream: "stdout",
		});
		return result.text;
	};
	const fire = (event: string, input: object = {}, args?: readonly string[]) =>
		raw(
			JSON.stringify({
				session_id: id,
				transcript_path: transcript,
				cwd: base,
				hook_event_name: event,
				...input,
			}),
			args,
		);
	/** The text an event puts before the model, or "" when it is silent. */
	const told = async (
		event: string,
		input: object = {},
		args?: readonly string[],
	): Promise<string> => {
		const text = await fire(event, input, args);
		if (text === "") return "";
		const output = JSON.parse(text);
		expect(output).toEqual({
			hookSpecificOutput: {
				hookEventName: event,
				additionalContext: expect.any(String),
			},
		});
		return output.hookSpecificOutput.additionalContext;
	};
	const batch = (input: object = {}, args?: readonly string[]) =>
		told(
			"PostToolBatch",
			{ context_window: { context_window_size: 1000 * K }, ...input },
			args,
		);
	return {
		id,
		base,
		transcript,
		state,
		file,
		env,
		write,
		raw,
		fire,
		told,
		batch,
		stored: () => JSON.parse(readFileSync(file, "utf8")),
	};
}

const FIRST = `Shepherd context notice, sent by the Shepherd launcher, not by the user. This conversation holds about 452K tokens. This session's limits are in tokens and replace any percentage on the header's Model line: first notice 450K, again every 50K, last call 550K, compaction about 667K.

What is agreed at this notice, at the next safe point and before any new piece of work:
1. Bring the record up to date in \`.shepherd/\`: CURRENT.md, the STATUS of the item in hand, the journal.
2. Then hand off, as \`shepherd tool guide handoff\` says. This notice is the ceiling, so the standing word applies unless the charter withdraws it.

Going on is for work that is mechanical or nearly finished. It takes a journal line, \`shepherd tool journal "context 450K: going on: <what is left>; handoff when <the event that ends it>"\`, and the same sentence in your next message to the user. If the next thing is a wait of an hour or more, hand off instead: coming back to a conversation this size after a long pause costs as much as dozens of calls.`;

const SECOND = `Shepherd context notice, sent by the Shepherd launcher, not by the user. This conversation holds about 503K tokens. Look for your \`context 450K: going on\` line in the journal.
- The event it named has happened, or there is no such line: bring the record up to date and hand off now.
- It has not happened: going on takes a new line, \`context 500K: going on: <what got done since 450K>; <what is left>; handoff when <event>\`. The 450K reason repeated is not a reason.

The next notice, at 550K, is the last call and takes no reason.`;

const lastCall = (used: string, compaction = "667K") =>
	`Shepherd context notice, last call, sent by the Shepherd launcher, not by the user. This conversation holds about ${used} tokens. At about ${compaction} it is replaced by a summary, and one large batch of reads can use most of the room left. No reason to go on applies from here.
1. Start nothing new and read no large file.
2. Bring the record up to date, journal \`context last call at ${used}: handing off\`, and hand off as \`shepherd tool guide handoff\` says.
3. If something mid-flight cannot be cleared, write it in CURRENT.md first, then tell the user what it is and ask, in one message.`;

const COMPACTED = `Shepherd context notice, sent by the Shepherd launcher, not by the user. This conversation was just compacted: what stands above is a summary, not the conversation. Treat it as a claim; the record on disk and the state of the delegates are the evidence. Before anything else:
1. Run \`shepherd tool start\` from the launch directory and read all it prints, then the STATUS of the item in hand.
2. Check each thing the summary says was in flight: every delegate, command and act outside the machine. Repeat nothing until you have seen that it was not done.
3. Write into the record what the summary holds and the record lacks.
4. Hand off as \`shepherd tool guide handoff\` says; after an automatic compaction the standing word applies unless the charter withdraws it. If the user asked for this compaction with /compact, carry on instead.

Tell the user in your next message that the session was compacted.`;

const GUIDANCE = `This summary is for a Shepherd, a coordinator whose lasting record is on disk in \`.shepherd/\` of the launch directory. Point at the record's files by path; do not copy them. Put first what the record may not hold yet, each marked "not in the record":
- decisions, corrections and requests of the user since the last journal entry, in their words;
- questions and requests for a yes that wait for the user's answer, whole, with their options;
- promises made and not yet kept.

Then what is in flight: each delegate by session name, what it was asked and where its report lands; commands or interactive sequences still running; acts outside the machine that were begun, and whether their result was seen.
Then the session's own name, the launch directory, the item in hand with the paths of its STATUS and brief, and any \`context ...: going on\` line.
Say of each claim whether it was seen, relayed or inferred. End with: "Next: run \`shepherd tool start\`, reread the record, check what was in flight, then hand off."
`;

// The accepted wording, whole, at the numbers the launcher writes.
describe("what each use says", () => {
	test("the first and second notice and the last call", async () => {
		const s = session();
		s.write(assistant(452 * K));
		expect(await s.batch()).toBe(FIRST);
		s.write(assistant(503 * K));
		expect(await s.batch()).toBe(SECOND);
		s.write(assistant(551 * K));
		expect(await s.batch()).toBe(lastCall("551K"));
	});

	test("after a compaction, and the summary's guidance as plain text", async () => {
		const s = session();
		s.write(assistant(660 * K), BOUNDARY);
		expect(await s.fire("PreCompact", { trigger: "auto" })).toBe(GUIDANCE);
		expect(await s.told("SessionStart", { source: "compact" })).toBe(COMPACTED);
	});

	// Only a compaction the user typed ends in carrying on.
	test("the guidance's last line on a typed /compact, and on no other trigger", async () => {
		const s = session();
		const typed = await s.fire("PreCompact", { trigger: "manual" });
		const last = GUIDANCE.trimEnd().split("\n").at(-1) ?? "";
		expect(typed).toBe(
			GUIDANCE.replace(
				last,
				'Say of each claim whether it was seen, relayed or inferred. End with: "The user asked for this compaction with /compact. Next: run `shepherd tool start`, reread the record, check what was in flight, then carry on."',
			),
		);
		for (const trigger of ["auto", undefined, null, "", "Manual", ["manual"]])
			expect(await s.fire("PreCompact", { trigger })).toBe(GUIDANCE);
	});
});

describe("once per step", () => {
	test("each step is announced once, and the last call again every 50K", async () => {
		const s = session();
		const said: string[] = [];
		for (let tokens = 440; tokens <= 660; tokens += 5) {
			s.write(assistant(tokens * K));
			for (const event of ["PostToolBatch", "UserPromptSubmit"])
				if ((await s.told(event)) !== "") said.push(`${tokens} ${event}`);
		}
		expect(said).toEqual(
			[450, 500, 550, 600, 650].map((step) => `${step} PostToolBatch`),
		);
	});

	test("a prompt announces a step when no batch did", async () => {
		const s = session();
		s.write(assistant(452 * K));
		expect(await s.told("UserPromptSubmit", { prompt: "go on" })).toBe(FIRST);
		expect(await s.batch()).toBe("");
	});

	test("a batch that jumps two steps gives the higher one, once", async () => {
		const s = session();
		s.write(assistant(440 * K));
		expect(await s.batch()).toBe("");
		s.write(assistant(561 * K));
		expect(await s.batch()).toBe(lastCall("561K"));
		expect(await s.batch()).toBe("");
	});

	test("a resume announces the current step once, also when it was announced before", async () => {
		const s = session();
		s.write(assistant(452 * K));
		expect(await s.batch()).toBe(FIRST);
		const resume = { source: "resume", context_tokens: 452 * K };
		expect(await s.told("SessionStart", resume)).toBe(FIRST);
		expect(await s.batch()).toBe("");
		expect(await s.told("SessionStart", resume)).toBe(FIRST);
		// Below the first step a resume says nothing.
		const low = session();
		low.write(assistant(100 * K));
		expect(
			await low.told("SessionStart", { ...resume, context_tokens: 100 * K }),
		).toBe("");
	});

	test("a resume without context_tokens reads the transcript", async () => {
		const s = session();
		s.write(assistant(452 * K));
		expect(await s.told("SessionStart", { source: "resume" })).toBe(FIRST);
	});

	test("any other start says nothing", async () => {
		const s = session();
		s.write(assistant(452 * K));
		for (const source of ["startup", "clear", "fork", undefined])
			expect(await s.told("SessionStart", { source })).toBe("");
		expect(await s.told("Stop")).toBe("");
	});

	test("a compaction clears the memory", async () => {
		const s = session();
		s.write(assistant(503 * K));
		expect(await s.batch()).toBe(SECOND);
		expect(await s.told("SessionStart", { source: "compact" })).toBe(COMPACTED);
		s.write(assistant(452 * K));
		expect(await s.batch()).toBe(FIRST);
	});

	// SessionStart may never fire: the drop in real usage is enough.
	test("a compaction whose SessionStart never fired clears it too", async () => {
		const s = session();
		s.write(assistant(655 * K));
		expect(await s.batch()).toBe(lastCall("655K"));
		s.write(assistant(655 * K), BOUNDARY);
		expect(await s.batch()).toBe("");
		s.write(assistant(655 * K), BOUNDARY, assistant(50 * K));
		expect(await s.batch()).toBe("");
		s.write(assistant(452 * K));
		expect(await s.batch()).toBe(FIRST);
	});

	// Claude Code can shorten a conversation a little without a compaction.
	test("a fall of less than a step forgets nothing", async () => {
		const s = session();
		const said: [number, string][] = [];
		const figures = [451, 449, 451, 447, 453, 520, 510, 520, 499, 505];
		for (const tokens of figures) {
			s.write(assistant(tokens * K));
			for (const text of [await s.told("UserPromptSubmit"), await s.batch()])
				if (text !== "") said.push([tokens, text]);
		}
		expect(said).toEqual([
			[451, FIRST.replace("452K", "451K")],
			[520, SECOND.replace("503K", "520K")],
		]);
	});

	test("a fall of any size that stays above the first notice forgets nothing", async () => {
		const s = session();
		s.write(assistant(560 * K));
		expect(await s.batch()).toBe(lastCall("560K"));
		for (const tokens of [505, 452, 560]) {
			s.write(assistant(tokens * K));
			expect(await s.batch()).toBe("");
		}
	});

	test("a fall of a whole step to below the first notice is a compaction", async () => {
		const s = session();
		s.write(assistant(452 * K));
		expect(await s.batch()).toBe(FIRST);
		s.write(assistant(402 * K));
		expect(await s.batch()).toBe("");
		s.write(assistant(452 * K));
		expect(await s.batch()).toBe(FIRST);
	});

	// An estimate can pass a step that the next real count is just short of.
	test("an estimate above the step and a real count just below it announce once", async () => {
		const s = session();
		s.write(assistant(445 * K));
		expect(
			await s.batch({ tool_calls: [{ tool_response: "x".repeat(17.5 * K) }] }),
		).toBe(FIRST);
		s.write(assistant(449 * K));
		expect(await s.batch()).toBe("");
		s.write(assistant(452 * K));
		expect(await s.batch()).toBe("");
		// Nor is an estimate a figure that a later real one can fall from.
		expect(
			await s.batch({ tool_calls: [{ tool_response: "x".repeat(140 * K) }] }),
		).toBe(SECOND.replace("503K", "508K"));
		for (const tokens of [449, 452]) {
			s.write(assistant(tokens * K));
			expect(await s.batch()).toBe("");
		}
	});

	// The figure on a batch is one call behind and its estimate can be high, so
	// what the hook sees goes up and down around every step while the
	// conversation only grows.
	test("a replay of mixed estimated and real figures gives each notice once", async () => {
		const s = session();
		const said: [number, string][] = [];
		// The real figure and the estimated output of each batch, in thousands.
		const replay = [
			[430, 5],
			[441, 12], // 453 estimated
			[447, 1], // 448
			[449, 4], // 453 again
			[449.5, 0],
			[451, 0], // the first real one past the step
			[470, 20],
			[488, 13], // 501 estimated
			[496, 2], // 498
			[499, 3], // 502 again
			[501, 0],
			[530, 5],
			[539, 14], // 553 estimated
			[545, 1], // 546
			[548, 4], // 552 again
			[552, 0],
			[590, 5],
		] as const;
		for (const [real, output] of replay) {
			s.write(assistant(real * K));
			const text = await s.batch({
				tool_calls: [{ tool_response: "x".repeat(output * K * 2.5) }],
			});
			if (text !== "") said.push([real, text]);
			expect(await s.told("UserPromptSubmit")).toBe("");
		}
		expect(said).toEqual([
			[441, FIRST.replace("452K", "453K")],
			[488, SECOND.replace("503K", "501K")],
			[539, lastCall("553K")],
		]);
	});

	// What a resume will send is no figure of a past call either.
	test("the size a resume reports never makes a later real count a drop", async () => {
		const s = session();
		expect(
			await s.told("SessionStart", {
				source: "resume",
				context_tokens: 505 * K,
			}),
		).toBe(SECOND.replace("503K", "505K"));
		for (const tokens of [449, 451, 452]) {
			s.write(assistant(tokens * K));
			expect(await s.told("UserPromptSubmit")).toBe("");
		}
	});

	test("a resume that reports a much smaller size forgets no step", async () => {
		const s = session();
		s.write(assistant(460 * K));
		expect(await s.told("UserPromptSubmit")).toBe(
			FIRST.replace("452K", "460K"),
		);
		const resume = { source: "resume", context_tokens: 400 * K };
		expect(await s.told("SessionStart", resume)).toBe("");
		s.write(assistant(455 * K));
		expect(await s.told("UserPromptSubmit")).toBe("");
	});

	test("a resume just below an announced step does not bring that step back", async () => {
		const s = session();
		s.write(assistant(503 * K));
		expect(await s.batch()).toBe(SECOND);
		await s.told("SessionStart", { source: "resume", context_tokens: 499 * K });
		expect(await s.batch()).toBe("");
	});

	test("no usage found resets nothing, a boundary newer than any usage does", async () => {
		const s = session();
		s.write(assistant(452 * K));
		expect(await s.batch()).toBe(FIRST);
		s.write({ type: "user", message: {} });
		expect(await s.batch()).toBe("");
		expect(s.stored()).toMatchObject({ step: 450 * K, tokens: 452 * K });
		s.write(assistant(452 * K), BOUNDARY);
		expect(await s.batch()).toBe("");
		expect(s.stored()).toMatchObject({ step: 0, tokens: 0 });
	});
});

describe("reading usage", () => {
	test("the last main record with real usage counts, all three inputs and no output", async () => {
		const s = session();
		s.write(
			assistant(452 * K),
			assistant(600 * K, { isSidechain: true }),
			{
				type: "assistant",
				message: { model: "<synthetic>", usage: { input_tokens: 0 } },
			},
			{ type: "user", message: { content: '"type":"assistant"' } },
			"{ half a line",
		);
		expect(await s.batch()).toBe(FIRST);
		expect(s.stored().tokens).toBe(452 * K);
	});

	test("a compact_boundary newer than any usage means silence", async () => {
		const s = session();
		s.write(assistant(660 * K), BOUNDARY, { type: "user", message: {} });
		expect(await s.batch()).toBe("");
		expect(await s.told("UserPromptSubmit")).toBe("");
	});

	test("a record beyond the first chunk is found, one beyond 8 MB is not", async () => {
		const filler = (bytes: number) => ({
			type: "user",
			message: { content: "é".repeat(bytes / 2) },
		});
		const near = session();
		near.write(assistant(452 * K), filler(3 * K * K), filler(3 * K * K));
		expect(await near.batch()).toBe(FIRST);
		const far = session();
		far.write(assistant(452 * K), filler(5 * K * K), filler(5 * K * K));
		expect(await far.batch()).toBe("");
	});

	test("a batch adds its output's length over 2.5, an image or a file as 1,500", async () => {
		const image = (source: object) => ({ type: "image", source });
		const data = "A".repeat(4 * K * K);
		for (const [tokens, tool_response, tells] of [
			[446, "x".repeat(10 * K), true],
			[446, "x".repeat(9 * K), false],
			[446, [{ type: "text", text: "x".repeat(10 * K) }], true],
			[448, [image({ type: "base64", media_type: "image/png", data })], false],
			[448, [{ type: "image", data, mimeType: "image/png" }], false],
			[448, [{ type: "document", source: { type: "base64", data } }], false],
			[
				448,
				[
					image({ type: "base64", media_type: "image/png", data }),
					image({ type: "base64", media_type: "image/png", data }),
				],
				true,
			],
		] as const) {
			const s = session();
			s.write(assistant(tokens * K));
			const text = await s.batch({ tool_calls: [{ tool_response }] });
			expect(text !== "").toBe(tells);
		}
		// Only a batch carries output: a prompt adds nothing.
		const s = session();
		s.write(assistant(446 * K));
		expect(
			await s.told("UserPromptSubmit", {
				tool_calls: [{ tool_response: "x".repeat(10 * K) }],
			}),
		).toBe("");
	});
});

describe("a model window below 700K", () => {
	const small = { context_window: { context_window_size: 200 * K } };

	test("gives one last call at the window minus 80K, with its own compaction size", async () => {
		const s = session();
		s.write(assistant(119 * K));
		expect(await s.batch(small)).toBe("");
		s.write(assistant(121 * K));
		expect(await s.batch(small)).toBe(lastCall("121K", "167K"));
		s.write(assistant(175 * K));
		expect(await s.batch(small)).toBe("");
	});

	// The reference names the window only for events with a tool context.
	test("holds for the events that do not carry it", async () => {
		const s = session();
		s.write(assistant(100 * K));
		expect(await s.batch(small)).toBe("");
		s.write(assistant(121 * K));
		expect(await s.told("UserPromptSubmit")).toBe(lastCall("121K", "167K"));
		expect(
			await s.told("SessionStart", {
				source: "resume",
				context_tokens: 122 * K,
			}),
		).toBe(lastCall("122K", "167K"));
	});

	test("a switch to a smaller model above its limit is the last call at once", async () => {
		const s = session();
		s.write(assistant(503 * K));
		expect(await s.batch()).toBe(SECOND);
		expect(
			await s.batch({ context_window: { context_window_size: 500 * K } }),
		).toBe(lastCall("503K", "467K"));
	});
});

describe("who and where", () => {
	test("a subagent's event is silent and leaves no file, whatever the event", async () => {
		const s = session();
		s.write(assistant(560 * K));
		for (const [event, input] of [
			["PostToolBatch", {}],
			["UserPromptSubmit", {}],
			["SessionStart", { source: "resume", context_tokens: 560 * K }],
			["SessionStart", { source: "compact" }],
			["PreCompact", { trigger: "auto" }],
		] as const)
			expect(await s.fire(event, { ...input, agent_id: "a1" })).toBe("");
		expect(existsSync(s.state)).toBe(false);
	});

	test("the memory is one file per session, with the step, the usage and the time", async () => {
		const s = session();
		s.write(assistant(100 * K));
		expect(await s.batch()).toBe("");
		expect(s.stored()).toEqual({
			step: 0,
			tokens: 100 * K,
			window: 1000 * K,
			time: "2026-10-05T12:00:00.000Z",
		});
		s.write(assistant(452 * K));
		await s.batch();
		expect(s.stored()).toMatchObject({ step: 450 * K, tokens: 452 * K });
		expect(readdirSync(join(s.state, "shepherd", "context"))).toEqual([
			`${s.id}.json`,
		]);
	});

	test("without XDG_STATE_HOME it lies under ~/.local/state", async () => {
		const s = session();
		s.write(assistant(452 * K));
		s.env.env = {};
		expect(await s.batch()).toBe(FIRST);
		expect(
			existsSync(
				join(s.base, "home/.local/state/shepherd/context", `${s.id}.json`),
			),
		).toBe(true);
	});

	test("a session id that is no plain name reads and writes nothing", async () => {
		const s = session();
		s.write(assistant(452 * K));
		for (const session_id of ["../../out", "a/b", "", ".", undefined, 7])
			expect(await s.batch({ session_id })).toBe("");
		expect(existsSync(s.state)).toBe(false);
	});

	test("a damaged memory counts as none", async () => {
		const s = session();
		s.write(assistant(452 * K));
		mkdirSync(join(s.state, "shepherd", "context"), { recursive: true });
		for (const text of ["{", "[]", "null", '{"step":"9"}']) {
			writeFileSync(s.file, text);
			expect(await s.batch()).toBe(FIRST);
		}
	});
});

// Stored first, spoken second: a notice that could not be remembered would
// come back on every batch. The two texts around a compaction come once each,
// so they do not depend on the state folder.
test("with an unwritable state folder the notices are silent and the compaction texts are not", async () => {
	const s = session();
	s.write(assistant(452 * K));
	writeFileSync(s.state, "a file where the folder should be");
	expect(await s.batch()).toBe("");
	expect(await s.told("UserPromptSubmit")).toBe("");
	expect(
		await s.told("SessionStart", {
			source: "resume",
			context_tokens: 452 * K,
		}),
	).toBe("");
	expect(await s.told("SessionStart", { source: "compact" })).toBe(COMPACTED);
	expect(await s.fire("PreCompact")).toBe(GUIDANCE);
});

describe("silent on what it does not understand", () => {
	test("input that is no event", async () => {
		const s = session();
		for (const stdin of ["", "{", "null", "[]", "7", '"PreCompact"', "{}"])
			expect(await s.raw(stdin)).toBe("");
	});

	test("arguments that are not three steps under a window", async () => {
		const s = session();
		s.write(assistant(560 * K));
		for (const args of [
			[],
			["450000", "50000", "550000"],
			[...REAL, "1"],
			["450K", "50000", "550000", "700000"],
			["0", "50000", "100000", "700000"],
			["-1", "50000", "99999", "700000"],
			["450000", "50000", "600000", "700000"],
			["450000", "50000", "550000", "550000"],
		])
			for (const event of ["PostToolBatch", "PreCompact"])
				expect(await s.fire(event, {}, args)).toBe("");
	});

	test("a transcript that is missing, a folder, a pipe, damaged or of another format", async () => {
		const s = session();
		expect(await s.batch()).toBe("");
		expect(await s.batch({ transcript_path: s.base })).toBe("");
		expect(await s.batch({ transcript_path: undefined })).toBe("");
		const pipe = join(s.base, "pipe");
		expect(Bun.spawnSync(["mkfifo", pipe]).exitCode).toBe(0);
		expect(await s.batch({ transcript_path: pipe })).toBe("");
		for (const records of [
			["\u0000\u0001 not JSON", "{"],
			[{ type: "assistant" }],
			[{ type: "assistant", message: { model: "m", usage: null } }],
			[assistant(Number.NaN)],
			[{ type: "assistant", message: { usage: { input_tokens: "9e9" } } }],
			[{ kind: "turn", tokens: 600 * K }],
		]) {
			s.write(...records);
			expect(await s.batch()).toBe("");
		}
	});

	test.skipIf(process.getuid?.() === 0)(
		"an unreadable transcript",
		async () => {
			const s = session();
			s.write(assistant(560 * K));
			chmodSync(s.transcript, 0o000);
			expect(await s.batch()).toBe("");
			chmodSync(s.transcript, 0o600);
			expect(await s.batch()).toBe(lastCall("560K"));
		},
	);

	test("input that never ends is given up after one second", async () => {
		const s = session();
		const started = Date.now();
		const result = await runTool(
			["context-notice", ...REAL],
			{},
			s.env,
			{},
			() => new Promise<string>(() => {}),
		);
		expect(result).toEqual({ text: "", code: 0, stream: "stdout" });
		expect(Date.now() - started).toBeWithin(900, 2500);
	});
});

// A test with small numbers rewrites the arguments only (docs/SHEPHERD.md).
test("other numbers give the same three texts at their own steps", async () => {
	const s = session();
	const args = ["60000", "10000", "80000", "150000"];
	const said: string[] = [];
	for (const tokens of [59, 61, 71, 81, 91]) {
		s.write(assistant(tokens * K));
		said.push(await s.batch({}, args));
	}
	expect(said[0]).toBe("");
	expect(said[1]).toContain(
		"first notice 60K, again every 10K, last call 80K, compaction about 117K",
	);
	expect(said[1]).toContain('"context 60K: going on:');
	expect(said[2]).toContain("The next notice, at 80K, is the last call");
	expect(said[3]).toBe(lastCall("81K", "117K"));
	expect(said[4]).toBe(lastCall("91K", "117K"));
});
