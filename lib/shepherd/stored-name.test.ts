import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readCheckpoint } from "./checkpoint";
import { type CheckpointOptions, runCheckpoint } from "./checkpoint-command";
import { captureState } from "./checkpoint-write";
import { fakeClock, fakeToolEnv, makeTree, testConfig } from "./test-support";

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

const SESSION = "0f3c2a71-5b2e-4a8e-9d55-3f1e2b9c7a10";
const THREAD = "01a0d582-7c41-4f3e-8a2b-9e1d0c3b4a55";
const CLAUDE_NAME = "forge-1015";
const CODEX_NAME = "forge-1016";

/** The variables that make the fixture's command run in each harness's shell. */
const CLAUDE = { CLAUDE_PID: "4242", CLAUDE_CODE_SESSION_ID: SESSION };
const CODEX = { CODEX_THREAD_ID: THREAD };
const NOBODY = {};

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
	/** Every file of the record with its bytes. */
	const record = () =>
		Object.fromEntries(
			readdirSync(state, { recursive: true, withFileTypes: true })
				.filter((entry) => entry.isFile())
				.map((entry) => join(entry.parentPath, entry.name))
				.sort()
				.map((path) => [path, readFileSync(path, "utf8")]),
		);
	return { dir, home, state, put, run, apply, text, checkpoint, record };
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
