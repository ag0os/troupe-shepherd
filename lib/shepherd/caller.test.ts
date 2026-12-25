import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Caller, callerSession } from "./caller";
import { fakeToolEnv, makeTree, testConfig } from "./test-support";

const cleanups: Array<() => void> = [];

afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

const SESSION = "0f3c2a71-5b2e-4a8e-9d55-3f1e2b9c7a10";
const THREAD = "01a0d582-7c41-4f3e-8a2b-9e1d0c3b4a55";
const ROOT = "7c0e6f52-93aa-4c1b-8f4d-2b6d1e0a9c33";
const CLAUDE = { CLAUDE_PID: "4242", CLAUDE_CODE_SESSION_ID: SESSION };

type Entry = {
	pid?: number;
	sessionId?: string;
	name?: string;
	nameSource?: string;
	cwd?: string;
};

/**
 * A workspace "forge" and a fake home with one registry entry for pid 4242
 * (in the workspace unless the entry says otherwise) and a Codex index.
 */
function resolve(
	entry: Entry | null,
	env: Record<string, string>,
	options: { alive?: boolean; codexNames?: [string, string][] } = {},
) {
	const tree = makeTree({
		"forge/.shepherd/CURRENT.md": "# Current\n",
		...(options.codexNames
			? {
					"home/.codex/session_index.jsonl": `${options.codexNames
						.map(([id, thread_name]) => JSON.stringify({ id, thread_name }))
						.join("\n")}\n`,
				}
			: {}),
	});
	cleanups.push(tree.cleanup);
	const dir = join(tree.root, "forge");
	const home = join(tree.root, "home");
	if (entry) {
		const full = {
			pid: 4242,
			sessionId: SESSION,
			cwd: dir,
			status: "busy",
			kind: "interactive",
			...entry,
		};
		mkdirSync(join(home, ".claude", "sessions"), { recursive: true });
		writeFileSync(
			join(home, ".claude", "sessions", `${full.pid}.json`),
			JSON.stringify(full),
		);
	}
	return callerSession(
		fakeToolEnv({
			home,
			cwd: dir,
			env,
			alivePids: options.alive === false ? [] : [4242],
		}),
		{ dir },
		testConfig(),
		false,
	);
}

describe("callerSession", () => {
	test("a named Claude session in the workspace with its prefix is the Shepherd", () => {
		expect(resolve({ name: "forge-1015", nameSource: "user" }, CLAUDE)).toEqual(
			{
				harness: "claude",
				id: SESSION,
				name: "forge-1015",
				role: "shepherd",
			},
		);
	});

	test("a name Claude Code derived is no name", () => {
		expect(
			resolve({ name: "forge-1015", nameSource: "derived" }, CLAUDE),
		).toEqual({
			harness: "claude",
			id: SESSION,
			name: null,
			role: "other",
			reason: "name derived by Claude Code; name the session",
		});
	});

	test("a delegate in the same directory is other", () => {
		expect(resolve({ name: "si-x", nameSource: "user" }, CLAUDE)).toEqual({
			harness: "claude",
			id: SESSION,
			name: "si-x",
			role: "other",
		});
	});

	test("a prefixed session outside the workspace is other", () => {
		expect(
			resolve({ name: "forge-1015", cwd: "/elsewhere" }, CLAUDE).role,
		).toBe("other");
	});

	test("a dead pid or a session id mismatch is no caller", () => {
		const none: Caller = { harness: null, id: null, name: null, role: "none" };
		expect(resolve({ name: "forge-1015" }, CLAUDE, { alive: false })).toEqual(
			none,
		);
		expect(
			resolve({ name: "forge-1015", sessionId: "another" }, CLAUDE),
		).toEqual(none);
		expect(resolve(null, CLAUDE)).toEqual(none);
	});

	test("a Codex thread is named from the index, or unnamed", () => {
		expect(
			resolve(
				null,
				{ CODEX_THREAD_ID: THREAD },
				{ codexNames: [[THREAD, "forge-1015"]] },
			),
		).toEqual({
			harness: "codex",
			id: THREAD,
			name: "forge-1015",
			role: "shepherd",
		});
		expect(
			resolve(null, { CODEX_THREAD_ID: THREAD }, { codexNames: [] }),
		).toEqual({
			harness: "codex",
			id: THREAD,
			name: null,
			role: "other",
			reason: "Codex thread has no name; use the rename dialog",
		});
	});

	test("both harness variables set is ambiguous", () => {
		expect(
			resolve(
				{ name: "forge-1015" },
				{ ...CLAUDE, CODEX_THREAD_ID: THREAD },
				{ codexNames: [[THREAD, "forge-1015"]] },
			),
		).toEqual({
			harness: null,
			id: null,
			name: null,
			role: "none",
			reason: "both CLAUDE_PID and CODEX_THREAD_ID are set; pass --session",
		});
	});

	// What each combination of Claude's and Codex's variables answers while agy's
	// are absent: a harness that is not there, or a stale one, hides no other.
	test("every combination of Claude and Codex variables, alone, both, empty and stale", () => {
		const { CLAUDE_PID, CLAUDE_CODE_SESSION_ID } = CLAUDE;
		const THREAD_SET = { CODEX_THREAD_ID: THREAD };
		const role = "shepherd";
		const claude = { harness: "claude", id: SESSION, name: "forge-1015", role };
		const codex = { harness: "codex", id: THREAD, name: "forge-1016", role };
		const none = { harness: null, id: null, name: null, role: "none" };
		const both = {
			...none,
			reason: "both CLAUDE_PID and CODEX_THREAD_ID are set; pass --session",
		};
		for (const [env, alive, expected] of [
			[CLAUDE, true, claude],
			[THREAD_SET, true, codex],
			[{ ...CLAUDE, ...THREAD_SET }, true, both],
			[{ ...CLAUDE, CODEX_THREAD_ID: "" }, true, claude],
			[{ CLAUDE_PID: "", CLAUDE_CODE_SESSION_ID: "" }, true, none],
			[{ CODEX_THREAD_ID: "" }, true, none],
			[
				{ CLAUDE_PID: "", CLAUDE_CODE_SESSION_ID: "", ...THREAD_SET },
				true,
				codex,
			],
			[{ CLAUDE_PID }, true, none],
			[{ CLAUDE_CODE_SESSION_ID }, true, none],
			[{ CLAUDE_PID, ...THREAD_SET }, true, codex],
			[{ CLAUDE_CODE_SESSION_ID, ...THREAD_SET }, true, codex],
			[CLAUDE, false, none],
			[{ ...CLAUDE, ...THREAD_SET }, false, codex],
			[
				{ ...CLAUDE, CLAUDE_CODE_SESSION_ID: "another", ...THREAD_SET },
				true,
				codex,
			],
			// Whitespace counts as absent beside agy's variables only.
			[{ ...CLAUDE, CLAUDE_PID: " " }, true, none],
			// Claude's own values are compared as they are, padding included.
			[{ ...CLAUDE, CLAUDE_PID: `${CLAUDE_PID} ` }, true, none],
			[
				{ ...CLAUDE, CLAUDE_CODE_SESSION_ID: `${CLAUDE_CODE_SESSION_ID} ` },
				true,
				none,
			],
			[{ ...CLAUDE, CODEX_THREAD_ID: " " }, true, both],
			[
				{ CODEX_THREAD_ID: " " },
				true,
				{
					harness: "codex",
					id: " ",
					name: null,
					role: "other",
					reason: "Codex thread has no name; use the rename dialog",
				},
			],
		] as [Record<string, string>, boolean, Caller][])
			expect(
				resolve({ name: "forge-1015" }, env, {
					alive,
					codexNames: [[THREAD, "forge-1016"]],
				}),
			).toEqual(expected);
	});

	// An agy shell carries its conversation's id. In a subagent the root is the
	// parent's, so a subagent counts as its parent. It never has a name here.
	test("agy's variables alone are that conversation, unnamed", () => {
		const agy = {
			harness: "antigravity",
			id: ROOT,
			name: null,
			role: "other",
			reason: "agy sessions state their name with --session",
		} as const;
		for (const env of [
			{
				ANTIGRAVITY_ROOT_CONVERSATION_ID: ROOT,
				ANTIGRAVITY_CONVERSATION_ID: "sub",
			},
			{ ANTIGRAVITY_ROOT_CONVERSATION_ID: ROOT },
			{ ANTIGRAVITY_CONVERSATION_ID: ROOT },
			{
				ANTIGRAVITY_ROOT_CONVERSATION_ID: "",
				ANTIGRAVITY_CONVERSATION_ID: ROOT,
			},
			// What the launcher leaves of the harness it was started from.
			{
				ANTIGRAVITY_CONVERSATION_ID: ROOT,
				CLAUDE_PID: "",
				CLAUDE_CODE_SESSION_ID: "",
				CODEX_THREAD_ID: "",
			},
			// Whitespace is as absent as nothing.
			{
				ANTIGRAVITY_ROOT_CONVERSATION_ID: " \t\n",
				ANTIGRAVITY_CONVERSATION_ID: ROOT,
			},
			{ ANTIGRAVITY_CONVERSATION_ID: ROOT, CLAUDE_PID: " " },
			{ ANTIGRAVITY_CONVERSATION_ID: ROOT, CLAUDE_CODE_SESSION_ID: "\n" },
			{ ANTIGRAVITY_CONVERSATION_ID: ROOT, CODEX_THREAD_ID: "\t" },
		] as Record<string, string>[])
			expect(resolve({ name: "forge-1015" }, env)).toEqual(agy);
		for (const blank of ["", " "])
			expect(
				resolve(
					{ name: "forge-1015" },
					{
						...CLAUDE,
						ANTIGRAVITY_ROOT_CONVERSATION_ID: blank,
						ANTIGRAVITY_CONVERSATION_ID: blank,
					},
				).name,
			).toBe("forge-1015");
	});

	// Nothing in the variables says which harness is the inner one, so a guess
	// could write the record as another session. Presence decides, not whether
	// the Claude session is found: a stale one is still a second harness.
	test("agy's variables beside another harness's are nobody", () => {
		for (const agy of [
			{ ANTIGRAVITY_ROOT_CONVERSATION_ID: ROOT },
			{ ANTIGRAVITY_CONVERSATION_ID: ROOT },
		] as Record<string, string>[])
			for (const [env, harnesses] of [
				[CLAUDE, "Claude and Antigravity"],
				[{ CLAUDE_PID: "4242" }, "Claude and Antigravity"],
				[{ CLAUDE_CODE_SESSION_ID: SESSION }, "Claude and Antigravity"],
				[{ CLAUDE_PID: "not a pid" }, "Claude and Antigravity"],
				[{ CODEX_THREAD_ID: THREAD }, "Codex and Antigravity"],
				[
					{ ...CLAUDE, CODEX_THREAD_ID: THREAD },
					"Claude, Codex and Antigravity",
				],
			] as [Record<string, string>, string][])
				for (const alive of [true, false])
					expect(
						resolve(
							{ name: "forge-1015" },
							{ ...agy, ...env },
							{ alive, codexNames: [[THREAD, "forge-1015"]] },
						),
					).toEqual({
						harness: null,
						id: null,
						name: null,
						role: "none",
						reason: `session variables of ${harnesses} are set; pass --session`,
					});
	});

	test("an empty environment is no caller", () => {
		expect(resolve({ name: "forge-1015" }, {})).toEqual({
			harness: null,
			id: null,
			name: null,
			role: "none",
		});
	});
});
