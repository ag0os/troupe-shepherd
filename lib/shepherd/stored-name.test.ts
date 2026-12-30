import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readCheckpoint } from "./checkpoint";
import { type CheckpointOptions, runCheckpoint } from "./checkpoint-command";
import { captureState } from "./checkpoint-write";
import { withStateLock } from "./lock";
import { fakeClock, fakeToolEnv, makeTree, testConfig } from "./test-support";

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

const SESSION = "0f3c2a71-5b2e-4a8e-9d55-3f1e2b9c7a10";
const THREAD = "01a0d582-7c41-4f3e-8a2b-9e1d0c3b4a55";
const AGY = "7c0e6f52-93aa-4c1b-8f4d-2b6d1e0a9c33";
const OTHER_AGY = "b41d7e08-2c6f-4d3a-a1f9-5e8c7b6a0d12";
const CLAUDE_NAME = "forge-1015";
const CODEX_NAME = "forge-1016";

/** The variables that make the fixture's command run in each harness's shell. */
const CLAUDE = { CLAUDE_PID: "4242", CLAUDE_CODE_SESSION_ID: SESSION };
const CODEX = { CODEX_THREAD_ID: THREAD };
const NOBODY = {};
const agy = (id: string) => ({ ANTIGRAVITY_CONVERSATION_ID: id });

type Run = Partial<CheckpointOptions> & { env?: Record<string, string> };

/**
 * A workspace with prefix forge, a Claude session named CLAUDE_NAME in the
 * registry and a Codex thread named CODEX_NAME in the index. `env` says which
 * of them runs a command.
 */
function fixture() {
	const tree = makeTree({
		"forge/.shepherd/CURRENT.md":
			"# Current\nUpdated: 2026-10-15 09:00, forge-1001\n\nPreserve this important line\n",
		"forge/.shepherd/journal.md": "## 2026-10-15\n- 09:00 started\n",
		"home/.codex/session_index.jsonl": `${JSON.stringify({ id: THREAD, thread_name: CODEX_NAME })}\n`,
	});
	cleanups.push(tree.cleanup);
	const dir = join(tree.root, "forge");
	const home = join(tree.root, "home");
	const state = join(dir, ".shepherd");
	const workspace = { name: "forge", dir, state };
	const put = (path: string, text: string) => {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
	};
	put(
		join(home, ".claude/sessions/4242.json"),
		JSON.stringify({
			pid: 4242,
			sessionId: SESSION,
			name: CLAUDE_NAME,
			nameSource: "user",
			cwd: dir,
			status: "busy",
		}),
	);
	const toolEnv = (env: Record<string, string>) =>
		fakeToolEnv({
			home,
			cwd: dir,
			env,
			clock: fakeClock("2026-10-15T13:52:13Z").clock,
			alivePids: [process.pid, 4242],
		});
	const config = testConfig({ sessionPrefix: "forge" });
	const run = ({ env = NOBODY, ...options }: Run) =>
		runCheckpoint(workspace, toolEnv(env), config, false, {
			apply: false,
			json: false,
			...options,
		});
	const apply = (options: Run) =>
		run({
			apply: true,
			token: captureState(workspace, toolEnv(options.env ?? NOBODY)).token,
			...options,
		});
	const text = () => readFileSync(join(state, "checkpoint.json"), "utf8");
	const checkpoint = () => {
		const read = readCheckpoint(state);
		if (read.status !== "ok") throw new Error("no valid checkpoint");
		return read.checkpoint;
	};
	/** Every file of the record with its bytes, a held lock aside. */
	const record = () =>
		Object.fromEntries(
			readdirSync(state, { recursive: true, withFileTypes: true })
				.filter((entry) => entry.isFile())
				.map((entry) => join(entry.parentPath, entry.name))
				.filter((path) => !path.startsWith(join(state, ".state.lock")))
				.sort()
				.map((path) => [path, readFileSync(path, "utf8")]),
		);
	return {
		dir,
		home,
		state,
		put,
		toolEnv,
		run,
		apply,
		text,
		checkpoint,
		record,
	};
}

/** What `checkpoint.json` holds for the fixture's record, its time aside. */
const written = (session: string, currentHash: string) => `{
  "schema": 1,
  "revision": 1,
  "written": "TIME",
  "session": "${session}",
  "snapshot": "checkpoints/CURRENT.r1",
  "journal": {
    "from": "102ed5696b",
    "to": "102ed5696b",
    "count": 1,
    "day": "2026-10-15",
    "text": "09:00 started"
  },
  "files": {
    "CURRENT.md": "sha256:${currentHash}",
    "MEMORY.md": null,
    "docs/INDEX.md": null,
    "pending.md": null,
    "charter.md": null
  },
  "evidence": {},
  "evidenceLines": {}
}
`;

describe("what a caller that is not agy writes", () => {
	// The record of a workspace agy never certifies does not change by a byte.
	for (const [harness, env, session, name, hash] of [
		[
			"Claude",
			CLAUDE,
			undefined,
			CLAUDE_NAME,
			"fba39997808b319c126275426dbd9859a731ff24e9d0b4f7c32bc2f7dd5cb0f7",
		],
		[
			"Codex",
			CODEX,
			undefined,
			CODEX_NAME,
			"f6a70e424d247e4a57108942c5c1db7865f1ee2d3f0e7a373adbc43421f91710",
		],
		[
			"unknown",
			NOBODY,
			"forge-1017",
			"forge-1017",
			"d8ceee29461b2f2d0d86292010f0c835ee31aaa3e0340ca9627ed898409183f3",
		],
		[
			"Claude with --session",
			CLAUDE,
			" x ",
			" x ",
			"caf3353be8b524f69d5114d9c52c8f2a201046c3c8f5a39db907be55eab612e6",
		],
	] as [string, Record<string, string>, string | undefined, string, string][])
		test(`${harness}: the exact checkpoint.json`, async () => {
			const f = fixture();
			expect((await f.apply({ env, session })).code).toBe(0);
			expect(f.text().replace(/"written": "[^"]+"/, '"written": "TIME"')).toBe(
				written(name, hash),
			);
		});
});

describe("the reader", () => {
	// An older binary reads a newer record as this one reads a field it lacks.
	test("accepts a field it does not know", async () => {
		const f = fixture();
		await f.apply({ session: "forge-1017" });
		f.put(
			join(f.state, "checkpoint.json"),
			JSON.stringify({ ...JSON.parse(f.text()), later: { any: ["thing"] } }),
		);
		expect(readCheckpoint(f.state).status).toBe("ok");
	});
});

describe("the conversation id in the checkpoint", () => {
	// The root is the parent's conversation, so a subagent writes its parent's.
	test("an agy caller's root id is written after the name, else its own id", async () => {
		for (const env of [
			{ ...agy("sub"), ANTIGRAVITY_ROOT_CONVERSATION_ID: AGY },
			agy(AGY),
		]) {
			const f = fixture();
			expect((await f.apply({ env, session: "forge-1017" })).code).toBe(0);
			expect(f.text()).toContain(
				`  "session": "forge-1017",\n  "agyConversation": "${AGY}",\n  "snapshot"`,
			);
		}
	});

	test("an id without the shape of one is not written, and the name is not called tied", async () => {
		for (const id of ["a b", "a_b", "a".repeat(65), `${AGY}\n`]) {
			const f = fixture();
			const applied = await f.apply({ env: agy(id), session: "forge-1017" });
			expect(applied.code).toBe(0);
			expect(applied.text).not.toContain("now tied");
			expect(f.text()).not.toContain("agyConversation");
		}
	});

	// It says who wrote this checkpoint, so the next writer does not inherit it.
	test("no other caller carries it over", async () => {
		for (const [env, session] of [
			[CLAUDE, undefined],
			[CODEX, undefined],
			[NOBODY, "forge-1018"],
			[{ ...agy(AGY), ...CLAUDE }, "forge-1018"],
		] as [Record<string, string>, string | undefined][]) {
			const f = fixture();
			await f.apply({ env: agy(AGY), session: "forge-1017" });
			expect((await f.apply({ env, session })).code).toBe(0);
			expect(f.checkpoint().revision).toBe(2);
			expect(f.text()).not.toContain("agyConversation");
		}
	});

	// An invalid checkpoint loses the journal boundary, too much for a side field.
	test("a malformed value reads as absent and leaves the checkpoint valid", async () => {
		for (const value of [null, 7, "", "a b", "a".repeat(65), {}, [AGY]]) {
			const f = fixture();
			await f.apply({ session: "forge-1017" });
			f.put(
				join(f.state, "checkpoint.json"),
				JSON.stringify({ ...JSON.parse(f.text()), agyConversation: value }),
			);
			expect(f.checkpoint().revision).toBe(1);
			expect(f.checkpoint()).not.toHaveProperty("agyConversation");
		}
	});
});

const STORED = "forge-1227";
const ANOTHER = "forge-1228";
type Case = [
	row: string,
	stored: Run,
	caller: Record<string, string>,
	stated: string,
];
const byAgy: Run = { env: agy(AGY), session: STORED };
const byNobody: Run = { session: STORED };
const tangled = { ...agy(AGY), ...CLAUDE };

const accepted: Case[] = [
	["1: the stored name, the stored conversation", byAgy, agy(AGY), STORED],
	["5: the stored name without an id, Claude", byNobody, CLAUDE, STORED],
	["5: the stored name without an id, Codex", byNobody, CODEX, STORED],
	["5: the stored name without an id, nobody", byNobody, NOBODY, STORED],
	[
		"5: the stored name without an id, two harnesses",
		byNobody,
		tangled,
		STORED,
	],
	["7: another name, another agy", byAgy, agy(OTHER_AGY), ANOTHER],
	["7: another name, no id stored, agy", byNobody, agy(AGY), ANOTHER],
	["8: another name, Claude", byAgy, CLAUDE, ANOTHER],
	["8: another name, Codex", byAgy, CODEX, ANOTHER],
	["8: another name, nobody", byAgy, NOBODY, ANOTHER],
];
const refused: Case[] = [
	["2: the stored name, another agy", byAgy, agy(OTHER_AGY), STORED],
	["2: the same, padded", byAgy, agy(OTHER_AGY), ` ${STORED}\t`],
	[
		"2: the same, stored padded",
		{ ...byAgy, session: ` ${STORED} ` },
		agy(OTHER_AGY),
		STORED,
	],
	["2: the stored name, an unreadable agy id", byAgy, agy("a b"), STORED],
	["3: the stored name without an id, agy", byNobody, agy(AGY), STORED],
	["3: the same, an unreadable agy id", byNobody, agy("a b"), STORED],
	["3: the same, padded", byNobody, agy(AGY), `${STORED} `],
	["4: the stored name, Claude", byAgy, CLAUDE, STORED],
	["4: the stored name, Codex", byAgy, CODEX, STORED],
	["4: the stored name, nobody", byAgy, NOBODY, STORED],
	["4: the stored name, two harnesses", byAgy, tangled, STORED],
	["6: another name, the stored conversation", byAgy, agy(AGY), ANOTHER],
];

/** A record certified as `stored` says, with a CURRENT line dropped since. */
async function certified(stored: Run) {
	const f = fixture();
	expect((await f.apply(stored)).code).toBe(0);
	f.put(
		join(f.state, "CURRENT.md"),
		"# Current\nUpdated: 2026-10-15 09:00, forge-1001\n",
	);
	return f;
}
const ACCEPT = { acceptDropped: "retired" };

describe("who may certify under a name (the table of docs/SHEPHERD.md)", () => {
	for (const [row, stored, env, session] of accepted)
		test(`accepts ${row}`, async () => {
			const f = await certified(stored);
			const before = f.record();
			// Nothing to claim, so the flag cannot become a habit.
			const claim = { env, session, claimName: true };
			const claimed = await f.apply({ ...claim, ...ACCEPT });
			expect(claimed).toMatchObject({ code: 1, stream: "stderr" });
			expect(claimed.text).toContain("nothing to claim");
			const dryClaim = await f.run(claim);
			expect(dryClaim.code).toBe(1);
			expect(dryClaim.text).toEndWith(claimed.text);
			expect(dryClaim.text).not.toContain("--apply");
			expect(f.record()).toEqual(before);

			expect((await f.run({ env, session })).code).toBe(0);
			const applied = await f.apply({ env, session, ...ACCEPT });
			expect(applied.code).toBe(0);
			expect(f.checkpoint().session).toBe(session);
			expect(applied.text.includes("now tied to this conversation")).toBe(
				row.startsWith("7"),
			);
		});

	for (const [row, stored, env, session] of refused)
		test(`refuses ${row}, until it is claimed`, async () => {
			const f = await certified(stored);
			const before = f.record();
			const apply = await f.apply({ env, session, ...ACCEPT });
			expect(apply).toMatchObject({ code: 1, stream: "stderr" });
			expect(f.record()).toEqual(before);

			expect(apply.text).toContain("revision 1");
			expect(apply.text).toContain("Nothing was written.");
			expect(apply.text).toContain("never one from the record");
			expect(apply.text).toContain("ask the user");
			expect(apply.text).toContain("--claim-name");
			// The dry run refuses too, so the flag on the apply alone leads nowhere,
			// and the flag without the stated name has nothing to claim.
			expect(apply.text).toContain(
				"journal that yes, run the dry run again and then the apply, both with the flag and with any --session you gave. If you cannot ask,",
			);
			// Only a caller that can store no id meets this at every checkpoint.
			expect(apply.text.includes("conversation id cannot be read")).toBe(
				row.includes("unreadable"),
			);
			// A finished command would be pasted without the user's yes.
			expect(apply.text).not.toMatch(
				/--session \S*\d|--apply|--token|shepherd tool/,
			);

			// The dry run gives the verdict of the apply, and no token to go on with.
			const dry = await f.run({ env, session });
			expect(dry.code).toBe(1);
			expect(dry.text).toEndWith(apply.text);
			expect(dry.text).not.toContain("--apply");
			const json = JSON.parse((await f.run({ env, session, json: true })).text);
			expect(json.refused).toBe(apply.text);
			expect(json).not.toHaveProperty("token");
			expect(json).not.toHaveProperty("apply");

			const claim = { env, session, claimName: true };
			const dryClaim = await f.run(claim);
			expect(dryClaim.code).toBe(0);
			expect(dryClaim.text).toContain(" --claim-name");
			expect(f.record()).toEqual(before);
			const claimed = await f.apply({ ...claim, ...ACCEPT });
			expect(claimed.code).toBe(0);
			expect(claimed.text).toContain("claimed from revision 1");
			expect(f.checkpoint().session).toBe(session);
			expect(f.checkpoint().revision).toBe(2);
		});

	// A Claude session takes its name from its harness, so it states none.
	test("refuses a Claude session whose own name is stored with an agy id", async () => {
		const f = await certified({ env: agy(AGY), session: CLAUDE_NAME });
		const before = f.record();
		expect((await f.apply({ env: CLAUDE, ...ACCEPT })).code).toBe(1);
		expect((await f.run({ env: CLAUDE })).code).toBe(1);
		expect(f.record()).toEqual(before);
		const claim = { env: CLAUDE, claimName: true };
		expect((await f.run(claim)).text).not.toContain("--session <");
		expect((await f.apply({ ...claim, ...ACCEPT })).code).toBe(0);
		expect(f.text()).not.toContain("agyConversation");
	});

	// It stores no id, so its own checkpoint holds the name against it.
	test("an agy caller with an unreadable id is refused again after a claim, and told so", async () => {
		const f = fixture();
		const caller = { env: agy("a b"), session: STORED };
		expect((await f.apply(caller)).code).toBe(0);
		for (const revision of [1, 2]) {
			const before = f.record();
			const refusal = await f.apply(caller);
			expect(refusal.code).toBe(1);
			expect(refusal.text).toContain(`revision ${revision} holds the name`);
			expect(refusal.text).toContain(
				"conversation id cannot be read: this refusal repeats at every checkpoint until it can",
			);
			expect(f.record()).toEqual(before);
			expect((await f.apply({ ...caller, claimName: true })).code).toBe(0);
		}
	});

	test("an id matches only when it is equal, the root's before its own", async () => {
		const root = (id: string, own: string) => ({
			...agy(own),
			ANTIGRAVITY_ROOT_CONVERSATION_ID: id,
		});
		for (const [env, code] of [
			[agy(AGY.slice(0, 8)), 1],
			[agy(`${AGY}0`), 1],
			[agy(AGY.toUpperCase()), 1],
			[root(" \t", AGY), 0],
			[root("a b", AGY), 1],
			[root(OTHER_AGY, AGY), 1],
		] as const) {
			const f = fixture();
			await f.apply(byAgy);
			const before = f.record();
			expect((await f.run({ env, session: STORED })).code).toBe(code);
			expect((await f.apply({ env, session: STORED })).code).toBe(code);
			if (code === 1) expect(f.record()).toEqual(before);
			else expect(f.checkpoint().agyConversation).toBe(AGY);
		}
	});

	// Only the identity moves: a new revision would refuse the apply by itself.
	test("judges the name on disk once the lock is held, not before the wait", async () => {
		for (const [now, env, code] of [
			[OTHER_AGY, agy(AGY), 1],
			[OTHER_AGY, agy(OTHER_AGY), 0],
		] as const) {
			const f = fixture();
			await f.apply(byAgy);
			let waiting: ReturnType<typeof f.apply> | undefined;
			let settled = false;
			let before = {};
			await withStateLock(f.state, f.toolEnv(NOBODY), async () => {
				waiting = f.apply({ env, session: STORED });
				waiting.finally(() => {
					settled = true;
				});
				await new Promise((done) => setTimeout(done, 20));
				expect(settled).toBe(false);
				f.put(join(f.state, "checkpoint.json"), f.text().replace(AGY, now));
				before = f.record();
			});
			const applied = await waiting;
			expect(applied?.code).toBe(code);
			if (code === 1) {
				expect(applied?.text).toContain(
					"this session is not that conversation",
				);
				expect(f.record()).toEqual(before);
			}
		}
	});

	test("--claim-name lifts neither a stale token nor unaccepted dropped lines", async () => {
		const f = await certified(byAgy);
		const claim = { env: agy(OTHER_AGY), session: STORED, claimName: true };
		const before = f.record();
		const dropped = await f.apply(claim);
		expect(dropped.code).toBe(1);
		expect(dropped.text).toContain("Preserve this important line");
		expect(f.record()).toEqual(before);
		const stale = await f.apply({
			...claim,
			...ACCEPT,
			token: "r1-000000000000",
		});
		expect(stale.code).toBe(1);
		expect(stale.text).toContain("state changed since the dry run");
		expect(f.record()).toEqual(before);
	});

	test("the claim line prints the name without the spaces around it", async () => {
		const f = fixture();
		await f.apply({ ...byAgy, session: ` ${STORED} ` });
		const claimed = await f.apply({
			env: agy(OTHER_AGY),
			session: STORED,
			claimName: true,
		});
		expect(claimed.text).toContain(
			`name claimed from revision 1, certified as ${STORED}\n`,
		);
	});

	// This caller has a name already, so each line must tell the two names apart.
	test("the stored conversation claims another name, and is told both", async () => {
		const f = fixture();
		await f.apply(byAgy);
		const claim = { env: agy(AGY), session: ANOTHER, claimName: true };
		// Run without --session, the command would claim the name it has.
		expect((await f.run(claim)).text).toContain(
			" --session <your session name> --claim-name",
		);
		const { text } = await f.apply(claim);
		expect(text.split("\n")).toEqual(
			expect.arrayContaining([
				`writer: ${ANOTHER} (--session; the calling session is ${STORED})`,
				`name claimed from revision 1, certified as ${STORED}`,
				`the name ${ANOTHER} is now tied to this conversation`,
			]),
		);
	});

	// Only the last writer's name is held: a handoff frees the one before it.
	test("a name from two writers back is free", async () => {
		const f = fixture();
		await f.apply(byAgy);
		await f.apply({ env: agy(OTHER_AGY), session: ANOTHER });
		expect((await f.apply({ session: STORED })).code).toBe(0);
	});

	// The file still says who wrote it when only its snapshot is gone.
	test("a lost snapshot does not free the name; a file that is no checkpoint does", async () => {
		const f = fixture();
		await f.apply(byAgy);
		f.put(join(f.state, "checkpoints/CURRENT.r1"), "not what was certified");
		const other = { env: agy(OTHER_AGY), session: STORED };
		expect((await f.apply(other)).text).toContain("--claim-name");
		expect((await f.run(other)).code).toBe(1);
		f.put(join(f.state, "checkpoint.json"), "{}");
		expect((await f.apply(other)).code).toBe(0);
	});
});

describe("the name comes back to the stored conversation", () => {
	test("it certifies without --session, and the dry run says which name and why", async () => {
		const f = fixture();
		await f.apply(byAgy);
		const env = agy(AGY);
		const dry = await f.run({ env });
		expect(dry.code).toBe(0);
		expect(dry.text).toContain(
			`writer: ${STORED} (antigravity, ${AGY.slice(0, 8)}; the name this conversation certified revision 1 with)`,
		);
		expect(dry.text).not.toContain("--session");
		const applied = await f.apply({ env });
		expect(applied.code).toBe(0);
		expect(applied.text).toContain(`writer: ${STORED}`);
		expect(applied.text).not.toContain("--session");
		expect(applied.text).not.toContain("tied");
		expect(f.checkpoint()).toMatchObject({
			revision: 2,
			session: STORED,
			agyConversation: AGY,
		});
	});

	test("it comes back without the spaces it was stored with", async () => {
		const f = fixture();
		await f.apply({ ...byAgy, session: ` ${STORED} ` });
		expect((await f.apply({ env: agy(AGY) })).code).toBe(0);
		expect(f.checkpoint().session).toBe(STORED);
	});

	// A placeholder is no name, so it is not judged as another one.
	test("a dry run with a placeholder --session is the one without", async () => {
		const f = fixture();
		await f.apply(byAgy);
		const env = agy(AGY);
		const dry = await f.run({ env, session: "<your session name>" });
		expect(dry.code).toBe(0);
		expect(dry).toEqual(await f.run({ env }));
	});

	// As a Codex name, by the prefix alone.
	test("a stored name without the workspace's prefix still needs --session", async () => {
		const f = fixture();
		await f.apply({ env: agy(AGY), session: "helper" });
		const before = f.record();
		const applied = await f.apply({ env: agy(AGY) });
		expect(applied.code).toBe(1);
		expect(f.record()).toEqual(before);
		expect(applied.text).toContain("helper is not this workspace's Shepherd");
		// With the flag the dry run says so too, not that there is nothing to claim.
		const claim = await f.run({ env: agy(AGY), claimName: true });
		expect(claim.code).toBe(1);
		expect(claim.text).toEndWith(applied.text);
	});

	// To be offered the last writer's name is to be invited to take it.
	test("no other caller is given the stored name", async () => {
		const f = fixture();
		await f.apply(byAgy);
		const before = f.record();
		for (const env of [agy(OTHER_AGY), agy("a b"), NOBODY, tangled]) {
			const dry = await f.run({ env });
			expect(dry.text).toContain("writer: none (");
			expect(dry.text).toContain("--session <your session name>");
			const applied = await f.apply({ env });
			expect(applied.code).toBe(1);
			expect(applied.text).not.toContain(STORED);
			expect(f.record()).toEqual(before);
		}
	});

	// Claiming is for a stated name; without one there is nothing to judge.
	test("--claim-name without a name is refused as the unnamed session is", async () => {
		const f = fixture();
		await f.apply(byAgy);
		const before = f.record();
		const claim = { env: agy(OTHER_AGY), claimName: true };
		const applied = await f.apply(claim);
		expect(applied.code).toBe(1);
		expect(applied.text).toContain("pass --session <name>");
		const dry = await f.run(claim);
		expect(dry.code).toBe(1);
		expect(dry.text).toEndWith(applied.text);
		expect(f.record()).toEqual(before);
	});
});
