import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkWorkspace } from "./check";
import { runCheckpoint } from "./checkpoint-command";
import { captureState } from "./checkpoint-write";
import { runningSessions } from "./sessions";
import { runStart } from "./start";
import { renderStatus, statusReport } from "./status-render";
import {
	fakeToolEnv,
	jsonCommandResult,
	makeTree,
	testConfig,
} from "./test-support";
import { runTool } from "./tool";
import { discoverTree } from "./tree";

const IDENTITY_SESSION = "0f3c2a71-5b2e-4a8e-9d55-3f1e2b9c7a10";

/**
 * A workspace in directory forge with prefix fg, so the prefix cannot come
 * from the directory name, whose CURRENT lists `listed` live and
 * names it on the Updated: line, certified by `writer`, while the Claude
 * registry runs `running` in the workspace as pid 4242, the caller.
 */
async function identityFixture({
	listed,
	writer,
	running,
	extraRunning = [],
	herdrAgents,
}: {
	listed: string;
	writer: string;
	running: string;
	extraRunning?: { pid: number; name: string; cwd?: string }[];
	herdrAgents?: (dir: string) => unknown[];
}) {
	const tree = makeTree({
		"xdg/shepherd/config.json": "{}",
		"forge/.shepherd/charter.md": "# forge\n",
		"forge/.shepherd/config.json": '{"sessionPrefix":"fg"}',
		"forge/.shepherd/journal.md": "## 2026-10-15\n- 09:00 started\n",
		"forge/.shepherd/CURRENT.md": `# Current\nUpdated: 2026-10-15 09:00, ${listed}\n\n## Items\n- **NEXT** carry on\n\n## Live sessions\n- ${listed}: Claude Code, Shepherd\n`,
	});
	const dir = join(tree.root, "forge");
	const home = join(tree.root, "home");
	const workspace = { name: "forge", dir, state: join(dir, ".shepherd") };
	const config = testConfig({ sessionPrefix: "fg" });
	const quiet = fakeToolEnv({ home, cwd: dir });
	const certified = await runCheckpoint(workspace, quiet, config, false, {
		apply: true,
		token: captureState(workspace, quiet).token,
		session: writer,
		json: false,
	});
	if (certified.code !== 0) throw new Error(certified.text);
	const sessions = join(home, ".claude", "sessions");
	mkdirSync(sessions, { recursive: true });
	const entries = [
		{ pid: 4242, name: running, sessionId: IDENTITY_SESSION, cwd: dir },
		...extraRunning.map((entry) => ({
			sessionId: `session-${entry.pid}`,
			cwd: dir,
			...entry,
		})),
	];
	for (const entry of entries)
		writeFileSync(
			join(sessions, `${entry.pid}.json`),
			JSON.stringify({ status: "idle", nameSource: "user", ...entry }),
		);
	const env = fakeToolEnv({
		home,
		cwd: dir,
		alivePids: entries.map(({ pid }) => pid),
		env: {
			XDG_CONFIG_HOME: join(tree.root, "xdg"),
			CLAUDE_PID: "4242",
			CLAUDE_CODE_SESSION_ID: IDENTITY_SESSION,
			...(herdrAgents ? { HERDR_ENV: "1", TERM_PROGRAM: "herdr" } : {}),
		},
		runCommand: async () =>
			jsonCommandResult({ result: { agents: herdrAgents?.(dir) ?? [] } }),
	});
	return { ...tree, dir, home, workspace, config, env };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

type Fixture = Awaited<ReturnType<typeof identityFixture>>;
async function fixture(args: Parameters<typeof identityFixture>[0]) {
	const f = await identityFixture(args);
	cleanups.push(f.cleanup);
	return f;
}
const PREDECESSOR = {
	listed: "fg-1014",
	writer: "fg-1014",
	running: "fg-1015",
};

function identityFindings(f: Fixture) {
	return checkWorkspace(
		f.workspace,
		discoverTree(f.dir),
		f.config,
		f.env.now,
		f.home,
		f.env,
	)
		.filter(({ code }) => code.startsWith("session-"))
		.map(({ level, code, file, line, message }) => ({
			level,
			code,
			file,
			line,
			message,
		}));
}
const asFindings = (
	drift: { code: string; line?: number; message: string }[],
) =>
	drift.map(({ code, line, message }) => ({
		level: "warn",
		code,
		file: "CURRENT.md",
		line,
		message,
	}));

describe("acceptance 2: a predecessor listed while another Shepherd runs", () => {
	test("check warns, naming both sessions", async () => {
		const findings = identityFindings(await fixture(PREDECESSOR));
		expect(findings.map(({ code }) => code)).toEqual([
			"session-unrecorded",
			"session-gone",
		]);
		for (const { message } of findings) {
			expect(message).toContain("fg-1014");
			expect(message).toContain("fg-1015");
		}
	});

	// AG5: plain check reads the Claude registry only, which never holds agy.
	test("check gives no session-gone for a listed agy session", async () => {
		const f = await fixture(PREDECESSOR);
		writeFileSync(
			join(f.workspace.state, "CURRENT.md"),
			"Updated: 2026-10-15 09:00, fg-1015\n\n## Items\n\n## Live sessions\n- fg-1014: agy, Gemini Hydrogen, Shepherd\n",
		);
		expect(identityFindings(f)).toEqual([]);
	});

	// AG20: plain check cannot judge a name whose line names no harness, and
	// asks for the harness instead of calling the session gone.
	test("check gives session-harness-missing for a listed name with no harness", async () => {
		const f = await fixture(PREDECESSOR);
		writeFileSync(
			join(f.workspace.state, "CURRENT.md"),
			"Updated: 2026-10-15 09:00, fg-1015\n\n## Items\n\n## Live sessions\n- fg-1014: Gemini Hydrogen\n- fg-1015: Opus\n- fix-login\n- fg-helper-1 subagent\n",
		);
		expect(identityFindings(f)).toEqual([
			{
				level: "warn",
				code: "session-harness-missing",
				file: "CURRENT.md",
				line: 6,
				message:
					"fg-1014 (CURRENT.md:6): its first field after the name does not read as one harness, so its end cannot be judged; write claude, codex or agy first, then a comma",
			},
		]);
	});

	// AG28: to say that a line names no harness takes no registry, so check says
	// it with the registry unread, and says nothing else about sessions then.
	test("check gives session-harness-missing alone when the Claude registry cannot be read", async () => {
		const f = await fixture(PREDECESSOR);
		writeFileSync(
			join(f.workspace.state, "CURRENT.md"),
			"Updated: 2026-10-15 09:00, fg-1015\n\n## Items\n\n## Live sessions\n- fg-1014: Gemini Hydrogen\n- fg-1013: Claude Code, Opus\n- fg-1012: Codex\n- fg-1011: agy\n",
		);
		rmSync(join(f.home, ".claude", "sessions"), { recursive: true });
		expect(identityFindings(f).map(({ code, line }) => [code, line])).toEqual([
			["session-harness-missing", 6],
		]);
	});

	// AG30: the message is true of a line whose first field names two harnesses
	// and of one that names it after other words, not only of one with none.
	test("the harness finding does not say that a line with a harness word names none", async () => {
		const f = await fixture(PREDECESSOR);
		for (const line of [
			"agy (Claude Sonnet 4.6), item x",
			"runs on agy, Gemini",
			"Opus, item x",
		]) {
			writeFileSync(
				join(f.workspace.state, "CURRENT.md"),
				`Updated: 2026-10-15 09:00, fg-1015\n\n## Items\n\n## Live sessions\n- fg-1014: ${line}\n`,
			);
			expect(identityFindings(f).map(({ message }) => message)).toEqual([
				"fg-1014 (CURRENT.md:6): its first field after the name does not read as one harness, so its end cannot be judged; write claude, codex or agy first, then a comma",
			]);
		}
	});

	test("tool start shows the warnings under Check", async () => {
		const f = await fixture(PREDECESSOR);
		const start = runStart(f.workspace, discoverTree(f.dir), f.env, f.config, {
			json: false,
			today: f.env.now,
		});
		const check = start.text.slice(start.text.indexOf("## Check"));
		expect(check).toContain("fg-1015 is running here but the record names");
		expect(check).toContain("fg-1014 is listed live");
	});

	test("status reports the same drift and gone names", async () => {
		const f = await fixture(PREDECESSOR);
		const tree = discoverTree(f.dir);
		const report = statusReport(
			tree.workspaces,
			tree,
			await runningSessions(f.env, f.config),
			f.home,
			new Map([[f.dir, f.config]]),
		);
		const live = report.workspaces[0]?.live;
		const findings = identityFindings(f);
		expect(asFindings(live?.drift ?? [])).toEqual(findings);
		expect(live?.gone.map(({ name }) => name)).toEqual(
			findings
				.filter(({ code }) => code === "session-gone")
				.map(() => "fg-1014"),
		);
		expect(renderStatus(report, f.home)).toContain(
			"  DRIFT     fg-1015 is running here",
		);
	});

	test("query sessions reports the caller and the same drift", async () => {
		const f = await fixture(PREDECESSOR);
		const output = await runTool(["query", "sessions"], { json: true }, f.env);
		const json = JSON.parse(output.text);
		expect(json.caller).toEqual({
			harness: "claude",
			id: IDENTITY_SESSION,
			name: "fg-1015",
			role: "shepherd",
		});
		expect(asFindings(json.drift)).toEqual(identityFindings(f));
		const text = await runTool(["query", "sessions"], {}, f.env);
		expect(text.text).toContain("caller: fg-1015 (shepherd)");
		expect(text.text).toContain("drift session-gone fg-1014");
	});

	// A resume needs the whole id, so both forms print it.
	test("query sessions shows an agy caller by its conversation id", async () => {
		const f = await fixture(PREDECESSOR);
		const env = {
			...f.env,
			env: {
				XDG_CONFIG_HOME: f.env.env.XDG_CONFIG_HOME,
				ANTIGRAVITY_ROOT_CONVERSATION_ID: IDENTITY_SESSION,
			},
		};
		const json = await runTool(["query", "sessions"], { json: true }, env);
		expect(JSON.parse(json.text).caller).toEqual({
			harness: "antigravity",
			id: IDENTITY_SESSION,
			name: null,
			role: "other",
			reason: "agy sessions state their name with --session",
		});
		const text = await runTool(["query", "sessions"], {}, env);
		expect(text.text).toContain(
			`\ncaller: none (other, antigravity ${IDENTITY_SESSION})\n`,
		);
	});

	// The id gives the last writer its name back; it is offered to nobody else.
	test("query sessions names an agy caller only when its conversation wrote the checkpoint", async () => {
		const f = await fixture(PREDECESSOR);
		const as = (id: string) => ({
			...f.env,
			env: {
				XDG_CONFIG_HOME: f.env.env.XDG_CONFIG_HOME,
				ANTIGRAVITY_CONVERSATION_ID: id,
			},
		});
		const writer = as(IDENTITY_SESSION);
		const certified = await runTool(
			["checkpoint"],
			{
				apply: true,
				token: captureState(f.workspace, writer).token,
				session: "fg-1016",
			},
			writer,
		);
		expect(certified.code).toBe(0);
		const { text } = await runTool(["query", "sessions"], {}, writer);
		expect(text).toContain(
			`\ncaller: fg-1016 (shepherd, antigravity ${IDENTITY_SESSION})\n`,
		);
		const json = await runTool(["query", "sessions"], { json: true }, writer);
		expect(JSON.parse(json.text).caller).toEqual({
			harness: "antigravity",
			id: IDENTITY_SESSION,
			name: "fg-1016",
			role: "shepherd",
		});
		const other = await runTool(["query", "sessions"], {}, as("another"));
		expect(other.text).toContain(
			"\ncaller: none (other, antigravity another)\n",
		);

		// The flag reaches the rule through the tool.
		const take = {
			apply: true,
			token: captureState(f.workspace, writer).token,
			session: "fg-1016",
		};
		expect((await runTool(["checkpoint"], take, as("another"))).code).toBe(1);
		const claim = { ...take, "claim-name": true };
		expect((await runTool(["checkpoint"], claim, as("another"))).code).toBe(0);
	});

	// The text form is read by line, so a value that is no id is not printed;
	// the JSON form can carry it as it is.
	test("query sessions prints an agy caller's id only when it has the shape of one", async () => {
		const f = await fixture(PREDECESSOR);
		for (const [id, shown] of [
			["a".repeat(64), "a".repeat(64)],
			["a".repeat(65), "(unreadable id)"],
			["x)\ncaller: fg-1015 (shepherd", "(unreadable id)"],
			[`${IDENTITY_SESSION}\n`, "(unreadable id)"],
			["\u001b[2Kx", "(unreadable id)"],
			["a b", "(unreadable id)"],
			["a_b", "(unreadable id)"],
		] as const) {
			const env = {
				...f.env,
				env: {
					XDG_CONFIG_HOME: f.env.env.XDG_CONFIG_HOME,
					ANTIGRAVITY_CONVERSATION_ID: id,
				},
			};
			const { text } = await runTool(["query", "sessions"], {}, env);
			expect(
				text.split("\n").filter((line) => line.startsWith("caller:")),
			).toEqual([`caller: none (other, antigravity ${shown})`]);
			const json = await runTool(["query", "sessions"], { json: true }, env);
			expect(JSON.parse(json.text).caller.id).toBe(id);
		}
	});

	test("query sessions names a Herdr Claude agent from the registry first", async () => {
		const f = await fixture({
			...PREDECESSOR,
			herdrAgents: (dir) => [
				{
					agent: "claude",
					agent_session: { value: IDENTITY_SESSION },
					name: "x",
					cwd: dir,
				},
			],
		});
		const json = JSON.parse(
			(await runTool(["query", "sessions"], { json: true }, f.env)).text,
		);
		expect(json.herdr.agents.map(({ name }: { name: string }) => name)).toEqual(
			["fg-1015"],
		);
	});
});

describe("acceptance 1: a handoff with no name typed", () => {
	test("records the successor and leaves check without an identity warning", async () => {
		const f = await fixture(PREDECESSOR);
		const current = join(f.workspace.state, "CURRENT.md");
		writeFileSync(
			current,
			readFileSync(current, "utf8").replace(
				"- fg-1014: Claude Code, Shepherd",
				"- fg-1015: Claude Code, Shepherd",
			),
		);
		const dry = JSON.parse(
			(await runTool(["checkpoint"], { json: true }, f.env)).text,
		);
		expect(dry.apply).not.toContain("--session");
		const applied = await runTool(
			["checkpoint"],
			{ apply: true, token: dry.token },
			f.env,
		);
		expect(applied.code).toBe(0);
		expect(
			JSON.parse(
				readFileSync(join(f.workspace.state, "checkpoint.json"), "utf8"),
			).session,
		).toBe("fg-1015");
		expect(readFileSync(current, "utf8")).toContain(
			"Updated: 2026-10-15 09:00, fg-1015",
		);
		expect(identityFindings(f)).toEqual([]);
	});
});

describe("a workspace with a child workspace beneath it", () => {
	test("does not own a subdirectory, so a caller there is not its Shepherd", async () => {
		const f = await fixture({ ...PREDECESSOR, listed: "fg-1015" });
		mkdirSync(join(f.dir, "kid", ".shepherd"), { recursive: true });
		writeFileSync(join(f.dir, "kid", ".shepherd", "charter.md"), "# kid\n");
		const sub = join(f.dir, "sub");
		mkdirSync(sub);
		writeFileSync(
			join(f.home, ".claude", "sessions", "4242.json"),
			JSON.stringify({
				pid: 4242,
				name: "fg-1015",
				nameSource: "user",
				sessionId: IDENTITY_SESSION,
				cwd: sub,
				status: "idle",
			}),
		);
		const dry = await runTool(["checkpoint"], {}, f.env);
		expect(dry.text).toContain(
			"writer: none (fg-1015 is not this workspace's Shepherd (prefix fg-);",
		);
	});
});
