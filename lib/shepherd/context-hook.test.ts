import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	closeSync,
	constants,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publish } from "troupe/compiler";
import {
	PACKAGE_ROOT,
	shepherdDefinition,
} from "../../scripts/shepherd-definition";
import { contextSettings } from "./context-limits";

// The context notices as Claude Code runs them: the command line the launcher
// writes, given to `sh -c` with an event on stdin, over a compiled binary. A
// hook that exits 2 ends a turn, refuses a prompt or blocks a compaction, so
// whatever is wrong the exit code is 0. Stdout is empty or the answer, which
// is the command's own doing: the guard does not hide stdout.

const root = realpathSync(mkdtempSync(join(tmpdir(), "shepherd-hook-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A path a shell would split, expand and unquote. */
const folder = join(root, "a ship's $HOME `x`");
const binary = join(folder, "shepherd");

beforeAll(async () => {
	const outDir = join(root, "bin");
	await publish({
		definition: shepherdDefinition(PACKAGE_ROOT, { outDir }),
		dryRun: false,
		prune: false,
	});
	mkdirSync(folder);
	copyFileSync(join(outDir, "shepherd"), binary);
	chmodSync(binary, 0o755);
});

const EVENTS = [
	["PostToolBatch", { tool_calls: [{ tool_response: "ok" }] }],
	["UserPromptSubmit", { prompt: "go on" }],
	["SessionStart", { source: "resume" }],
	["SessionStart", { source: "compact" }],
	["PreCompact", { trigger: "auto" }],
	["PreCompact", { trigger: "manual" }],
] as const;
type Event = (typeof EVENTS)[number];
/** The two events whose text hangs on neither the transcript nor the memory. */
const stands = ([, more]: Event) =>
	"trigger" in more || ("source" in more && more.source === "compact");

/** The command the launcher writes for `event`, over `path`. */
function commandOf([event]: Event, path = binary): string {
	return String(contextSettings(path).hooks?.[event]?.[0]?.hooks[0]?.command);
}

let sessions = 0;

type Case = {
	command?: (event: Event) => string;
	stdin?: string;
	/** The transcript's text; null for none there. */
	transcript?: string | null;
	transcriptPath?: string;
	state?: string;
	/** Put a pipe where this session's memory lies. */
	pipe?: boolean;
	/** Keep stdin open and send nothing. */
	hold?: boolean;
};

const usage = (tokens: number) =>
	`${JSON.stringify({ type: "assistant", message: { model: "claude-opus-5-6", usage: { input_tokens: tokens } } })}\n`;

async function run(event: Event, given: Case = {}) {
	const id = `session-${sessions++}`;
	const base = join(root, id);
	mkdirSync(base);
	const transcript = given.transcriptPath ?? join(base, "transcript.jsonl");
	if (given.transcript !== null && !given.transcriptPath)
		writeFileSync(transcript, given.transcript ?? usage(452_000));
	const memory = join(
		given.state || join(base, given.state === "" ? ".local/state" : "state"),
		"shepherd/context",
		`${id}.json`,
	);
	if (given.pipe) {
		mkdirSync(join(memory, ".."), { recursive: true });
		expect(Bun.spawnSync(["mkfifo", memory]).exitCode).toBe(0);
	}
	const start = performance.now();
	const child = Bun.spawn(
		["sh", "-c", (given.command ?? ((e: Event) => commandOf(e)))(event)],
		{
			cwd: base,
			// Nothing of the real environment: HOME and the state are scratch.
			env: {
				PATH: "/usr/bin:/bin",
				HOME: base,
				XDG_STATE_HOME: given.state ?? join(base, "state"),
			},
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	if (!given.hold) {
		child.stdin.write(
			given.stdin ??
				JSON.stringify({
					session_id: id,
					transcript_path: transcript,
					cwd: base,
					hook_event_name: event[0],
					...event[1],
				}),
		);
		await child.stdin.end();
	}
	// A hook that does open the pipe is let go here, late but not left behind.
	const release = setInterval(() => {
		try {
			if (given.pipe)
				closeSync(openSync(memory, constants.O_WRONLY | constants.O_NONBLOCK));
		} catch {}
	}, 3000);
	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	clearInterval(release);
	const late = performance.now() - start > 2500;
	return { code, stdout, stderr, base, memory, late };
}

/** The first words an event gives the model, "" for silence. */
function heard([event]: Event, stdout: string): string {
	if (stdout === "" || event === "PreCompact") return stdout.slice(0, 32);
	const { hookEventName, additionalContext } =
		JSON.parse(stdout).hookSpecificOutput;
	expect(hookEventName).toBe(event);
	return String(additionalContext).slice(0, 32);
}

const NOTICE = "Shepherd context notice, sent by";
const GUIDANCE = "This summary is for a Shepherd, ";

const all = (given: Case) =>
	Promise.all(
		EVENTS.map(async (event) => {
			const { code, stdout } = await run(event, given);
			return { code, said: heard(event, stdout) };
		}),
	);
const silent = EVENTS.map(() => ({ code: 0, said: "" }));
const speaking = EVENTS.map(([event]) => ({
	code: 0,
	said: event === "PreCompact" ? GUIDANCE : NOTICE,
}));
/** Silence but for the two texts that stand by themselves. */
const compactionsOnly = speaking.map((spoken, i) =>
	stands(EVENTS[i] as Event) ? spoken : { code: 0, said: "" },
);

/** An executable at a scratch path, in place of the binary. */
function impostor(name: string, script: string): Case {
	const path = join(folder, name);
	writeFileSync(path, `#!/bin/sh\n${script}\n`);
	chmodSync(path, 0o755);
	return { command: (event) => commandOf(event, path) };
}

describe("the hook's command line in a shell", () => {
	test("every event answers", async () => {
		expect(await all({})).toEqual(speaking);
	});

	test("a missing binary is silence", async () => {
		const path = join(folder, "gone");
		expect(await all({ command: (e) => commandOf(e, path) })).toEqual(silent);
	});

	// A binary from before the command exits 2 with its usage on stderr.
	test("a binary that does not know the command is silence", async () => {
		expect(
			await all({
				command: (event) => commandOf(event).replace("notice ", "unknown "),
			}),
		).toEqual(silent);
		// The guard is what makes it so.
		const bare = await run(EVENTS[0], {
			command: () =>
				commandOf(EVENTS[0])
					.replace("notice ", "unknown ")
					.replace(" 2>/dev/null || true", ""),
		});
		expect(bare).toMatchObject({ code: 2, stdout: "" });
		expect(bare.stderr).toContain("shepherd tool check");
	});

	test("a binary that crashes or is killed is silence", async () => {
		expect(await all(impostor("crash", "echo boom >&2; exit 1"))).toEqual(
			silent,
		);
		expect(await all(impostor("killed", "kill -9 $$"))).toEqual(silent);
	});

	test("input that is no event is silence", async () => {
		for (const stdin of ["", "{", "[]", "null", "{}", '{"session_id":7}'])
			expect(await all({ stdin })).toEqual(silent);
	});

	test("arguments that are not the four limits are silence", async () => {
		for (const args of [
			"",
			"450000 50000 550000",
			"450000 50000 550000 700000 1",
			"450000 50000 550000 540000",
			"450000 40000 550000 700000",
			"450K 50K 550K 700K",
			"-1 50000 550000 700000",
			"--json 50000 550000 700000",
		])
			expect(
				await all({
					command: (event) =>
						commandOf(event).replace("450000 50000 550000 700000", args),
				}),
			).toEqual(silent);
	});

	// A compaction's two texts do not read the transcript.
	test("a transcript that is missing, unreadable, damaged or unknown silences only what reads it", async () => {
		const locked = join(root, "locked.jsonl");
		writeFileSync(locked, usage(452_000));
		chmodSync(locked, 0);
		for (const given of [
			{ transcript: null },
			{ transcriptPath: root },
			{ transcriptPath: locked },
			{ transcript: "" },
			{ transcript: `${usage(452_000).slice(0, 60)}\n\u0000\u0001{{{\n` },
			{
				transcript: `${JSON.stringify({ kind: "answer", tokens: 452_000 })}\n`,
			},
			{
				transcript: `${JSON.stringify({ type: "assistant", message: { usage: { input_tokens: "452000" } } })}\n`,
			},
		] as Case[])
			expect(await all(given)).toEqual(compactionsOnly);
	});

	// A notice that cannot be remembered would come back on every batch; a
	// compaction's texts come once by themselves.
	test("a state folder that cannot be written silences all but a compaction", async () => {
		const file = join(root, "a-file");
		writeFileSync(file, "");
		const shut = join(root, "shut");
		mkdirSync(shut);
		chmodSync(shut, 0o500);
		for (const state of [file, shut])
			expect(await all({ state })).toEqual(compactionsOnly);
	});

	// Opening a pipe blocks past any timer. It counts as no memory.
	test("a pipe where the memory lies holds no event", async () => {
		const runs = await Promise.all(
			EVENTS.map(async (event) => {
				const { code, stdout, late, memory } = await run(event, { pipe: true });
				const said = heard(event, stdout);
				return { code, said, late, file: statSync(memory).isFile() };
			}),
		);
		// The summary's guidance touches no memory, so its pipe stays.
		expect(runs).toEqual(
			speaking.map((spoken, i) => ({
				...spoken,
				late: false,
				file: EVENTS[i]?.[0] !== "PreCompact",
			})),
		);
	});

	// An empty variable must never put the memory in the workspace.
	test("an empty XDG_STATE_HOME means ~/.local/state", async () => {
		const { code, stdout, base, memory } = await run(EVENTS[0], { state: "" });
		expect({ code, said: heard(EVENTS[0], stdout) }).toEqual({
			code: 0,
			said: NOTICE,
		});
		expect(memory).toStartWith(join(base, ".local/state/shepherd/context/"));
		expect(existsSync(memory)).toBe(true);
		expect(existsSync(join(base, "shepherd"))).toBe(false);
	});

	test("an event that never arrives is silence within the 3 seconds Claude Code gives", async () => {
		const start = performance.now();
		expect(await all({ hold: true })).toEqual(silent);
		expect(performance.now() - start).toBeLessThan(3000);
	});
});
