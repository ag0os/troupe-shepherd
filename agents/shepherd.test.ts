import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	setSystemTime,
	spyOn,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { AgentSpec, Backend, PrepareContext } from "troupe";
import { parseCli, resolveCli } from "troupe/cli";
import {
	generateEntry,
	type LoadedAgent,
	loadAgentDefinition,
	planBuild,
} from "troupe/compiler";
import { PROMPT_SEPARATOR } from "troupe/declaration";
import { executeAgent, previewAgent } from "troupe/runtime";
import { installFakeClis, readRecords } from "troupe/testing";
import { runDoctor } from "../lib/shepherd/doctor";
import { parseModule } from "../lib/shepherd/module-format";
import * as sessionName from "../lib/shepherd/session-name";
import type { ToolEnv } from "../lib/shepherd/sessions";
import * as sessions from "../lib/shepherd/sessions";
import { fakeToolEnv, makeTree } from "../lib/shepherd/test-support";
import { shepherdDefinition } from "../scripts/shepherd-definition";
import * as shepherd from "./shepherd";

const repo = resolve(import.meta.dir, "..");
const SOURCE = "agents/shepherd.md";
const EXTENSION_FILE = join(repo, "agents/shepherd.ts");
const FIXTURES = join(repo, "agents/__fixtures__/shepherd");
const extension = {
	prepare: (ctx: PrepareContext) => shepherd.prepare(ctx, testToolEnv(ctx)),
};
const BACKENDS: Backend[] = ["claude", "codex"];
const STATIC_RULES = [
	"Read(.shepherd/**)",
	"Edit(.shepherd/**)",
	"Bash(herdr:*)",
];

/**
 * The binary these launches run as: a path a shell would split and unquote.
 * HOOK is its hook command as the shell must read it, numbers included.
 */
const BINARY = "/opt/a ship's $HOME/bin/shepherd";
const HOOK =
	"'/opt/a ship'\\''s $HOME/bin/shepherd' tool context-notice 450000 50000 550000 700000 2>/dev/null || true";
const HANDLER = `{"type":"command","command":${JSON.stringify(HOOK)},"timeout":3,"onFailure":"continue"}`;
/**
 * What an interactive Claude launch passes after its permissions, as text:
 * Claude Code drops a hook it does not accept in silence, so every byte counts.
 */
const NOTICES_JSON = `"hooks":{"PostToolBatch":[{"hooks":[${HANDLER}]}],"UserPromptSubmit":[{"hooks":[${HANDLER}]}],"SessionStart":[{"matcher":"resume|compact","hooks":[${HANDLER}]}],"PreCompact":[{"hooks":[${HANDLER}]}]},"autoCompactWindow":700000,"precomputeCompactionEnabled":false,"idleCompaction":false`;
/** The whole settings of an interactive Claude launch with `permissions`. */
const settingsWith = (permissions: object) =>
	`{"permissions":${JSON.stringify(permissions)},"autoCompactEnabled":true,${NOTICES_JSON}}`;

const MODULE = (name: string) =>
	name === "software"
		? "packages/software/MODULE.md"
		: `system-prompts/shepherd/integrations/${name}.md`;

/**
 * What every launch gets first: core, then inter-agent messaging, which checks
 * its own availability. `testToolEnv` has an empty environment, a session
 * outside both terminal hosts, so no host module loads in this file's
 * launches unless a case gives a host's variables.
 */
const ALWAYS_LAYERS = [
	"system-prompts/shepherd/core.md",
	MODULE("inter-agent"),
];

/** The modules the launcher adds only when they apply, by title, in load order. */
const GATED_TITLES: Record<string, string> = {
	nested: "# Integration: Nested workspace",
	root: "# Integration: Root workspace",
	software: "# Integration: Software coordination",
};

/**
 * The legacy launcher baked in core, Herdr and inter-agent messaging. The base
 * text has changed since its fixtures were captured, so they vouch only for
 * what follows those three layers: the workspace layers and the header.
 */
const LEGACY_BASE_LAYERS = 3;

// Runs launch the fake CLIs; a loaded machine needs more than the 5s default.
setDefaultTimeout(60_000);

let agent: LoadedAgent;
let root: string;

function testToolEnv(ctx: PrepareContext): ToolEnv {
	return {
		cwd: ctx.cwd,
		home: join(root, "home"),
		env: {},
		execPath: BINARY,
		now: new Date(),
		clock: () => new Date(),
		runCommand: ctx.runCommand,
		pidAlive: () => false,
	};
}

beforeAll(async () => {
	// The session header carries the date: pin it (fake time).
	setSystemTime(new Date("2026-10-02T12:00:00Z"));
	agent = await loadAgentDefinition(shepherdDefinition(repo), SOURCE);
	root = realpathSync(mkdtempSync(join(tmpdir(), "shepherd-")));
});

afterAll(() => {
	setSystemTime();
	rmSync(root, { recursive: true, force: true });
});

const spec = (): AgentSpec => agent.spec;
const text = (path: string) => readFileSync(join(repo, path), "utf8");

interface Fixture {
	cwd: string;
	files: Record<string, string>;
	symlinks?: Record<string, string>;
}

const FIXTURE_SET: Record<string, Fixture> = JSON.parse(
	readFileSync(join(FIXTURES, "workspaces.json"), "utf8"),
);

let counter = 0;

function write(path: string, content: string) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
}

/**
 * Build a fixture under a fresh directory of the test root (never the real
 * home) and return that directory and the launch directory in it.
 */
function build(name: string): { base: string; cwd: string } {
	const fixture = FIXTURE_SET[name];
	if (!fixture) throw new Error(`no fixture ${name}`);
	return buildFrom(fixture);
}

function buildFrom(fixture: Fixture): { base: string; cwd: string } {
	const base = join(root, `fx-${counter++}`);
	mkdirSync(base);
	for (const [rel, body] of Object.entries(fixture.files)) {
		write(join(base, rel), body);
	}
	for (const [rel, target] of Object.entries(fixture.symlinks ?? {})) {
		mkdirSync(dirname(join(base, rel)), { recursive: true });
		symlinkSync(join(base, target), join(base, rel));
	}
	return { base, cwd: join(base, fixture.cwd) };
}

/** Every entry under `dir` with type, mode, size, times and content. */
function snapshotTree(dir: string): string[] {
	const out: string[] = [];
	const walk = (path: string, rel: string) => {
		const stat = lstatSync(path);
		const content = stat.isFile()
			? readFileSync(path, "base64")
			: stat.isSymbolicLink()
				? readlinkSync(path)
				: "";
		out.push(
			`${rel}|${stat.mode}|${stat.size}|${stat.mtimeMs}|${stat.ctimeMs}|${content}`,
		);
		if (stat.isDirectory()) {
			for (const name of readdirSync(path).sort()) {
				walk(join(path, name), `${rel}/${name}`);
			}
		}
	};
	walk(dir, ".");
	return out;
}

interface Envelope {
	text: string;
	stderr: string;
	code: number;
	systemPrompt: string;
	initialPrompt: string;
	argv: string[];
}

/** `--show-prompt` through the runner's preview; preparation runs no command. */
async function preview(
	argv: string[],
	cwd: string,
	ext: typeof extension = extension,
): Promise<Envelope> {
	const outcome = parseCli(spec(), [...argv, "--show-prompt"], { cwd });
	if (outcome.kind !== "run") throw new Error("unexpected help");
	let out = "";
	let stderr = "";
	const code = await previewAgent(spec(), ext, outcome.invocation, {
		stdout: (chunk) => {
			out += chunk;
		},
		stderr: (chunk) => {
			stderr += chunk;
		},
		isDirectory: () => true,
		// Only the runner's own read-only worktree probe for a Codex exec plan.
		runCommand: async (request) => {
			if (request.argv.join(" ") === "git rev-parse --is-inside-work-tree") {
				return { exitCode: 128, stdout: "", stderr: "not a git repository" };
			}
			throw new Error("a Shepherd preview runs no command");
		},
	});
	const match =
		/^Backend: \w+\n--- System prompt ---\n([\s\S]*)\n--- Initial prompt ---\n([\s\S]*)\n--- Argv ---\n(.*)\n$/.exec(
			out,
		);
	return {
		text: out,
		stderr,
		code,
		systemPrompt: match?.[1] ?? "",
		initialPrompt: match?.[2] ?? "",
		argv: match ? JSON.parse(match[3] ?? "[]") : [],
	};
}

/** The parsed `--settings` value of a Claude argv, or undefined. */
function settingsOf(argv: string[]): unknown {
	const at = argv.indexOf("--settings");
	return at === -1 ? undefined : JSON.parse(argv[at + 1] ?? "");
}

/**
 * The envelope with the fixture directory as `<root>`, and the argv copy of
 * the system prompt as a marker after checking the copy is exactly the prompt.
 */
function compact(envelope: Envelope, backend: Backend, base: string): string {
	const marker = "<system prompt, as above>";
	const nameAt = backend === "claude" ? envelope.argv.indexOf("-n") : -1;
	const argv = envelope.argv.flatMap((arg, i) => {
		if (nameAt !== -1 && (i === nameAt || i === nameAt + 1)) return [];
		if (
			backend === "claude" &&
			envelope.argv[i - 1] === "--append-system-prompt"
		) {
			expect(arg).toBe(envelope.systemPrompt);
			return [marker];
		}
		if (backend === "codex" && arg.startsWith("developer_instructions=")) {
			expect(JSON.parse(arg.slice("developer_instructions=".length))).toBe(
				envelope.systemPrompt,
			);
			return [`developer_instructions=${marker}`];
		}
		return [arg];
	});
	return envelope.text
		.replace(/^- Session name:.*\n/m, "")
		.replace(/^- Codex home:.*\n/m, "")
		.replace(/--- Argv ---\n.*\n$/, () =>
			["--- Argv ---", JSON.stringify(argv), ""].join("\n"),
		)
		.replaceAll(base, "<root>");
}

interface Execution {
	code: number;
	stdout: string;
	stderr: string;
	records: ReturnType<typeof readRecords>;
}

/** Execute through the runner with the fake CLIs first on PATH. */
async function execute(
	argv: string[],
	cwd: string,
	env: Record<string, string> = {},
	ext: typeof extension = extension,
): Promise<Execution> {
	const base = join(root, `run-${counter++}`);
	const bin = join(base, "bin");
	const tmp = join(base, "tmp");
	mkdirSync(bin, { recursive: true });
	mkdirSync(tmp);
	installFakeClis(bin);
	const recordFile = join(base, "records.jsonl");
	const outcome = parseCli(spec(), argv, { cwd });
	if (outcome.kind !== "run") throw new Error("unexpected help");
	const result: Execution = { code: 0, stdout: "", stderr: "", records: [] };
	result.code = await executeAgent(spec(), ext, outcome.invocation, {
		stdout: (chunk) => {
			result.stdout += chunk;
		},
		stderr: (chunk) => {
			result.stderr += chunk;
		},
		isDirectory: (path) => existsSync(path) || "missing",
		env: {
			PATH: bin,
			HOME: join(base, "home"),
			FAKE_RECORD: recordFile,
			...env,
		},
		tmpRoot: tmp,
	});
	result.records = readRecords(recordFile);
	return result;
}

/** A direct `prepare` context, for checks on the returned data itself. */
function context(
	backend: Backend,
	cwd: string,
	overrides: Partial<PrepareContext> = {},
): PrepareContext {
	return {
		flags: {},
		args: [],
		passthrough: [],
		cwd,
		backend,
		modelFromFlag: false,
		mode: "interactive",
		preview: true,
		spec: spec(),
		signal: new AbortController().signal,
		runCommand: async () => {
			throw new Error("Shepherd runs no command");
		},
		...overrides,
	};
}

describe("declaration paired with its extension (D-001, D-015, AC #7)", () => {
	test("shepherd declares three backends, Claude first, and its same-stem .ts is its prepare extension", () => {
		expect(agent.file).toBe(SOURCE);
		expect(agent.spec.id).toBe("shepherd");
		expect(agent.extension).toEqual({
			file: EXTENSION_FILE,
			exports: ["prepare", "dispatch"],
		});
		expect(agent.spec.backends).toEqual(["claude", "codex", "antigravity"]);
		expect(agent.spec.promptMode).toBe("append");
		expect(agent.spec.mode).toBe("interactive");
		// Composition is all runtime, so the joins match the legacy launcher's.
		expect(agent.spec.systemPrompt).toBe("");
		expect(agent.spec.flags).toEqual({
			all: {
				type: "boolean",
				description:
					"tool check: also show info findings; tool query: answer for every workspace, from the root only",
			},
			status: {
				type: "boolean",
				description: "tool check: show work and live session status",
			},
			context: {
				type: "boolean",
				description: "tool check: show words per context tier",
			},
			json: {
				type: "boolean",
				description:
					"tool check, tool archive, tool init, tool doctor, tool start, tool journal, tool checkpoint, tool unlock and tool query: emit machine-readable JSON",
			},
			today: {
				type: "string",
				description:
					"tool check and tool archive: evaluate dates as of YYYY-MM-DD",
			},
			apply: {
				type: "boolean",
				description:
					"tool archive and tool checkpoint: apply planned moves or certify the held state",
			},
			recursive: {
				type: "boolean",
				description: "tool archive: include nested workspaces",
			},
			master: {
				type: "boolean",
				description:
					"tool init: also write the shared layer for a root workspace",
			},
			budget: {
				type: "string",
				description: "tool start: set the journal word budget",
			},
			stdin: {
				type: "boolean",
				description: "tool journal: read text from stdin",
			},
			token: {
				type: "string",
				description: "tool checkpoint: certify the dry run token",
			},
			session: {
				type: "string",
				description: "tool checkpoint: name the certifying session",
			},
			"claim-name": {
				type: "boolean",
				description:
					"tool checkpoint: take a name held for another session, or change the one held for this conversation, on the user's word",
			},
			"accept-dropped": {
				type: "string",
				description: "tool checkpoint: journal dropped lines with this reason",
			},
			since: {
				type: "string",
				description:
					"tool query journal: entries after a journal id or from a date YYYY-MM-DD",
			},
			max: {
				type: "string",
				description:
					"tool query journal: newest entries to return, a positive integer or all (default 50)",
			},
			name: {
				type: "string",
				short: "n",
				description: "launch: name a new Claude or Antigravity session",
			},
		});
		expect(agent.spec.native).toEqual({
			claude: {
				settings: {
					permissions: { allow: STATIC_RULES },
					autoCompactEnabled: true,
				},
			},
		});
		expect(agent.spec.mcp).toBeUndefined();
	});

	test("builds the pair as declaration plus extension, never the hook as entry", async () => {
		const plan = await planBuild({ definition: shepherdDefinition(repo) });
		const entries = plan.entries.filter((entry) => entry.id === "shepherd");
		expect(entries).toHaveLength(1);
		const [entry] = entries;
		expect(entry?.source).toBe(SOURCE);
		if (!entry) return;
		expect(entry.agent.extension?.file).toBe(EXTENSION_FILE);
		const generated = generateEntry(entry.agent);
		expect(generated).toContain(
			`import { prepare, dispatch } from ${JSON.stringify(EXTENSION_FILE)};`,
		);
		expect(generated).toContain("const extension = { prepare, dispatch };");
		// O11: package runs are routed before the version check and the parser.
		const routed = generated.indexOf(
			"await dispatchAndExit(spec, extension, process.argv.slice(2));",
		);
		expect(routed).toBeGreaterThan(0);
		expect(routed).toBeLessThan(generated.indexOf("resolveCli(spec"));
	});

	// A smoke test: it catches a top-level exit, output, a cwd write or a
	// synchronous backend launch on import. The static §4 inspection that the
	// compiler runs is the real guard against code on import.
	test("importing the extension exits 0, prints nothing, launches no fake backend before exit and writes nothing to the cwd", () => {
		const cwd = join(root, `import-cwd-${counter++}`);
		mkdirSync(cwd);
		const base = join(root, `import-${counter++}`);
		const bin = join(base, "bin");
		mkdirSync(bin, { recursive: true });
		installFakeClis(bin);
		const recordFile = join(base, "records.jsonl");
		const child = Bun.spawnSync(
			[
				process.execPath,
				"-e",
				`const mod = await import(${JSON.stringify(EXTENSION_FILE)}); console.log("imported", Object.keys(mod).sort().join(","));`,
			],
			{
				cwd,
				env: {
					...process.env,
					PATH: `${bin}:${process.env.PATH}`,
					FAKE_RECORD: recordFile,
				},
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		expect({
			code: child.exitCode,
			stdout: child.stdout.toString(),
			stderr: child.stderr.toString(),
		}).toEqual({ code: 0, stdout: "imported dispatch,prepare\n", stderr: "" });
		expect(existsSync(recordFile)).toBe(false);
		expect(readdirSync(cwd)).toEqual([]);
	});
});

describe("characterization fixtures from the legacy launcher (AC #4, B-008)", () => {
	/**
	 * A legacy capture with the fixture root as `<ROOT>` and the date as
	 * `<DATE>`, minus the newline `console.log` added.
	 */
	const legacy = (file: string) =>
		readFileSync(join(FIXTURES, file), "utf8").replace(/\n$/, "");
	const normalize = (prompt: string, base: string) =>
		prompt
			.replaceAll(base, "<ROOT>")
			.replace("- Date: 2026-10-02", "- Date: <DATE>")
			.replace(/^- Session name:.*\n/m, "")
			.replace(/^- Codex home:.*\n/m, "")
			.replace(/^- Model:.*\n/m, "");
	/**
	 * What a legacy capture still vouches for, brought to today's shape rather
	 * than captured again: the charter now follows the local modules, and the
	 * header has a line for the workspaces beneath.
	 */
	const legacyWorkspaceLayers = (name: string, file: string) => {
		const parts = legacy(file).split(PROMPT_SEPARATOR);
		expect(parts[LEGACY_BASE_LAYERS - 1]).toStartWith(
			"# Integration: Inter agent messaging\n",
		);
		const fixture = FIXTURE_SET[name];
		const charter = fixture?.files[`${fixture.cwd}/.shepherd/charter.md`];
		const header = (parts.at(-1) ?? "").replace(
			/^- Enclosing workspace: .*$/m,
			(line) =>
				`- Terminal host: none\n${line}\n- Workspaces beneath: none within 3 levels\n- Gated modules loaded: ${/\(inherited integrations: (?!none\))/.test(line) ? "nested" : "none"}`,
		);
		const modules = parts
			.slice(LEGACY_BASE_LAYERS, -1)
			.filter((part) => part !== charter);
		return {
			layers: [...modules, ...(charter ? [charter] : []), header],
			inherits: /\(inherited integrations: (?!none\))/.test(header),
		};
	};

	for (const name of Object.keys(FIXTURE_SET)) {
		for (const backend of BACKENDS) {
			test(`${name}: the ${backend} prompt is the current base layers, then the legacy workspace layers and header`, async () => {
				const { base, cwd } = build(name);
				const envelope = await preview(["--backend", backend], cwd);
				expect(envelope).toMatchObject({ code: 0, stderr: "" });
				const before = legacyWorkspaceLayers(
					name,
					`${name}.${backend}.prompt.txt`,
				);
				// Every fixture launches in a leaf with no module declared, so
				// the only gated module is the nested one.
				const baseLayers = [
					...ALWAYS_LAYERS,
					...(before.inherits ? [MODULE("nested")] : []),
				];
				const parts = normalize(envelope.systemPrompt, base).split(
					PROMPT_SEPARATOR,
				);
				expect(parts.slice(0, baseLayers.length)).toEqual(
					baseLayers.map(
						(path) =>
							parseModule(text(path), path.split("/").at(-1) ?? "").body ?? "",
					),
				);
				expect(parts.slice(baseLayers.length)).toEqual(before.layers);
				if (backend === "codex") {
					expect(settingsOf(envelope.argv)).toBeUndefined();
				}
			});
		}

		test(`${name}: the Claude --settings are the legacy shepherdSettings minus defaultMode and the Write rule, with no MCP config`, async () => {
			const { base, cwd } = build(name);
			const envelope = await preview(["--backend", "claude"], cwd);
			// The legacy `--settings` value, exactly as it was put on the argv.
			const before = JSON.parse(
				legacy(`${name}.settings.txt`).replaceAll("<ROOT>", base),
			);
			// Spec Migration: defaultMode "default" and the empty mcpServers are dropped.
			expect(before.permissions.defaultMode).toBe("default");
			delete before.permissions.defaultMode;
			// Claude Code ignores Write rules for file checks and warns on every
			// launch; Edit covers every file-editing tool (fix round 1).
			expect(before.permissions.allow).toContain("Write(.shepherd/**)");
			before.permissions.allow = before.permissions.allow.filter(
				(rule: string) => rule !== "Write(.shepherd/**)",
			);
			// The text, key order included: the notices' settings follow.
			expect(envelope.argv).toContain(settingsWith(before.permissions));
			expect(envelope.argv).not.toContain("--mcp-config");
		});
	}
});

describe("--show-prompt envelopes (B-003, AC #4)", () => {
	for (const backend of BACKENDS) {
		for (const name of ["plain", "uninitiated", "nested-symlink-dedupe"]) {
			test(`${name} on ${backend}`, async () => {
				const { base, cwd } = build(name);
				const envelope = await preview(
					["--backend", backend, "triage", "my", "morning"],
					cwd,
				);
				expect(envelope.code).toBe(0);
				expect(envelope.initialPrompt).toBe("triage my morning");
				expect(compact(envelope, backend, base)).toMatchSnapshot();
			});
		}
	}
});

describe("enclosing workspace (B-008, AC #1, AC #2, AC #3)", () => {
	test("a Codex preview of a nested workspace shows the inherited fragments with no rule error and no rule object", async () => {
		const { base, cwd } = build("nested-inherited");
		const envelope = await preview(["--backend", "codex"], cwd);
		expect({ code: envelope.code, stderr: envelope.stderr }).toEqual({
			code: 0,
			stderr: "",
		});
		expect(envelope.systemPrompt).toContain(
			"# Shared A\n\nShared conventions A.",
		);
		expect(envelope.systemPrompt).toContain(
			"# Flock B\n\nShared conventions B.",
		);
		expect(envelope.systemPrompt).toContain(
			`- Enclosing workspace: ${base}/flock (inherited integrations: a-shared.md, b-flock.md)`,
		);
		expect(envelope.systemPrompt).toContain("- Backend: codex-cli");
		expect(envelope.argv).toEqual([
			"codex",
			"-c",
			`developer_instructions=${JSON.stringify(envelope.systemPrompt)}`,
		]);
		expect(envelope.text).not.toContain(".shepherd/**");
		expect(compact(envelope, "codex", base)).toMatchSnapshot();
	});

	test("on Claude only, the double-slash Read rule and the additional directory name the enclosing .shepherd/", async () => {
		const { base, cwd } = build("nested-inherited");
		const shared = `${base}/flock/.shepherd`;
		expect(shared.startsWith("/")).toBe(true);
		const envelope = await preview(["--backend", "claude"], cwd);
		expect(envelope.argv).toContain(
			settingsWith({
				allow: [...STATIC_RULES, `Read(/${shared}/**)`],
				additionalDirectories: [shared],
			}),
		);
		// Literally `Read(//abs/...)`, never the single-slash form.
		const rule = `Read(//${shared.slice(1)}/**)`;
		expect(JSON.stringify(settingsOf(envelope.argv))).toContain(rule);
		expect(JSON.stringify(settingsOf(envelope.argv))).not.toContain(
			`"Read(${shared}/**)"`,
		);

		expect(extension.prepare(context("claude", cwd))).toMatchObject({
			extraAllowRules: {
				rules: [`Read(/${shared}/**)`],
				additionalDirectories: [shared],
			},
		});
		const onCodex = extension.prepare(context("codex", cwd));
		expect(onCodex).not.toHaveProperty("extraAllowRules");
		expect(onCodex).toHaveProperty("systemPromptFragments");
	});

	test("Codex never receives a rule object, and Claude gets none without an enclosing workspace", () => {
		for (const name of Object.keys(FIXTURE_SET)) {
			const { cwd } = build(name);
			expect(extension.prepare(context("codex", cwd))).not.toHaveProperty(
				"extraAllowRules",
			);
			const enclosed = FIXTURE_SET[name]?.cwd.includes("/");
			expect(
				Object.hasOwn(
					extension.prepare(context("claude", cwd)),
					"extraAllowRules",
				),
			).toBe(enclosed === true);
		}
	});

	test("the rule and directory use the enclosing workspace's realpath when the launch path goes through a symlink", async () => {
		const { base } = build("nested-inherited");
		const link = join(root, `link-${counter++}`);
		symlinkSync(join(base, "flock"), link);
		const cwd = join(link, "child");
		const shared = `${base}/flock/.shepherd`;
		const envelope = await preview(["--backend", "claude"], cwd);
		expect(envelope.argv).toContain(
			settingsWith({
				allow: [...STATIC_RULES, `Read(/${shared}/**)`],
				additionalDirectories: [shared],
			}),
		);
		// The header keeps the path as launched, as the legacy launcher did.
		expect(envelope.systemPrompt).toContain(
			`- Enclosing workspace: ${link} (inherited integrations: a-shared.md, b-flock.md)`,
		);
	});

	test("the nearest enclosing workspace wins; one further up contributes nothing", async () => {
		const { base, cwd } = build("nearest-parent");
		const envelope = await preview(["--backend", "claude"], cwd);
		expect(envelope.systemPrompt).toContain(
			"# Inner\n\nThe nearest enclosing module.",
		);
		expect(envelope.systemPrompt).not.toContain("# Outer");
		expect(settingsOf(envelope.argv)).toMatchObject({
			permissions: { additionalDirectories: [`${base}/outer/inner/.shepherd`] },
		});
	});

	test("the enclosing workspace's charter never loads in a child", async () => {
		const { cwd } = build("nested-inherited");
		const { systemPrompt } = await preview([], cwd);
		expect(systemPrompt).toContain("# Child charter");
		expect(systemPrompt).not.toContain("# Flock charter");
	});

	test("a local module whose realpath matches an inherited one is skipped (realpath dedupe)", async () => {
		const { cwd } = build("nested-symlink-dedupe");
		const { systemPrompt } = await preview([], cwd);
		expect(
			systemPrompt.split("# Flock\n\nThe shared flock module."),
		).toHaveLength(2);
		expect(systemPrompt).toContain(
			"- Workspace-local integrations loaded: z-local.md",
		);
		expect(systemPrompt).toContain("(inherited integrations: flock.md)");
	});

	test("an enclosing path with a space keeps the space in the rule and the directory", async () => {
		const { base, cwd } = build("enclosing-with-space");
		const shared = `${base}/my flock/.shepherd`;
		const envelope = await preview(["--backend", "claude"], cwd);
		expect(envelope.argv).toContain(
			settingsWith({
				allow: [...STATIC_RULES, `Read(/${shared}/**)`],
				additionalDirectories: [shared],
			}),
		);
	});
});

describe("tool surface", () => {
	test("check exits through prepare, writes stdout, and starts no backend", async () => {
		const { cwd } = build("plain");
		const output = await execute(["tool", "check"], cwd);
		expect(output.code).toBeOneOf([0, 1]);
		expect(output.stdout).toContain("1 workspaces:");
		expect(output.stderr).toBe("");
		expect(output.records).toEqual([]);
	});

	test("tool usage and preview are diagnostics and start no backend", async () => {
		const { cwd } = build("plain");
		for (const argv of [["tool"], ["tool", "sweep"]]) {
			const output = await execute(argv, cwd);
			expect(output.code).toBe(2);
			expect(output.stderr).toContain("shepherd tool check");
			expect(output.stderr).toContain("shepherd tool archive");
			expect(output.records).toEqual([]);
		}
		for (const [argv, code, stderr] of [
			[
				["tool", "sweep"],
				1,
				"shepherd tool check   [<workspace>...] [--all] [--status | --context] [--json] [--today YYYY-MM-DD]",
			],
			[
				["tool"],
				1,
				"shepherd tool archive [<workspace>...] [--recursive] [--apply] [--json] [--today YYYY-MM-DD]",
			],
			[
				["tool", "archive"],
				1,
				"shepherd tool archive does not launch a session; drop --show-prompt\n",
			],
		] as const) {
			const previewResult = await preview([...argv], cwd);
			expect(previewResult.code).toBe(code);
			expect(previewResult.stderr).toContain(stderr);
		}
	});

	test("every tool-shaped command line preserves the no-backend invariant", async () => {
		const { cwd } = build("plain");
		const cases = [
			["tool"],
			["tool", "sweep"],
			["tool", "check"],
			["tool", "archive"],
			["tool", "guide"],
			["tool", "guide", "charter"],
			["tool", "guide", "--json"],
			["tool", "guide", "--show-prompt"],
			["tool", "guide", "--model", "x"],
			["tool", "init"],
			["tool", "init", "--master"],
			["tool", "init", "--json"],
			["tool", "init", "--master", "--json"],
			["tool", "init", "--show-prompt"],
			["tool", "init", "--model", "x"],
			["tool", "doctor"],
			["tool", "doctor", "--json"],
			["tool", "doctor", "--show-prompt"],
			["tool", "doctor", "--model", "x"],
			["tool", "check", "--master"],
			["tool", "check", "--all"],
			["tool", "check", "--status"],
			["tool", "check", "--context"],
			["tool", "check", "--json"],
			["tool", "check", "--today", "2026-10-05"],
			["tool", "archive", "--apply"],
			["tool", "archive", "--recursive"],
			["tool", "check", "--name", "session"],
			["tool", "check", "--print"],
			["tool", "check", "--backend", "codex"],
			["tool", "check", "--model", "x"],
			["tool", "check", "--", "--resume", "notes"],
		];
		for (const argv of cases) {
			const output = await execute(argv, cwd);
			expect(output.records, argv.join(" ")).toEqual([]);
		}
	});

	test("guide returns text and refusals without launching either backend", async () => {
		const { cwd } = build("plain");
		for (const backend of BACKENDS) {
			for (const [argv, code, stdout, stderr] of [
				[
					["tool", "guide"],
					0,
					[
						"charter: the init conversation's questions and the charter's shape",
						"decisions: the ASK entry's fields with examples, defaults, the two ask limit, parking and promises",
						"handoff: the handoff steps, what mid-flight means and what the user is told",
						"herdr-core-handoff: the handoff's verify, release and close on herdr-core",
						"memory: the memory file format and what each type holds",
						"records: the shape of CURRENT, keeping it, and opening, advancing and closing an item; read before you rewrite CURRENT whole, or open, advance or close an item",
						"tools: generic traps in Claude Code delegates, the Codex CLI and the shell",
						"",
					].join("\n"),
					"",
				],
				[
					["tool", "guide", "charter"],
					0,
					text("system-prompts/shepherd/guides/charter.md"),
					"",
				],
				[
					["tool", "guide", "--json"],
					2,
					"",
					"shepherd: --json applies only to tool check, tool archive, tool init, tool doctor, tool start, tool journal, tool checkpoint, tool unlock and tool query\n",
				],
				[
					["tool", "guide", "--model", "x"],
					2,
					"",
					"shepherd: --model applies only to launches\n",
				],
			] as const) {
				const output = await execute(["--backend", backend, ...argv], cwd);
				expect(output).toEqual({ code, stdout, stderr, records: [] });
			}
			for (const args of [
				["tool", "guide"],
				["tool", "guide", "charter"],
			]) {
				const output = await preview(["--backend", backend, ...args], cwd);
				expect(output).toMatchObject({
					code: 1,
					text: "",
					stderr:
						"shepherd tool guide does not launch a session; drop --show-prompt\n",
					argv: [],
				});
			}
		}
	});

	test("doctor reports and refuses preview and model flags without either backend", async () => {
		const tree = makeTree({ "launch/placeholder": "" });
		try {
			const cwd = join(tree.root, "launch");
			for (const backend of BACKENDS) {
				for (const flags of [[], ["--json"]]) {
					const output = await execute(
						["--backend", backend, "tool", "doctor", ...flags],
						cwd,
					);
					expect(output).toMatchObject({ code: 1, stderr: "", records: [] });
					if (flags.includes("--json"))
						expect(JSON.parse(output.stdout)).toMatchObject({
							schema: 1,
							command: "doctor",
							home: join(root, "home"),
						});
					else expect(output.stdout).toStartWith("Shepherd doctor, home ");
					const shown = await preview(
						["--backend", backend, "tool", "doctor", ...flags],
						cwd,
					);
					expect(shown).toMatchObject({
						code: 1,
						text: "",
						argv: [],
						stderr:
							"shepherd tool doctor does not launch a session; drop --show-prompt\n",
					});
					const modeled = await execute(
						["--backend", backend, "tool", "doctor", ...flags, "--model", "x"],
						cwd,
					);
					expect(modeled).toEqual({
						code: 2,
						stdout: "",
						records: [],
						stderr: "shepherd: --model applies only to launches\n",
					});
				}
			}
		} finally {
			tree.cleanup();
		}
	});

	test("launch JSON refusal names doctor as an owner", async () => {
		const { cwd } = build("plain");
		expect(await execute(["--json"], cwd)).toEqual({
			code: 2,
			stdout: "",
			records: [],
			stderr:
				"shepherd: --json applies only to tool check, tool archive, tool init, tool doctor, tool start, tool journal, tool checkpoint, tool unlock and tool query\n",
		});
	});

	test("init succeeds and refuses preview and model flags without either backend", async () => {
		const tree = makeTree({ "launch/placeholder": "" });
		try {
			const cwd = join(tree.root, "launch");
			for (const backend of BACKENDS) {
				for (const flags of [
					[],
					["--master"],
					["--json"],
					["--master", "--json"],
				]) {
					const output = await execute(
						["--backend", backend, "tool", "init", ...flags],
						cwd,
					);
					expect(output).toMatchObject({ code: 0, stderr: "", records: [] });
					if (flags.includes("--json")) {
						expect(JSON.parse(output.stdout)).toMatchObject({
							command: "init",
							root: cwd,
							master: flags.includes("--master"),
							failed: null,
						});
					} else {
						expect(output.stdout).toStartWith(
							`Initialized ${cwd}/.shepherd (workspace${flags.includes("--master") ? ", shared layer" : ""})\n`,
						);
					}
					const shown = await preview(
						["--backend", backend, "tool", "init", ...flags],
						cwd,
					);
					expect(shown).toMatchObject({
						code: 1,
						text: "",
						argv: [],
						stderr:
							"shepherd tool init does not launch a session; drop --show-prompt\n",
					});
				}
				const modeled = await execute(
					["--backend", backend, "tool", "init", "--model", "x"],
					cwd,
				);
				expect(modeled).toEqual({
					code: 2,
					stdout: "",
					records: [],
					stderr: "shepherd: --model applies only to launches\n",
				});
			}
		} finally {
			tree.cleanup();
		}
	});

	test("launch flag gate and other tools reject master with its owner message", async () => {
		const { cwd } = build("plain");
		for (const backend of BACKENDS) {
			for (const argv of [
				["--master"],
				["tool", "check", "--master"],
				["tool", "archive", "--master"],
				["tool", "guide", "--master"],
			]) {
				expect(await execute(["--backend", backend, ...argv], cwd)).toEqual({
					code: 2,
					stdout: "",
					records: [],
					stderr: "shepherd: --master applies only to tool init\n",
				});
			}
		}
	});

	test("initialized master and child load shared integrations and gate root and nested modules", async () => {
		const tree = makeTree({ "launch/child/placeholder": "" });
		try {
			const cwd = join(tree.root, "launch");
			const child = join(cwd, "child");
			expect((await execute(["tool", "init", "--master"], cwd)).code).toBe(0);
			for (const backend of BACKENDS) {
				const shown = await preview(["--backend", backend], cwd);
				expect(shown.code).toBe(0);
				expect(shown.systemPrompt).toContain(
					"Workspace-local integrations loaded: shared.md",
				);
				expect(shown.systemPrompt).toContain("Enclosing workspace: none");
				expect(shown.systemPrompt).toContain("Gated modules loaded: none");
			}
			expect((await execute(["tool", "init"], child)).code).toBe(0);
			for (const backend of BACKENDS) {
				const parentShown = await preview(["--backend", backend], cwd);
				expect(parentShown.code).toBe(0);
				expect(parentShown.systemPrompt).toContain(
					"Gated modules loaded: root",
				);
				const childShown = await preview(["--backend", backend], child);
				expect(childShown.code).toBe(0);
				expect(childShown.systemPrompt).toContain(
					`Enclosing workspace: ${cwd} (inherited integrations: shared.md)`,
				);
				expect(childShown.systemPrompt).toContain(
					"Gated modules loaded: nested",
				);
			}
			const checked = await execute(["tool", "check", "--json"], cwd);
			expect(checked).toMatchObject({ code: 0, stderr: "", records: [] });
			expect(JSON.parse(checked.stdout).totals).toMatchObject({
				error: 0,
				warn: 0,
			});
		} finally {
			tree.cleanup();
		}
	});

	test("check and archive remain ordinary launch prompts without tool", async () => {
		const { cwd } = build("plain");
		for (const prompt of ["check the deploy", "archive old notes"]) {
			const output = await execute(prompt.split(" "), cwd);
			expect(output.code).toBe(0);
			expect(output.records).toHaveLength(1);
			expect(output.records[0]?.argv.at(-1)).toBe(prompt);
		}
	});
});

describe("composition order (B-008, AC #1)", () => {
	test("core, built-ins, inherited (sorted), local (sorted), charter, header", async () => {
		const { cwd } = build("nested-local");
		const { systemPrompt } = await preview([], cwd);
		const parts = systemPrompt.split(PROMPT_SEPARATOR);
		const baseLayers = [...ALWAYS_LAYERS, MODULE("nested")];
		expect(parts.slice(0, baseLayers.length)).toEqual(
			baseLayers.map(
				(path) =>
					parseModule(text(path), path.split("/").at(-1) ?? "").body ?? "",
			),
		);
		expect(parts.slice(baseLayers.length, -1)).toEqual([
			"# Flock\n\nThe shared flock module.\n",
			"# A local\n\nNot inherited, sorts before the flock module by name.\n",
			"# Child charter\n\nBelow a directory that is not a workspace.\n",
		]);
		expect(parts.at(-1)).toStartWith("# Shepherd session context\n");
	});

	// The charter wins over every module on how a workspace works, a root's
	// own shared modules included, so it is composed after them.
	test("a root's shared modules are its local modules, and its charter follows them", async () => {
		const { base } = build("nested-inherited");
		const { systemPrompt } = await preview([], join(base, "flock"));
		const parts = systemPrompt.split(PROMPT_SEPARATOR);
		const baseLayers = [...ALWAYS_LAYERS, MODULE("root")];
		expect(parts.slice(0, baseLayers.length)).toEqual(
			baseLayers.map(
				(path) =>
					parseModule(text(path), path.split("/").at(-1) ?? "").body ?? "",
			),
		);
		expect(parts.slice(baseLayers.length, -1)).toEqual([
			"# Shared A\n\nShared conventions A.\n",
			"# Flock B\n\nShared conventions B.\n",
			"# Flock charter\n\nMust not load in a child.\n",
		]);
		expect(parts.at(-1)).toContain("- Workspaces beneath: child\n");
		expect(parts.at(-1)).toContain("- Gated modules loaded: root\n");
		expect(parts.at(-1)).toContain(
			"- Workspace-local integrations loaded: a-shared.md, b-flock.md",
		);
	});

	test("a plain workspace has no inherited layer, and only .md files are modules", async () => {
		const { cwd } = build("plain");
		const { systemPrompt } = await preview([], cwd);
		expect(systemPrompt).toContain("- Enclosing workspace: none");
		expect(systemPrompt).toContain("- Charter: loaded");
		expect(systemPrompt).toContain(
			"- Workspace-local integrations loaded: local-a.md",
		);
		expect(systemPrompt).not.toContain("not a module");
	});

	test("an uninitiated workspace says so and still gets core and the always-loaded module", async () => {
		const { cwd } = build("uninitiated");
		const { systemPrompt } = await preview([], cwd);
		expect(systemPrompt).toContain(
			"- Charter: none, this workspace is uninitiated",
		);
		expect(systemPrompt).toContain(
			"- Workspace-local integrations loaded: none",
		);
		expect(systemPrompt.split(PROMPT_SEPARATOR)).toHaveLength(
			ALWAYS_LAYERS.length + 1,
		);
	});

	test("the header carries cwd, state dir, the fixed date and the legacy backend label", async () => {
		const { cwd } = build("plain");
		for (const [backend, label] of [
			["claude", "claude-cli"],
			["codex", "codex-cli"],
		]) {
			const { systemPrompt } = await preview(
				["--backend", backend as string],
				cwd,
			);
			const header = systemPrompt.split(PROMPT_SEPARATOR).at(-1);
			expect(
				header?.replaceAll(cwd, "<cwd>").replaceAll(root, "<root>"),
			).toMatchSnapshot(`new ${backend} header`);
			expect(header).toBe(
				[
					"# Shepherd session context",
					"",
					`- Launch directory: ${cwd}`,
					`- State directory: ${cwd}/.shepherd`,
					"- Date: 2026-10-02",
					`- Backend: ${label}`,
					backend === "claude"
						? "- Model: backend default (unknown); handoff ceiling: 450K tokens, notices every 50K, last call 550K, compaction about 667K; delegates: Claude 300K tokens, Codex 80% of context window, other backends 45% of context window"
						: "- Model: backend default (unknown); handoff ceiling: 80% of context window; delegates: Claude 45%, Codex 80%, other backends 45%",
					backend === "claude"
						? "- Session name: ws-1002 (set by the launcher: use it as it stands in CURRENT.md and in messages, do not rename yourself)"
						: "- Session name: not set (Codex takes no name at launch: name it with its rename dialog, suggested ws-1002, then record the name the host reports)",
					...(backend === "codex"
						? [`- Codex home: ${join(root, "home", ".codex")} (Codex default)`]
						: []),
					"- Terminal host: none",
					"- Enclosing workspace: none",
					"- Workspaces beneath: none within 3 levels",
					"- Gated modules loaded: none",
					"- Charter: loaded",
					"- Workspace-local integrations loaded: local-a.md",
				].join("\n"),
			);
		}
	});

	test("the header date is the local day, not the UTC one", async () => {
		if (process.env.SHEPHERD_TZ_CHILD !== "1") {
			const child = Bun.spawnSync(
				[
					process.execPath,
					"test",
					"./agents/shepherd.test.ts",
					"--test-name-pattern",
					"the header date is the local day",
				],
				{
					cwd: repo,
					env: {
						...process.env,
						TZ: "America/New_York",
						SHEPHERD_TZ_CHILD: "1",
					},
					stdout: "pipe",
					stderr: "pipe",
				},
			);
			if (child.exitCode !== 0) {
				throw new Error(child.stderr.toString());
			}
			return;
		}

		const { cwd } = build("plain");
		try {
			// 21:30 on the 2nd in New York is already the 3rd in UTC.
			setSystemTime(new Date("2026-10-03T01:30:00Z"));
			const { systemPrompt } = await preview([], cwd);
			expect(systemPrompt).toContain("- Date: 2026-10-02\n");
		} finally {
			setSystemTime(new Date("2026-10-02T12:00:00Z"));
		}
	});
});

describe("launcher-gated modules", () => {
	const charter = (body: string) => ({ "ws/.shepherd/charter.md": body });
	const CASES: Record<string, { fixture: Fixture; modules: string[] }> = {
		"an uninitiated directory": {
			fixture: { cwd: "ws", files: { "ws/README.md": "Nothing here.\n" } },
			modules: [],
		},
		"a standalone workspace whose charter declares no module": {
			fixture: {
				cwd: "ws",
				// "Modules:" in the middle of a sentence declares nothing.
				files: charter("# Charter\n\nErrands. No Modules: line here.\n"),
			},
			modules: [],
		},
		"a charter with the line Modules: software": {
			fixture: {
				cwd: "ws",
				files: charter("# Charter\n\n## Structure\nModules: software\n"),
			},
			modules: ["software"],
		},
		"a charter that declares it as a list item in another case": {
			fixture: {
				cwd: "ws",
				files: charter("# Charter\n\n- modules: docs, Software\n"),
			},
			modules: ["software"],
		},
		"a workspace under a root that publishes a module": {
			fixture: {
				cwd: "root/ws",
				files: {
					"root/.shepherd/integrations/shared.md": "# Shared\n",
					"root/ws/.shepherd/charter.md": "# Charter\n",
				},
			},
			modules: ["nested"],
		},
		"a workspace under a stray ancestor that publishes nothing": {
			fixture: {
				cwd: "home/projects/app",
				files: {
					"home/.shepherd/journal.md": "## 2026-10-01\n",
					"home/projects/app/.shepherd/charter.md": "# Charter\n",
				},
			},
			modules: [],
		},
		"a root above a workspace": {
			fixture: {
				cwd: "root",
				files: {
					"root/.shepherd/charter.md": "# Root charter\n",
					"root/.shepherd/integrations/shared.md": "# Shared\n",
					"root/ws/.shepherd/charter.md": "# Charter\n",
				},
			},
			modules: ["root"],
		},
		"a software workspace that is nested and has workspaces beneath it": {
			fixture: {
				cwd: "root/mid",
				files: {
					"root/.shepherd/integrations/shared.md": "# Shared\n",
					"root/mid/.shepherd/charter.md": "# Charter\n\nModules: software\n",
					"root/mid/leaf/.shepherd/charter.md": "# Charter\n",
				},
			},
			modules: ["nested", "root", "software"],
		},
	};

	for (const [name, { fixture, modules }] of Object.entries(CASES)) {
		for (const backend of BACKENDS) {
			test(`${name} loads ${modules.join(", ") || "none of them"} on ${backend}`, async () => {
				const { cwd } = buildFrom(fixture);
				const stderr = spyOn(process.stderr, "write").mockImplementation(
					() => true,
				);
				try {
					const { systemPrompt } = await preview(["--backend", backend], cwd);
					const titles = systemPrompt
						.split(PROMPT_SEPARATOR)
						.map((part) => part.split("\n", 1)[0] ?? "");
					expect(titles.slice(0, ALWAYS_LAYERS.length)).toEqual([
						"# Shepherd",
						"# Integration: Inter agent messaging",
					]);
					const gated = Object.values(GATED_TITLES);
					expect(titles.filter((title) => gated.includes(title))).toEqual(
						modules.map((module) => GATED_TITLES[module] ?? ""),
					);
					if (
						fixture.files["ws/.shepherd/charter.md"]?.includes("docs, Software")
					) {
						const details =
							'charter.md: module-token-unknown: Modules token "docs" has no known module or slot';
						expect(systemPrompt).toEndWith(`- Module problems: ${details}`);
						expect(stderr.mock.calls).toEqual([[`shepherd: ${details}\n`]]);
					}
				} finally {
					stderr.mockRestore();
				}
			});
		}
	}

	test("each gated module's source opens with the title the cases look for", () => {
		for (const [name, title] of Object.entries(GATED_TITLES)) {
			expect(
				parseModule(text(MODULE(name)), `${name}.md`, {
					package: name === "software",
				}).body,
			).toStartWith(`${title}\n`);
		}
	});

	test("a stray ancestor is still named in the header, with nothing inherited", async () => {
		const { base, cwd } = buildFrom(
			CASES["a workspace under a stray ancestor that publishes nothing"]
				?.fixture as Fixture,
		);
		const { systemPrompt } = await preview([], cwd);
		expect(systemPrompt).toContain(
			`- Enclosing workspace: ${base}/home (inherited integrations: none)`,
		);
	});

	test("Workspaces beneath lists child workspaces by relative path, sorted, and stops at each one, at hidden directories, node_modules and symlinks, and three levels down", async () => {
		const state = (dir: string) => [`${dir}/.shepherd/charter.md`, "# C\n"];
		const { cwd } = buildFrom({
			cwd: "root",
			files: Object.fromEntries([
				state("root/b"),
				state("root/a"),
				state("root/a/inside-a-workspace"),
				state("root/group/c"),
				state("root/l1/l2/l3"),
				state("root/d1/d2/d3/d4"),
				state("root/.hidden/h"),
				state("root/node_modules/pkg"),
			]),
			symlinks: { "root/link-to-a": "root/a" },
		});
		const { systemPrompt } = await preview([], cwd);
		expect(systemPrompt).toContain(
			"- Workspaces beneath: a, b, group/c, l1/l2/l3\n",
		);
	});
});

describe("print mode (B-008, AC #3)", () => {
	test("--print without a prompt fails before spawn: stderr, exit 1, no backend launched", async () => {
		const { cwd } = build("plain");
		for (const backend of BACKENDS) {
			for (const argv of [["--print"], ["--print", "   "]]) {
				const run = await execute([...argv, "--backend", backend], cwd);
				expect(run).toEqual({
					code: 1,
					stdout: "",
					stderr: 'Print mode requires a prompt: shepherd --print "..."\n',
					records: [],
				});
			}
		}
	});

	test("a backend Shepherd does not declare is refused before any launch", async () => {
		const { cwd } = build("plain");
		for (const backend of ["agy", "nope"]) {
			await expect(
				execute(["--backend", backend, "--print", "hi"], cwd),
			).rejects.toThrow(/\(declared: claude, codex, antigravity\)$/);
		}
	});

	// `prepare` trusts Troupe to refuse a backend it knows and the declaration
	// leaves out. Shepherd declares every one, so this reads a shorter copy.
	test("Troupe refuses a backend it knows and a declaration leaves out", () => {
		expect(() =>
			parseCli(
				{ ...spec(), backends: ["claude", "codex"] },
				["--backend", "antigravity"],
				{ cwd: root },
			),
		).toThrow(/antigravity.*\(declared: claude, codex\)$/);
	});

	test("--print with a prompt launches the backend in print mode with that prompt", async () => {
		const { cwd } = build("plain");
		const run = await execute(["--print", "status", "report"], cwd);
		expect(run.code).toBe(0);
		const [record] = run.records;
		expect(record?.cwd).toBe(cwd);
		expect(record?.argv).toContain("--print");
		expect(record?.argv.slice(-2)).toEqual(["--", "status report"]);
	});

	test("previewing --print without a prompt still shows the prompt, as the legacy launcher did", async () => {
		const { cwd } = build("plain");
		const envelope = await preview(["--print"], cwd);
		expect(envelope).toMatchObject({ code: 0, stderr: "", initialPrompt: "" });
		expect(envelope.argv).toContain("--print");
	});

	test("Codex print mode ignores configured interactive defaults", async () => {
		const { cwd } = build("plain");
		const home = join(root, "home");
		const configFile = join(home, ".config", "shepherd", "config.json");
		mkdirSync(dirname(configFile), { recursive: true });
		writeFileSync(
			configFile,
			JSON.stringify({
				codex: {
					home: join(home, "missing-codex-home"),
					model: "configured",
					effort: "high",
				},
			}),
		);
		try {
			const envelope = await preview(
				["--backend", "codex", "--print", "hi"],
				cwd,
			);
			expect(envelope).toMatchObject({ code: 0, stderr: "" });
			expect(envelope.systemPrompt).not.toContain("- Codex home:");
			expect(envelope.argv).not.toContain("configured");
			expect(envelope.argv).not.toContain('model_reasoning_effort="high"');
			const prepared = extension.prepare(
				context("codex", cwd, { mode: "print", args: ["hi"] }),
			);
			expect(prepared).not.toHaveProperty("codexHome");
			expect(prepared).not.toHaveProperty("model");
			expect(prepared).not.toHaveProperty("effort");
		} finally {
			rmSync(configFile, { force: true });
		}
	});
});

describe("framework flags and passthrough (D-028, AC #6)", () => {
	test("an invalid user config fails the launch with exit 2", async () => {
		const { cwd } = build("plain");
		const configFile = join(root, "home", ".config", "shepherd", "config.json");
		mkdirSync(dirname(configFile), { recursive: true });
		writeFileSync(configFile, JSON.stringify({ sessionPrefix: "wrong-scope" }));
		try {
			const run = await execute(["hello"], cwd);
			expect(run).toEqual({
				code: 2,
				stdout: "",
				stderr: `shepherd: ${configFile}: sessionPrefix: unknown key\n`,
				records: [],
			});
		} finally {
			rmSync(configFile, { force: true });
		}
	});

	test("an invalid workspace config warns only interactively and uses the directory prefix", async () => {
		const { cwd } = buildFrom({
			cwd: "fallback",
			files: {
				"fallback/.shepherd/charter.md": "# Charter\n",
				"fallback/.shepherd/config.json": JSON.stringify({
					sessionPrefix: "bad prefix",
				}),
			},
		});
		const configFile = join(cwd, ".shepherd", "config.json");
		const warning = `shepherd: ${configFile}: sessionPrefix: must start with a letter and contain only letters, digits, and hyphens`;
		const interactive = await execute(["hello"], cwd);
		expect(interactive).toMatchObject({
			code: 0,
			stdout: `${warning}\n`,
			stderr: "",
		});
		const interactiveArgv = interactive.records[0]?.argv ?? [];
		expect(interactiveArgv[interactiveArgv.indexOf("-n") + 1]).toBe(
			"fallback-1002",
		);

		const printed = await execute(["--print", "hello"], cwd);
		expect(printed.code).toBe(0);
		expect(printed.stdout).not.toContain(warning);
		expect(printed.records).toHaveLength(1);
	});

	test("Codex config supplies home, model, effort, and the home header", async () => {
		const { cwd } = build("plain");
		const home = join(root, "home");
		const codexHome = join(home, ".codex-work");
		const configFile = join(home, ".config", "shepherd", "config.json");
		mkdirSync(codexHome, { recursive: true });
		mkdirSync(dirname(configFile), { recursive: true });
		writeFileSync(
			configFile,
			JSON.stringify({
				codex: { home: codexHome, model: "gpt-5.6-sol", effort: "high" },
			}),
		);
		try {
			const envelope = await preview(["--backend", "codex"], cwd);
			expect(envelope.systemPrompt).toContain(
				`- Codex home: ${codexHome} (config)`,
			);
			expect(envelope.argv[envelope.argv.indexOf("-m") + 1]).toBe(
				"gpt-5.6-sol",
			);
			expect(envelope.argv).toContain('model_reasoning_effort="high"');

			const run = await execute(["--backend", "codex", "hello"], cwd);
			expect(run.code).toBe(0);
			expect(run.records[0]?.codexHome).toBe(codexHome);
		} finally {
			rmSync(configFile, { force: true });
			rmSync(codexHome, { recursive: true, force: true });
		}
	});

	test("explicit Codex launch values override config defaults", async () => {
		const { cwd } = build("plain");
		const home = join(root, "home");
		const environmentHome = join(home, ".codex-environment");
		const configFile = join(home, ".config", "shepherd", "config.json");
		mkdirSync(dirname(configFile), { recursive: true });
		writeFileSync(
			configFile,
			JSON.stringify({
				codex: {
					home: join(home, "missing-configured-home"),
					model: "configured",
					effort: "high",
				},
			}),
		);
		try {
			const result = shepherd.prepare(
				context("codex", cwd, {
					passthrough: ["-m", "launch", "-c", "model_reasoning_effort=low"],
				}),
				{
					...testToolEnv(context("codex", cwd)),
					env: { CODEX_HOME: environmentHome },
				},
			);
			expect(result).toMatchObject({ codexHome: environmentHome });
			expect(result).not.toHaveProperty("model");
			expect(result).not.toHaveProperty("effort");
			expect(result).toHaveProperty("systemPromptFragments");
			expect(JSON.stringify(result)).toContain(
				`- Codex home: ${environmentHome} (environment)`,
			);
		} finally {
			rmSync(configFile, { force: true });
		}
	});

	test("Codex homeFile selects the first non-empty path", () => {
		const { cwd } = build("plain");
		const home = join(root, "home");
		const codexHome = join(home, ".codex-file");
		const homeFile = join(home, ".codex-active");
		mkdirSync(codexHome, { recursive: true });
		writeFileSync(homeFile, "\n~/.codex-file\nignored\n");
		const configFile = join(home, ".config", "shepherd", "config.json");
		mkdirSync(dirname(configFile), { recursive: true });
		writeFileSync(configFile, JSON.stringify({ codex: { homeFile } }));
		try {
			expect(extension.prepare(context("codex", cwd))).toMatchObject({
				codexHome,
			});
		} finally {
			rmSync(configFile, { force: true });
			rmSync(homeFile, { force: true });
			rmSync(codexHome, { recursive: true, force: true });
		}
	});

	test("resumes and forks keep Codex home and withhold configured defaults", async () => {
		const { cwd } = build("plain");
		const home = join(root, "home");
		const codexHome = join(home, ".codex-history");
		const configFile = join(home, ".config", "shepherd", "config.json");
		mkdirSync(codexHome, { recursive: true });
		mkdirSync(dirname(configFile), { recursive: true });
		writeFileSync(
			configFile,
			JSON.stringify({
				codex: { home: codexHome, model: "configured", effort: "high" },
			}),
		);
		try {
			for (const passthrough of [
				["resume", "id"],
				["fork", "id"],
			]) {
				const result = extension.prepare(
					context("codex", cwd, { passthrough }),
				);
				expect(result).toMatchObject({ codexHome });
				expect(result).not.toHaveProperty("model");
				expect(result).not.toHaveProperty("effort");
				expect(result).not.toHaveProperty("sessionName");
				expect(JSON.stringify(result)).not.toMatch(/- Session name:/);
			}
			const explicit = extension.prepare(
				context("codex", cwd, {
					passthrough: ["resume"],
					modelFromFlag: true,
				}),
			);
			expect(explicit).not.toHaveProperty("model");
			const envelope = await preview(
				["--backend", "codex", "--model", "launch", "--", "resume"],
				cwd,
			);
			expect(envelope.argv[envelope.argv.indexOf("-m") + 1]).toBe("launch");
			expect(envelope.argv).not.toContain('model_reasoning_effort="high"');
		} finally {
			rmSync(configFile, { force: true });
			rmSync(codexHome, { recursive: true, force: true });
		}
	});

	test("a typed model plus a passthrough model exits 2 on both backends", async () => {
		const { cwd } = build("plain");
		for (const backend of BACKENDS) {
			for (const tail of [["-m", "tail"], ["--model=tail"]]) {
				const run = await execute(
					["--backend", backend, "--model", "typed", "--", ...tail],
					cwd,
				);
				expect(run.code).toBe(2);
				expect(run.stderr).toContain("model given twice: --model and");
				expect(run.records).toEqual([]);
			}
		}
	});

	test("a missing configured home fails only a Codex launch", () => {
		const { cwd } = build("plain");
		const home = join(root, "home");
		const missing = join(home, "missing-codex-home");
		const configFile = join(home, ".config", "shepherd", "config.json");
		mkdirSync(dirname(configFile), { recursive: true });
		writeFileSync(configFile, JSON.stringify({ codex: { home: missing } }));
		try {
			expect(extension.prepare(context("claude", cwd))).not.toHaveProperty(
				"exit",
			);
			expect(extension.prepare(context("codex", cwd))).toEqual({
				exit: {
					message: `${configFile}: Codex home is not an existing directory: ${missing}\n`,
					code: 2,
					stream: "stderr",
				},
			});
		} finally {
			rmSync(configFile, { force: true });
		}
	});

	test("a default interactive Claude launch returns and forwards its name", async () => {
		const { cwd } = build("plain");
		const prepared = extension.prepare(context("claude", cwd));
		expect(prepared).toMatchObject({ sessionName: "ws-1002" });
		const envelope = await preview([], cwd);
		expect(envelope.systemPrompt).toContain(
			"- Session name: ws-1002 (set by the launcher: use it as it stands in CURRENT.md and in messages, do not rename yourself)",
		);
		expect(envelope.argv.filter((token) => token === "-n")).toHaveLength(1);
		expect(envelope.argv[envelope.argv.indexOf("-n") + 1]).toBe("ws-1002");
	});

	test("the injected clock supplies both the header date and session name", () => {
		const { cwd } = build("plain");
		const ctx = context("claude", cwd);
		const result = shepherd.prepare(ctx, {
			...testToolEnv(ctx),
			now: new Date(2026, 10, 7, 12),
		});
		expect(result).toMatchObject({ sessionName: "ws-1107" });
		expect(JSON.stringify(result)).toContain("- Date: 2026-11-07");
		expect(JSON.stringify(result)).toContain(
			"- Session name: ws-1107 (set by the launcher: use it as it stands in CURRENT.md and in messages, do not rename yourself)",
		);
	});

	test("Claude registry names move the launcher name to the b suffix", () => {
		const tree = makeTree({
			"home/.claude/sessions/123.json": JSON.stringify({
				pid: 123,
				name: "workspace-1005",
				cwd: "/elsewhere",
				status: "running",
			}),
			"workspace/.shepherd/charter.md": "# Charter\n",
		});
		try {
			const cwd = join(tree.root, "workspace");
			const result = shepherd.prepare(
				context("claude", cwd),
				fakeToolEnv({
					home: join(tree.root, "home"),
					cwd,
					alivePids: [123],
				}),
			);
			expect(result).toMatchObject({ sessionName: "workspace-1005b" });
			expect(JSON.stringify(result)).toContain(
				"- Session name: workspace-1005b (set by the launcher: use it as it stands in CURRENT.md and in messages, do not rename yourself)",
			);
		} finally {
			tree.cleanup();
		}
	});

	test("Codex index names move the suggested name to the b suffix", () => {
		const tree = makeTree({
			"home/.codex/session_index.jsonl": `${JSON.stringify({ id: "one", thread_name: "workspace-1005" })}\n`,
			"workspace/.shepherd/charter.md": "# Charter\n",
		});
		try {
			const cwd = join(tree.root, "workspace");
			const result = shepherd.prepare(
				context("codex", cwd),
				fakeToolEnv({ home: join(tree.root, "home"), cwd }),
			);
			expect(result).not.toHaveProperty("sessionName");
			expect(JSON.stringify(result)).toContain(
				"suggested workspace-1005b, then record the name the host reports",
			);
		} finally {
			tree.cleanup();
		}
	});

	test("a typed Claude name reaches the argv once and a passthrough name is not added", async () => {
		const { cwd } = build("plain");
		const typed = await preview(["-n", "forge-1002"], cwd);
		expect(typed.code).toBe(0);
		expect(typed.argv.filter((token) => token === "-n")).toHaveLength(1);
		expect(typed.argv[typed.argv.indexOf("-n") + 1]).toBe("forge-1002");
		expect(typed.systemPrompt).toContain(
			"- Session name: forge-1002 (set by the launcher: use it as it stands in CURRENT.md and in messages, do not rename yourself)",
		);

		const passthrough = await preview(["--", "-n", "tail-1002"], cwd);
		expect(passthrough.code).toBe(0);
		expect(passthrough.argv.filter((token) => token === "-n")).toHaveLength(1);
		expect(passthrough.systemPrompt).toContain(
			"- Session name: tail-1002 (given at launch: use it as it stands in CURRENT.md and in messages, do not rename yourself)",
		);
	});

	test("invalid, duplicate, resumed, and Codex names exit 2", async () => {
		const { cwd } = build("plain");
		for (const [argv, message] of [
			[["-n", "invalid"], "session name must start with a letter"],
			[
				["-n", "forge-1002", "--", "--name=other-1002"],
				"session name given twice",
			],
			[
				["-n", "forge-1002", "--", "--resume"],
				"a resumed session keeps its name",
			],
			[
				["-n", "forge-1002", "--", "--resume", "x", "--fork-session"],
				"a resumed session keeps its name",
			],
			[
				["--", "--resume", "x", "--fork-session", "-n", "forge-1002"],
				"a resumed session keeps its name",
			],
			[
				["--backend", "codex", "-n", "forge-1002", "--", "fork", "id"],
				"a resumed session keeps its name",
			],
			[
				["--backend", "codex", "-n", "forge-1002"],
				"Codex takes no session name at launch",
			],
		] as const) {
			const run = await execute([...argv], cwd);
			expect(run.code).toBe(2);
			expect(run.stderr).toContain(message);
			expect(run.records).toEqual([]);
		}
	});

	test("resumes and forks emit no Session name line, and print mode gets no name", async () => {
		const { cwd } = build("plain");
		for (const argv of [
			["--", "--resume", "x"],
			["--", "--resume", "x", "--fork-session"],
			["--backend", "codex", "--", "resume", "id"],
			["--backend", "codex", "--", "fork", "id"],
		]) {
			const envelope = await preview(argv, cwd);
			expect({ code: envelope.code, stderr: envelope.stderr }).toEqual({
				code: 0,
				stderr: "",
			});
			expect(envelope.systemPrompt).not.toMatch(/^- Session name:/m);
			expect(envelope.argv).not.toContain("-n");
			for (const token of argv.slice(argv.indexOf("--") + 1)) {
				expect(envelope.argv).toContain(token);
			}
		}

		const printed = await preview(["--print", "summary"], cwd);
		expect(printed.systemPrompt).not.toContain("- Session name:");
		expect(printed.argv).not.toContain("-n");
	});

	test("Codex suggests a name for new sessions", async () => {
		const { cwd } = build("plain");
		const envelope = await preview(["--backend", "codex"], cwd);
		expect(envelope.systemPrompt).toContain(
			"- Session name: not set (Codex takes no name at launch: name it with its rename dialog, suggested ws-1002, then record the name the host reports)",
		);
		expect(envelope.argv).not.toContain("-n");
	});

	test("an interactive launch starts in the requested --cwd with the composed prompt", async () => {
		const { cwd } = build("nested-inherited");
		const elsewhere = build("plain").cwd;
		const run = await execute(["--cwd", cwd, "hello"], elsewhere);
		expect(run.code).toBe(0);
		const [record] = run.records;
		expect(record?.cwd).toBe(cwd);
		const argv = record?.argv ?? [];
		const prompt = argv[argv.indexOf("--append-system-prompt") + 1];
		expect(prompt).toContain(`- Launch directory: ${cwd}`);
		expect(argv).not.toContain("--cwd");
		expect(argv.slice(-2)).toEqual(["--", "hello"]);
	});

	test("--resume after -- reaches the backend argv on both backends", async () => {
		const { cwd } = build("plain");
		for (const backend of BACKENDS) {
			const run = await execute(
				["--backend", backend, "hi", "--", "--resume", "abc"],
				cwd,
			);
			expect(run.code).toBe(0);
			const argv = run.records[0]?.argv ?? [];
			const at = argv.indexOf("--resume");
			expect(at).toBeGreaterThan(0);
			expect(argv[at + 1]).toBe("abc");
			expect(argv.slice(-2)).toEqual(["--", "hi"]);
		}
	});

	test("--resume and --permission-mode before -- fail as unknown flags, before prepare", () => {
		for (const flag of ["--resume", "--permission-mode"]) {
			let stderr = "";
			let prepared = false;
			const outcome = resolveCli(spec(), [flag, "x"], {
				cwd: build("plain").cwd,
				stdout: () => {},
				stderr: (chunk) => {
					stderr += chunk;
				},
				isDirectory: () => {
					prepared = true;
					return true;
				},
			});
			expect(outcome).toMatchObject({ exitCode: 2 });
			expect(stderr).toContain(`unknown option "${flag}"`);
			expect(prepared).toBe(false);
		}
	});

	// The legacy launcher read `--model haiku` as `--model true` plus a
	// positional, and let `--permission-mode default` swallow the next flag.
	test("framework --model haiku reaches the argv as haiku on both backends", async () => {
		const { cwd } = build("plain");
		const run = await execute(["--model", "haiku", "hi"], cwd);
		const argv = run.records[0]?.argv ?? [];
		expect(argv[argv.indexOf("--model") + 1]).toBe("haiku");
		expect(argv.slice(-2)).toEqual(["--", "hi"]);
		const codex = await execute(
			["--backend", "codex", "--model=haiku", "hi"],
			cwd,
		);
		const codexArgv = codex.records[0]?.argv ?? [];
		expect(codexArgv[codexArgv.indexOf("-m") + 1]).toBe("haiku");
		expect(codexArgv.slice(-2)).toEqual(["--", "hi"]);
	});

	test("-- --permission-mode default --resume x reaches the backend verbatim", async () => {
		const { cwd } = build("plain");
		const run = await execute(
			["hi", "--", "--permission-mode", "default", "--resume", "x"],
			cwd,
		);
		expect(run.code).toBe(0);
		const argv = run.records[0]?.argv ?? [];
		const at = argv.indexOf("--permission-mode");
		expect(argv.slice(at, at + 4)).toEqual([
			"--permission-mode",
			"default",
			"--resume",
			"x",
		]);
		expect(argv.filter((arg) => arg === "--permission-mode")).toHaveLength(1);
		expect(argv.slice(-2)).toEqual(["--", "hi"]);
	});

	test("the Claude launch carries no MCP config, and an inherited CLAUDE_PROJECT_DIR does not reach it", async () => {
		const { cwd } = build("nested-inherited");
		// As when Shepherd starts from inside another Claude Code session.
		const run = await execute(["hi"], cwd, {
			CLAUDE_PROJECT_DIR: join(root, "parent-session-project"),
		});
		expect(run.code).toBe(0);
		expect(run.records[0]?.argv).not.toContain("--mcp-config");
		expect(run.records).toHaveLength(1);
		expect(run.records[0]).not.toHaveProperty("claudeProjectDir");
	});

	test("FORGE_BACKEND is not read: the default backend is the first declared", async () => {
		const { cwd } = build("plain");
		const saved = process.env.FORGE_BACKEND;
		process.env.FORGE_BACKEND = "codex-cli";
		try {
			const envelope = await preview([], cwd);
			expect(envelope.text.startsWith("Backend: claude\n")).toBe(true);
		} finally {
			if (saved === undefined) delete process.env.FORGE_BACKEND;
			else process.env.FORGE_BACKEND = saved;
		}
	});
});

// The whole argv and header of one fresh and one resumed launch per backend, so
// work on another backend cannot move a byte of either. The prompt's other
// layers are held by the fixtures above.
describe("the whole argv and header of a launch", () => {
	const header = (cwd: string, lines: string[]) =>
		[
			"# Shepherd session context",
			"",
			`- Launch directory: ${cwd}`,
			`- State directory: ${cwd}/.shepherd`,
			"- Date: 2026-10-02",
			...lines,
			"- Terminal host: none",
			"- Enclosing workspace: none",
			"- Workspaces beneath: none within 3 levels",
			"- Gated modules loaded: none",
			"- Charter: loaded",
			"- Workspace-local integrations loaded: local-a.md",
		].join("\n");
	const DELEGATES = "delegates: Claude 45%, Codex 80%, other backends 45%";

	test("claude, fresh and resumed", async () => {
		const { cwd } = build("plain");
		const settings = settingsWith({ allow: STATIC_RULES });
		for (const [tail, model, naming, name] of [
			[
				[],
				"backend default (unknown)",
				[
					"- Session name: ws-1002 (set by the launcher: use it as it stands in CURRENT.md and in messages, do not rename yourself)",
				],
				["-n", "ws-1002"],
			],
			[["--resume", "abc"], "saved conversation (unknown)", [], []],
		] as const) {
			const run = await execute(["hi", "--", ...tail], cwd);
			expect(run).toMatchObject({ code: 0, stdout: "", stderr: "" });
			const argv = run.records[0]?.argv ?? [];
			const prompt = argv[argv.indexOf("--append-system-prompt") + 1] ?? "";
			expect(argv).toEqual([
				"--append-system-prompt",
				prompt,
				...name,
				"--settings",
				settings,
				...tail,
				"--",
				"hi",
			]);
			expect(prompt.split(PROMPT_SEPARATOR).at(-1)).toBe(
				header(cwd, [
					"- Backend: claude-cli",
					`- Model: ${model}; handoff ceiling: 450K tokens, notices every 50K, last call 550K, compaction about 667K; delegates: Claude 300K tokens, Codex 80% of context window, other backends 45% of context window`,
					...naming,
				]),
			);
		}
	});

	test("codex, fresh and resumed", async () => {
		const { cwd } = build("plain");
		for (const [tail, model, naming] of [
			[
				[],
				"backend default (unknown)",
				[
					"- Session name: not set (Codex takes no name at launch: name it with its rename dialog, suggested ws-1002, then record the name the host reports)",
				],
			],
			[["resume", "abc"], "saved conversation (unknown)", []],
		] as const) {
			const run = await execute(
				["--backend", "codex", "hi", "--", ...tail],
				cwd,
			);
			expect(run).toMatchObject({ code: 0, stdout: "", stderr: "" });
			const argv = run.records[0]?.argv ?? [];
			const config =
				argv.find((arg) => arg.startsWith("developer_instructions=")) ?? "";
			expect(argv).toEqual(["-c", config, ...tail, "--", "hi"]);
			const prompt: string = JSON.parse(
				config.slice("developer_instructions=".length),
			);
			expect(prompt.split(PROMPT_SEPARATOR).at(-1)).toBe(
				header(cwd, [
					"- Backend: codex-cli",
					`- Model: ${model}; handoff ceiling: 80% of context window; ${DELEGATES}`,
					...naming,
					`- Codex home: ${join(root, "home", ".codex")} (Codex default)`,
				]),
			);
		}
	});

	// Print mode and the other backends are outside the context notices: this
	// was written before them and holds both to what they had. The exception
	// is `autoCompactEnabled`, which only the declaration can pass, so it
	// reaches print mode too.
	test("print mode, on each backend", async () => {
		const { cwd } = build("plain");
		const lines = (label: string, ceiling: number) => [
			`- Backend: ${label}`,
			`- Model: backend default (unknown); handoff ceiling: ${ceiling}% of context window; ${DELEGATES}`,
		];
		const claude = await execute(["--print", "hi"], cwd);
		expect(claude).toMatchObject({ code: 0, stderr: "" });
		const claudeArgv = claude.records[0]?.argv ?? [];
		const claudePrompt =
			claudeArgv[claudeArgv.indexOf("--append-system-prompt") + 1] ?? "";
		expect(claudeArgv).toEqual([
			"--print",
			"--append-system-prompt",
			claudePrompt,
			"--settings",
			JSON.stringify({
				permissions: { allow: STATIC_RULES },
				autoCompactEnabled: true,
			}),
			"--",
			"hi",
		]);
		expect(claudePrompt.split(PROMPT_SEPARATOR).at(-1)).toBe(
			header(cwd, lines("claude-cli", 45)),
		);
		const codex = await preview(["--backend", "codex", "--print", "hi"], cwd);
		expect(codex.argv).toEqual([
			"codex",
			"exec",
			"--skip-git-repo-check",
			"-c",
			`developer_instructions=${JSON.stringify(codex.systemPrompt)}`,
			"--",
			"hi",
		]);
		expect(codex.systemPrompt.split(PROMPT_SEPARATOR).at(-1)).toBe(
			header(cwd, lines("codex-cli", 80)),
		);
		const agy = await preview(
			["--backend", "antigravity", "--print", "hi"],
			cwd,
		);
		expect(agy.systemPrompt.split(PROMPT_SEPARATOR).at(-1)).toBe(
			header(cwd, lines("antigravity-cli", 45)),
		);
		expect(agy.argv.join(" ")).not.toContain("--settings");
	});
});

// The notices reach interactive Claude launches only, and nothing but another
// `--settings` or the two window overrides can change what they get.
describe("context notices at a launch (docs/SHEPHERD.md)", () => {
	const whole = settingsWith({ allow: STATIC_RULES });
	const claudeArgv = async (
		argv: string[],
		env: Record<string, string> = {},
		config?: object,
	) => {
		const { cwd } = build("plain");
		if (config)
			write(join(cwd, ".shepherd/config.json"), JSON.stringify(config));
		const run = await execute(
			argv,
			cwd,
			{},
			{
				prepare: (ctx) => shepherd.prepare(ctx, { ...testToolEnv(ctx), env }),
			},
		);
		return { ...run, argv: run.records[0]?.argv ?? [] };
	};

	test("the four numbers are always 450000 50000 550000 700000", async () => {
		for (const [argv, env, config] of [
			[[], {}, undefined],
			[["--model", "haiku"], {}, undefined],
			[["--", "--resume", "abc"], {}, undefined],
			[["--", "--continue"], {}, undefined],
			[["--", "--autocompact", "150k"], {}, undefined],
			[
				[],
				{
					CLAUDE_CODE_AUTO_COMPACT_WINDOW: "150000",
					SHEPHERD_CONTEXT_NOTICE: "1 2 3 4",
				},
				undefined,
			],
			[[], {}, { handoffCeilings: { claude: 20, haiku: 10, default: 5 } }],
		] as [string[], Record<string, string>, object | undefined][])
			expect((await claudeArgv(argv, env, config)).argv).toContain(whole);
	});

	// `-p` after `--` makes a print session of what the launcher calls an
	// interactive one.
	test("a print session asked for after -- gets none", async () => {
		for (const flag of ["-p", "--print"]) {
			const { argv, stdout } = await claudeArgv([
				"hi",
				"--",
				flag,
				"--autocompact",
				"150k",
			]);
			expect(argv.join(" ")).not.toContain("context-notice");
			expect(argv.join(" ")).toContain(
				"handoff ceiling: 45% of context window",
			);
			expect(stdout).toBe("");
		}
	});

	const WINDOW = (what: string) =>
		`shepherd: ${what} overrides the 700K compaction window the context notices count on, so compaction may come before the last call; start without it\n`;
	const SETTINGS =
		"shepherd: --settings after -- replaces the settings Shepherd passes: this session has no context notices, no 700K compaction window and none of Shepherd's allow rules\n";
	const VARIABLE = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "123456" };

	test("one line says what overrides the window, one what replaces the settings, and the launch goes on", async () => {
		for (const [tail, env, lines] of [
			[[], {}, ""],
			[[], { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "" }, ""],
			[["--autocompact", "500k"], {}, WINDOW("--autocompact after --")],
			[["--autocompact=500k"], {}, WINDOW("--autocompact after --")],
			[
				[],
				VARIABLE,
				WINDOW("CLAUDE_CODE_AUTO_COMPACT_WINDOW in the environment"),
			],
			[
				["--autocompact", "500k"],
				VARIABLE,
				WINDOW(
					"--autocompact after -- and CLAUDE_CODE_AUTO_COMPACT_WINDOW in the environment",
				),
			],
			[["--settings", "{}"], {}, SETTINGS],
			[["--settings={}"], {}, SETTINGS],
			[
				["--settings", "{}", "--autocompact", "500k"],
				{},
				WINDOW("--autocompact after --") + SETTINGS,
			],
			// Past the backend's own separator it is text.
			[["--", "--settings"], {}, ""],
		] as [string[], Record<string, string>, string][]) {
			const run = await claudeArgv(["--", ...tail], env);
			expect(run).toMatchObject({ code: 0, stdout: lines, stderr: "" });
			expect(run.argv).toContain(whole);
			expect(run.argv.slice(-tail.length || undefined)).toEqual(
				tail.length ? tail : run.argv,
			);
		}
	});

	// The header names the notices only where the settings can carry them.
	test("--settings after -- leaves the header its percentage", async () => {
		for (const [tail, ceiling] of [
			[[], "450K tokens, notices every 50K"],
			[["--autocompact", "500k"], "450K tokens, notices every 50K"],
			[["--", "--settings"], "450K tokens, notices every 50K"],
			[["--settings", "{}"], "45% of context window"],
			[["--settings={}"], "45% of context window"],
		] as [string[], string][]) {
			const { argv } = await claudeArgv(["--", ...tail]);
			const model = argv
				.join("\n")
				.split("\n")
				.filter((line) => line.startsWith("- Model:"));
			expect(model).toEqual([
				expect.stringContaining(`; handoff ceiling: ${ceiling}`),
			]);
		}
	});

	// Core has one rule for a header that names notices and one for a header
	// that names none, so each launch must compose the header of its own rule.
	test("a launch without notices is told to hand off at the ceiling", async () => {
		const { cwd } = build("plain");
		const NONE =
			"Where the line names no notices, none will come: read your own usage periodically however the host exposes it, and hand off at the ceiling.";
		for (const [argv, notices] of [
			[[], true],
			[["--", "--settings", "{}"], false],
			[["--print", "hi"], false],
			[["--", "-p"], false],
			[["--backend", "codex"], false],
			[["--backend", "codex", "--print", "hi"], false],
			[["--backend", "antigravity"], false],
			[["--backend", "antigravity", "--print", "hi"], false],
		] as [string[], boolean][]) {
			const { systemPrompt } = await preview(argv, cwd);
			// It ends the paragraph: what stood after it would reach the sessions
			// without notices too.
			expect(systemPrompt.split(NONE)).toHaveLength(2);
			expect(systemPrompt).toContain(`${NONE}\n\n`);
			// The permission to go on stands under the other header only.
			expect(systemPrompt).toContain(
				"Where that line names notices, the ceiling is in tokens",
			);
			expect(systemPrompt).not.toContain("Past the ceiling you may go on");
			const model = systemPrompt
				.split("\n")
				.filter((line) => line.startsWith("- Model:"));
			expect(model).toHaveLength(1);
			expect(model[0]?.includes("notices")).toBe(notices);
		}
	});

	test("print mode, a preview and Codex print no such line", async () => {
		const { cwd } = build("plain");
		const ext = {
			prepare: (ctx: PrepareContext) =>
				shepherd.prepare(ctx, { ...testToolEnv(ctx), env: VARIABLE }),
		};
		const tail = ["--", "--autocompact", "500k", "--settings", "{}"];
		expect(
			await execute(["--print", "hi", ...tail], cwd, {}, ext),
		).toMatchObject({ code: 0, stderr: "" });
		expect(await preview(tail, cwd, ext)).toMatchObject({
			code: 0,
			stderr: "",
		});
		for (const [backend, passthrough] of [
			["codex", []],
			["antigravity", []],
			["claude", tail.slice(1)],
		] as const)
			expect(
				await shepherd.prepare(
					context(backend, cwd, {
						passthrough,
						preview: false,
						mode: backend === "claude" ? "print" : "interactive",
						args: ["hi"],
					}),
					{ ...testToolEnv(context(backend, cwd)), env: VARIABLE },
				),
			).not.toHaveProperty("beforeRunMessages");
	});
});

/** Every harness's session id variables, as a shell inside that harness has them. */
const CLAUDE_IDS = {
	CLAUDE_PID: "4242",
	CLAUDE_CODE_SESSION_ID: "claude-session",
};
const CODEX_IDS = { CODEX_THREAD_ID: "codex-thread" };

/**
 * The environment a launch from a shell with `env` hands the harness, without
 * what every child gets here: PATH, the output file, TMPDIR and the fake's own.
 */
async function childEnv(
	backend: Backend,
	argv: string[],
	cwd: string,
	env: Record<string, string>,
): Promise<Record<string, string>> {
	const bin = join(root, `env-${counter++}`);
	const out = join(bin, "env.txt");
	mkdirSync(bin);
	const name = backend === "antigravity" ? "agy" : backend;
	writeFileSync(
		join(bin, name),
		'#!/bin/sh\nexec /usr/bin/env > "$ENV_OUT"\n',
		{ mode: 0o755 },
	);
	const run = await execute(
		["--backend", backend, ...argv],
		cwd,
		{ ...env, HOME: root, PATH: bin, ENV_OUT: out },
		hostExtension(env),
	);
	expect(run.code).toBe(0);
	const seen: Record<string, string> = {};
	for (const line of readFileSync(out, "utf8").trimEnd().split("\n")) {
		const at = line.indexOf("=");
		seen[line.slice(0, at)] = line.slice(at + 1);
	}
	for (const key of [
		"PATH",
		"HOME",
		"ENV_OUT",
		"FAKE_RECORD",
		"TMPDIR",
		"PWD",
		"OLDPWD",
		"SHLVL",
		"_",
	])
		delete seen[key];
	return seen;
}

/** A resume on each backend, as its own CLI spells it. */
const RESUME: Record<Backend, string[]> = {
	claude: ["--", "--resume", "id"],
	codex: ["--", "resume", "id"],
	antigravity: ["--", "--conversation", "id"],
};

describe("the environment a launch hands the harness", () => {
	// Without agy's id variables a Claude or Codex child gets what the shell had
	// and SHEPHERD_WORKSPACE, whichever harness that shell ran in.
	test("claude and codex get the shell's own and the workspace, nothing else", async () => {
		const { cwd } = build("plain");
		for (const backend of BACKENDS)
			for (const env of [
				{},
				{ OTHER: "kept" },
				CLAUDE_IDS,
				CODEX_IDS,
				{ ...CLAUDE_IDS, ...CODEX_IDS },
			] as Record<string, string>[])
				for (const argv of [["hi"], ["--print", "hi"], RESUME[backend]])
					expect(await childEnv(backend, argv, cwd, env)).toEqual({
						...env,
						SHEPHERD_WORKSPACE: cwd,
					});
	});

	// Each harness's shell is known by its id variables, and a child inherits
	// its launcher's: left in place they would make one session look like
	// another. Blank reads as absent; the framework cannot unset one.
	test("the ids of another harness reach the child blank, and only those that were set", async () => {
		const { cwd } = build("plain");
		const agyIds = {
			ANTIGRAVITY_ROOT_CONVERSATION_ID: "agy-root",
			ANTIGRAVITY_CONVERSATION_ID: "agy-conversation",
		};
		const blank = (ids: Record<string, string>) =>
			Object.fromEntries(Object.keys(ids).map((key) => [key, ""]));
		for (const [backend, own, foreign] of [
			["antigravity", agyIds, { ...CLAUDE_IDS, ...CODEX_IDS }],
			["antigravity", {}, CLAUDE_IDS],
			["antigravity", {}, { CLAUDE_PID: "4242" }],
			["antigravity", agyIds, CODEX_IDS],
			["antigravity", { OTHER: "kept" }, {}],
			["claude", { ...CLAUDE_IDS, ...CODEX_IDS }, agyIds],
			["claude", {}, { ANTIGRAVITY_CONVERSATION_ID: "agy-conversation" }],
			["codex", { ...CLAUDE_IDS, ...CODEX_IDS }, agyIds],
		] as [Backend, Record<string, string>, Record<string, string>][])
			for (const argv of [["hi"], ["--print", "hi"], RESUME[backend]])
				expect(
					await childEnv(backend, argv, cwd, { ...own, ...foreign }),
				).toEqual({ ...own, ...blank(foreign), SHEPHERD_WORKSPACE: cwd });
	});
});

/** The arguments Troupe's adapter puts before the passthrough on Antigravity. */
const agyArgv = (overlay: string) => [
	"--add-dir",
	overlay,
	"--agent",
	"troupe-shepherd",
];

describe("the Antigravity backend", () => {
	const agy = (...argv: string[]) => ["--backend", "antigravity", ...argv];

	// Only header lines may differ between backends: the layers are the same
	// text, and the fake agy records the agent file the prompt travels in.
	test("a launch delivers the Claude launch's layers with a header of its own", async () => {
		const { cwd } = build("nested-inherited");
		const run = await execute(agy("hi"), cwd);
		expect(run).toMatchObject({ code: 0, stdout: "", stderr: "" });
		const [record] = run.records;
		expect(record?.name).toBe("agy");
		expect(record?.cwd).toBe(cwd);
		const { systemPrompt } = await preview(agy(), cwd);
		expect(
			record?.overlayFiles?.[".agents/agents/troupe-shepherd.md"]?.content,
		).toEndWith(`\n---\n${systemPrompt}\n`);

		const claude = (await preview([], cwd)).systemPrompt;
		const parts = systemPrompt.split(PROMPT_SEPARATOR);
		const claudeParts = claude.split(PROMPT_SEPARATOR);
		expect(parts.slice(0, -1)).toEqual(claudeParts.slice(0, -1));
		expect(parts.at(-1)).toBe(
			(claudeParts.at(-1) ?? "")
				.replace("- Backend: claude-cli", "- Backend: antigravity-cli")
				.replace(
					/^- Model: .*$/m,
					"- Model: backend default (unknown); handoff ceiling: 45% of context window; delegates: Claude 45%, Codex 80%, other backends 45%",
				)
				.replace(
					/^- Session name: .*$/m,
					"- Session name: not set (ask the user for your name before you certify the record, suggested child-1002)",
				),
		);
	});

	// The family of a model wins over the backend, as on Claude and Codex, so
	// only a model without a family takes the default.
	test("the ceiling is the default one unless the model has a family or an entry", async () => {
		const { cwd } = build("plain");
		const ceiling = async (...args: string[]) =>
			/^- Model: (.*?)% of context window/m.exec(
				(await preview(agy(...args), cwd)).systemPrompt,
			)?.[1];
		expect(await ceiling()).toBe(
			"backend default (unknown); handoff ceiling: 45",
		);
		expect(await ceiling("--", "--conversation", "x")).toBe(
			"saved conversation (unknown); handoff ceiling: 45",
		);
		write(
			join(cwd, ".shepherd/config.json"),
			JSON.stringify({ handoffCeilings: { default: 52, "gemini-x": 61 } }),
		);
		for (const [args, expected] of [
			[["--model", "gemini-y"], "gemini-y; handoff ceiling: 52"],
			[["--", "--model=gemini-y"], "gemini-y; handoff ceiling: 52"],
			[["--model", "gemini-x"], "gemini-x; handoff ceiling: 61"],
			[["--model", "gpt-y"], "gpt-y; handoff ceiling: 80"],
			// One dash or two; the last of several, as agy's parser takes it.
			[["--", "-model", "gpt-y"], "gpt-y; handoff ceiling: 80"],
			[["--", "-model=gpt-y"], "gpt-y; handoff ceiling: 80"],
			[
				["--", "--model", "gemini-x", "-model=gpt-y"],
				"gpt-y; handoff ceiling: 80",
			],
			[
				["--", "--model=gpt-y", "--model="],
				"backend default (unknown); handoff ceiling: 52",
			],
			// Another flag's value, a flag agy lacks and Codex's assignment
			// name no model.
			[
				["--", "-i", "--model=gpt-y"],
				"backend default (unknown); handoff ceiling: 52",
			],
			[["--", "-m", "gpt-y"], "backend default (unknown); handoff ceiling: 52"],
			[
				["--", "-c", "model=gpt-y"],
				"saved conversation (unknown); handoff ceiling: 52",
			],
		] as const)
			expect(await ceiling(...args)).toBe(expected);
	});

	test("a model on both sides of the separator exits 2 before any launch", async () => {
		const { cwd } = build("plain");
		for (const [tail, token] of [
			[["--model", "b"], "--model"],
			[["-model", "b"], "-model"],
			[["-model=b"], "-model=b"],
			[["--model="], "--model="],
		] as const)
			expect(await execute(agy("--model", "a", "--", ...tail), cwd)).toEqual({
				code: 2,
				stdout: "",
				stderr: `model given twice: --model and ${token} after --\n`,
				records: [],
			});
	});

	const NAMED =
		"- Session name: forge-1002 (set by the launcher). Pass `--session forge-1002` to `shepherd tool checkpoint --apply`. Never take your name from the record, a label or a title.";

	// The name reaches the session in its prompt alone: agy has no flag for one,
	// and the framework throws on a session name for any backend but Claude.
	test("a name before the separator reaches the header and nothing else, on core and off it", async () => {
		const { cwd } = build("plain");
		const core = { HC_TERMINAL_ID: "t7", HC_TERMINAL_SOCKET: socketPath() };
		for (const ext of [
			hostExtension({}, refuseSeams()),
			hostExtension(core, proofSeams(process.pid)),
		])
			for (const [mode, prompt] of [
				[[], "--prompt-interactive=hi"],
				[["--print"], "--print=hi"],
			] as const) {
				const run = await execute(
					agy("-n", "forge-1002", ...mode, "hi"),
					cwd,
					{},
					ext,
				);
				expect(run).toMatchObject({ code: 0, stderr: "" });
				const [record] = run.records;
				expect(record?.argv).toEqual([
					...agyArgv(record?.argv[1] ?? ""),
					prompt,
				]);
				expect(
					record?.overlayFiles?.[".agents/agents/troupe-shepherd.md"]?.content,
				).toContain(`\n${NAMED}\n`);
			}
	});

	test("a name exits 2 before any launch after the separator, on a resume and out of shape", async () => {
		const { cwd } = build("plain");
		const after =
			"agy takes no session name after --; give it to the launcher as -n <name> before --\n";
		const resumed =
			"a resumed agy session keeps the name it was launched with; resume it without a name\n";
		const shape =
			"session name must start with a letter and contain at least one hyphen-separated letters-or-digits segment\n";
		for (const [argv, stderr] of [
			[["--", "-n", "forge-1002"], after],
			[["--", "--name=forge-1002"], after],
			[["--print", "hi", "--", "-n", "forge-1002"], after],
			[["-n", "forge-1002", "--", "--conversation", "x"], resumed],
			[["-n", "forge-1002", "--", "--resume", "x"], resumed],
			[["-n", "forge-1002", "--", "-r", "x"], resumed],
			[["-n", "forge-1002", "--", "--continue"], resumed],
			[["-n", "forge-1002", "--", "-c"], resumed],
			[["-n", "", "--", "-c"], resumed],
			[["--", "-c", "-n", "forge-1002"], resumed],
			[["-n", "invalid"], shape],
			[["-n", ""], shape],
			[["--name="], shape],
		] as const)
			expect(await execute(agy(...argv), cwd)).toEqual({
				code: 2,
				stdout: "",
				stderr,
				records: [],
			});
	});

	test("a preview refuses a name with exit 1, as on the other backends", async () => {
		const { cwd } = build("plain");
		for (const argv of [
			agy("--", "-n", "forge-1002"),
			["--backend", "codex", "-n", "forge-1002"],
			["-n", "invalid"],
		])
			expect(await preview(argv, cwd)).toMatchObject({ code: 1, text: "" });
	});

	// The rule is agy's alone: Codex gets a passthrough -n as typed.
	test("a passthrough -n still reaches Codex", async () => {
		const { cwd } = build("plain");
		const run = await execute(
			["--backend", "codex", "hi", "--", "-n", "forge-1002"],
			cwd,
		);
		expect(run).toMatchObject({ code: 0, stderr: "" });
		expect(run.records[0]?.argv.slice(-4)).toEqual([
			"-n",
			"forge-1002",
			"--",
			"hi",
		]);
	});

	/**
	 * What prepare returns in a workspace whose record is `files`, launched on
	 * 2026-10-05 while the Claude registry runs `running`, each a name or an
	 * entry's own fields.
	 */
	function launchBeside(
		running: (string | { name: string; nameSource: string })[],
		files: Record<string, string>,
		backend: Backend = "antigravity",
		flags: Record<string, string> = {},
	): string {
		const tree = makeTree({
			"workspace/.shepherd/charter.md": "# Charter\n",
			...Object.fromEntries(
				running.map((entry, index) => [
					`home/.claude/sessions/${index + 100}.json`,
					JSON.stringify({
						pid: index + 100,
						cwd: "/elsewhere",
						...(typeof entry === "string" ? { name: entry } : entry),
					}),
				]),
			),
			...Object.fromEntries(
				Object.entries(files).map(([path, body]) => [
					`workspace/.shepherd/${path}`,
					body,
				]),
			),
		});
		try {
			const cwd = join(tree.root, "workspace");
			return JSON.stringify(
				shepherd.prepare(
					context(backend, cwd, { flags }),
					fakeToolEnv({
						home: join(tree.root, "home"),
						cwd,
						// The last registry entry is a session that has ended.
						alivePids: running.slice(0, -1).map((_, index) => index + 100),
					}),
				),
			);
		} finally {
			tree.cleanup();
		}
	}

	// A name in use, or one a reader of the record would take for someone
	// else's, is not offered. A record that cannot be read blocks no launch.
	test("the suggested name is neither running nor in the record", () => {
		const suggested = (...args: Parameters<typeof launchBeside>) =>
			/suggested ([\w-]+)/.exec(launchBeside(...args))?.[1];
		const ended = "ended-1";
		expect(suggested([ended], {})).toBe("workspace-1005");
		expect(suggested(["workspace-1005"], {})).toBe("workspace-1005");
		expect(suggested(["workspace-1005", ended], {})).toBe("workspace-1005b");
		expect(
			suggested(["workspace-1005", ended], {
				"CURRENT.md":
					"Updated: 2026-10-05 09:00, workspace-1005b\n\n## Live sessions\n- workspace-1005c: agy, gemini\n- workspace-1005d: Claude Code, retired\n",
				"checkpoint.json": JSON.stringify({
					schema: 1,
					revision: 1,
					written: "2026-10-05T09:00:00+00:00",
					session: "workspace-1005e",
					snapshot: "checkpoints/CURRENT.r1",
					journal: { from: null, to: null, count: 0 },
					files: {
						"CURRENT.md": null,
						"MEMORY.md": null,
						"docs/INDEX.md": null,
						"pending.md": null,
						"charter.md": null,
					},
					evidence: {},
				}),
			}),
		).toBe("workspace-1005f");
		expect(suggested([ended], { "checkpoint.json": "{" })).toBe(
			"workspace-1005",
		);
		expect(suggested([ended], { "CURRENT.md/file": "" })).toBe(
			"workspace-1005",
		);
	});

	// The record does not move the names of the other backends' launches.
	test("a name live in the Claude registry is refused on agy alone", () => {
		const running = ["forge-1002", "forge-1003"];
		const refused = launchBeside(running, {}, "antigravity", {
			name: "forge-1002",
		});
		expect(JSON.parse(refused)).toEqual({
			exit: {
				message:
					"session name forge-1002 is already running; choose another or end that session first\n",
				code: 2,
				stream: "stderr",
			},
		});
		expect(
			launchBeside(running, {}, "antigravity", { name: "forge-1003" }),
		).toContain("- Session name: forge-1003 (set by the launcher). ");
		// A name Claude Code made up is still what that session is shown as.
		expect(
			launchBeside(
				[{ name: "forge-1002", nameSource: "derived" }, "ended-1"],
				{},
				"antigravity",
				{ name: "forge-1002" },
			),
		).toBe(refused);
		// Listed is not running: a name only the record holds may be taken over.
		expect(
			launchBeside(
				[],
				{
					"CURRENT.md":
						"Updated: 2026-10-05 09:00, forge-1002\n\n## Live sessions\n- forge-1002: agy\n",
				},
				"antigravity",
				{ name: "forge-1002" },
			),
		).toContain("- Session name: forge-1002 (set by the launcher). ");
		expect(
			JSON.parse(launchBeside(running, {}, "claude", { name: "forge-1002" })),
		).toMatchObject({ sessionName: "forge-1002" });
		const record = {
			"CURRENT.md": "Updated: 2026-10-05 09:00, workspace-1005\n",
		};
		expect(JSON.parse(launchBeside([], record, "claude"))).toMatchObject({
			sessionName: "workspace-1005",
		});
		expect(launchBeside([], record, "codex")).toContain(
			"suggested workspace-1005,",
		);
	});

	// A read that is not needed can only hold a launch up.
	test("a launch reads the record and the registry only for what needs them", () => {
		const { cwd } = build("plain");
		const record = spyOn(sessionName, "recordedNames");
		const registry = spyOn(sessions, "claudeSessions");
		const reads = (
			overrides: Partial<PrepareContext>,
			backend: Backend = "antigravity",
		) => {
			record.mockClear();
			registry.mockClear();
			const ctx = context(backend, cwd, overrides);
			shepherd.prepare(ctx, testToolEnv(ctx));
			return [record.mock.calls.length, registry.mock.calls.length];
		};
		try {
			const print = { mode: "print", args: ["hi"] } as const;
			const name = { flags: { name: "forge-1002" } };
			const resume = { passthrough: ["--conversation", "id"] };
			expect(reads({})).toEqual([1, 1]);
			expect(reads(name)).toEqual([0, 1]);
			expect(reads({ ...print, ...name })).toEqual([0, 1]);
			expect(reads(print)).toEqual([0, 0]);
			expect(reads(resume)).toEqual([0, 0]);
			expect(reads({ ...print, ...resume })).toEqual([0, 0]);
			expect(reads({}, "claude")).toEqual([0, 1]);
			expect(reads({}, "codex")).toEqual([0, 0]);
		} finally {
			record.mockRestore();
			registry.mockRestore();
		}
	});

	// A FIFO without a writer would hold the launch forever, so it runs in a
	// process that can be stopped. Every entry's process counts as alive.
	test("an agy launch skips registry entries that are not small regular files", () => {
		const entry = (pid: number, name: string) =>
			JSON.stringify({ pid, name, cwd: "/elsewhere" });
		const tree = makeTree({
			"workspace/.shepherd/charter.md": "# Charter\n",
			"home/.claude/sessions/1.json": entry(1, "workspace-1005"),
			"home/.claude/sessions/2.json": entry(2, "workspace-1005b").padEnd(
				1024 * 1024,
			),
			"home/.claude/sessions/3.json": entry(3, "workspace-1005c").padEnd(
				1024 * 1024 + 1,
			),
			"home/linked.json": entry(4, "workspace-1005d"),
		});
		try {
			const registry = join(tree.root, "home/.claude/sessions");
			symlinkSync(
				join(tree.root, "home/linked.json"),
				join(registry, "4.json"),
			);
			mkdirSync(join(registry, "5.json"));
			const script = `
				import { prepare } from ${JSON.stringify(EXTENSION_FILE)};
				const [root, backend, name] = process.argv.slice(-3);
				const cwd = root + "/workspace";
				const now = new Date(2026, 9, 5, 9);
				console.log(JSON.stringify(prepare(
					{ flags: name === "none" ? {} : { name }, args: [], passthrough: [], cwd, backend, mode: "interactive", preview: true },
					{ cwd, home: root + "/home", env: {}, now, clock: () => now, pidAlive: () => true },
				)));`;
			const launch = (backend: Backend, name = "none") =>
				spawnSync(
					process.execPath,
					["-e", script, "--", tree.root, backend, name],
					{ encoding: "utf8", timeout: 10_000 },
				).stdout;
			// The bounds are agy's: Claude's default name avoids all four.
			expect(launch("claude")).toContain('"sessionName":"workspace-1005e"');
			expect(spawnSync("mkfifo", [join(registry, "6.json")]).status).toBe(0);
			expect(launch("antigravity")).toContain("suggested workspace-1005c)");
			expect(launch("antigravity", "workspace-1005b")).toContain(
				"session name workspace-1005b is already running",
			);
			for (const name of ["workspace-1005c", "workspace-1005d"])
				expect(launch("antigravity", name)).toContain(
					`- Session name: ${name} (set by the launcher). `,
				);
		} finally {
			tree.cleanup();
		}
	});

	test("a prompt that looks like a name flag launches", async () => {
		const { cwd } = build("plain");
		const run = await execute(agy("--", "--prompt-interactive", "-n"), cwd);
		expect(run).toMatchObject({ code: 0, stderr: "" });
		expect(run.records[0]?.argv.slice(-2)).toEqual([
			"--prompt-interactive",
			"-n",
		]);
	});

	test("a resume and print mode carry no Session name line", async () => {
		const { cwd } = build("plain");
		for (const argv of [
			["--", "--conversation", "x"],
			["--", "-c"],
			["--print", "summary"],
		]) {
			const envelope = await preview(agy(...argv), cwd);
			expect(envelope).toMatchObject({ code: 0, stderr: "" });
			expect(envelope.systemPrompt).not.toContain("- Session name:");
		}
	});

	// The owner chooses the permission mode at launch: the launcher adds no
	// flag, rule or setting on agy, not even where Claude gets rules (an
	// enclosing workspace, a core terminal, a package with read tools).
	test("the launcher adds no permission or sandbox flag and passes the rest through as typed", async () => {
		const base = join(root, `agy-${counter++}`);
		write(join(base, ".shepherd/charter.md"), "# Parent\n");
		write(join(base, "ws/.shepherd/charter.md"), "# Ws\n\nModules: software\n");
		const cwd = join(base, "ws");
		const core = { HC_TERMINAL_ID: "t7", HC_TERMINAL_SOCKET: socketPath() };
		for (const ext of [
			hostExtension({}, refuseSeams()),
			hostExtension(core, proofSeams(process.pid)),
		]) {
			// The same workspace and host do give Claude rules.
			expect(
				JSON.stringify(settingsOf((await preview([], cwd, ext)).argv)),
			).toContain("Bash(shepherd tool software publish-check *)");
			for (const [mode, prompt] of [
				[[], "--prompt-interactive=hi"],
				[["--print"], "--print=hi"],
			] as const)
				for (const tail of [
					[],
					["--dangerously-skip-permissions"],
					["--sandbox", "--mode", "plan"],
					["--conversation", "x"],
				]) {
					const run = await execute(
						agy(...mode, "hi", "--", ...tail),
						cwd,
						{},
						ext,
					);
					expect({ code: run.code, stderr: run.stderr }).toEqual({
						code: 0,
						stderr: "",
					});
					const argv = run.records[0]?.argv ?? [];
					expect(argv).toEqual([...agyArgv(argv[1] ?? ""), ...tail, prompt]);
				}
		}
	});
});

describe("preview is side-effect free (D-012)", () => {
	test("every preview leaves the fixture byte-for-byte unchanged and prints only the envelope", async () => {
		for (const name of Object.keys(FIXTURE_SET)) {
			const { base, cwd } = build(name);
			for (const argv of [[], ["hi"], ["--print"]]) {
				for (const backend of BACKENDS) {
					const before = snapshotTree(base);
					const envelope = await preview([...argv, "--backend", backend], cwd);
					expect(snapshotTree(base)).toEqual(before);
					expect(envelope.code).toBe(0);
					expect(envelope.stderr).toBe("");
					expect(envelope.text.startsWith(`Backend: ${backend}\n`)).toBe(true);
				}
			}
		}
	});
});

describe("staged context flag refusals", () => {
	for (const [name, value, owner] of [
		["budget", "10", "start"],
		["stdin", undefined, "journal"],
		["token", "r0-000000000000", "checkpoint"],
		["session", "T12", "checkpoint"],
		["accept-dropped", "reason", "checkpoint"],
		["claim-name", undefined, "checkpoint"],
		["since", "2026-10-01", "query journal"],
		["max", "5", "query journal"],
		["all", undefined, "check and tool query"],
	] as const) {
		test(`launch refuses --${name} with its owner`, async () => {
			const { cwd } = build("plain");
			const flags = value === undefined ? [`--${name}`] : [`--${name}`, value];
			for (const backend of BACKENDS) {
				expect(await execute(["--backend", backend, ...flags], cwd)).toEqual({
					code: 2,
					stdout: "",
					stderr: `shepherd: --${name} applies only to tool ${owner}\n`,
					records: [],
				});
			}
		});
	}
	for (const command of ["start", "journal", "checkpoint", "unlock"]) {
		test(`tool ${command} refuses --show-prompt`, async () => {
			const { cwd } = build("plain");
			for (const backend of BACKENDS) {
				expect(
					await preview(["--backend", backend, "tool", command], cwd),
				).toMatchObject({
					code: 1,
					text: "",
					stderr: `shepherd tool ${command} does not launch a session; drop --show-prompt\n`,
					argv: [],
				});
			}
		});
	}
});

test("journal clock notice reaches stderr separately from the JSON exit message", async () => {
	const { cwd } = build("plain");
	for (const backend of BACKENDS) {
		const chunks: string[] = [];
		const stderr = spyOn(process.stderr, "write").mockImplementation(
			(chunk) => {
				chunks.push(String(chunk));
				return true;
			},
		);
		try {
			const output = await shepherd.prepare(
				context(backend, cwd, {
					args: ["tool", "journal", "09:30 UTC: A discovery"],
					flags: { json: true },
					preview: false,
				}),
				fakeToolEnv({ cwd, home: join(root, "home") }),
			);
			expect(chunks).toEqual(["time comes from the clock\n"]);
			expect(output).toMatchObject({ exit: { code: 0, stream: "stdout" } });
			if (!("exit" in output)) throw new Error("expected tool exit");
			expect(JSON.parse(output.exit.message).text).toEndWith(" A discovery");
			expect(output.exit.message).not.toContain("time comes from the clock");
		} finally {
			stderr.mockRestore();
		}
	}
});

describe("model handoff header", () => {
	test("names backend defaults when the CLI model is unknown", async () => {
		const { cwd } = build("plain");
		for (const backend of BACKENDS) {
			const envelope = await preview(["--backend", backend], cwd);
			expect(envelope.systemPrompt).toContain(
				`- Model: backend default (unknown); handoff ceiling: ${backend === "claude" ? "450K tokens, notices" : "80% of context window"}`,
			);
		}
	});

	test("resolves framework and passthrough models including unknown families", async () => {
		const { cwd } = build("plain");
		write(
			join(cwd, ".shepherd/config.json"),
			JSON.stringify({ handoffCeilings: { "gpt-custom": 92 } }),
		);
		for (const [backend, args, model, ceiling] of [
			["claude", ["--model", "sonnet"], "sonnet", "450K tokens"],
			["codex", ["--model", "gpt-custom"], "gpt-custom", "92%"],
			["codex", ["--", "-m", "gpt-5.6-sol"], "gpt-5.6-sol", "80%"],
			[
				"claude",
				["--", "--model=claude-opus-4-6"],
				"claude-opus-4-6",
				"450K tokens",
			],
			["claude", ["--print", "hi", "--model", "sonnet"], "sonnet", "45%"],
			["codex", ["--model", "other-model"], "other-model", "80%"],
		] as const) {
			const envelope = await preview(["--backend", backend, ...args], cwd);
			expect(envelope.systemPrompt).toContain(
				`- Model: ${model}; handoff ceiling: ${ceiling}`,
			);
		}
	});

	test("configured Codex model applies only to new interactive launches", async () => {
		const { cwd } = build("plain");
		const home = join(root, "handoff-home");
		write(
			join(home, ".config/shepherd/config.json"),
			JSON.stringify({
				codex: { model: "gpt-custom" },
				handoffCeilings: { "gpt-custom": 91 },
			}),
		);
		for (const [overrides, expected] of [
			[{}, "gpt-custom; handoff ceiling: 91%"],
			[{ passthrough: ["--model="] }, "gpt-custom; handoff ceiling: 91%"],
			[{ passthrough: ["--model", ""] }, "gpt-custom; handoff ceiling: 91%"],
			[
				{ mode: "print", args: ["hi"] },
				"backend default (unknown); handoff ceiling: 80%",
			],
			[
				{ passthrough: ["resume"] },
				"saved conversation (unknown); handoff ceiling: 80%",
			],
			[
				{ passthrough: ["fork"] },
				"saved conversation (unknown); handoff ceiling: 80%",
			],
			[
				{ passthrough: ["--", "-m", "text"] },
				"gpt-custom; handoff ceiling: 91%",
			],
		] as [Partial<PrepareContext>, string][]) {
			const result = await shepherd.prepare(
				context("codex", cwd, overrides),
				fakeToolEnv({ cwd, home, env: {} }),
			);
			if ("exit" in result) throw new Error("unexpected exit");
			expect(result.systemPromptFragments?.at(-1)).toContain(
				`- Model: ${expected}`,
			);
		}
	});

	test("core uses the header ceiling within the 4100 word budget", () => {
		const core = text("system-prompts/shepherd/core.md");
		const handoff =
			core.split("## Hand off before you degrade")[1]?.split("\n## ")[0] ?? "";
		const delegates =
			core
				.split("\n")
				.find((line) => line.startsWith("- **Spend delegate context")) ?? "";
		expect(handoff).toMatch(/quality.*falls.*before.*window.*fills/);
		expect(handoff).toMatch(/ceiling.*header.*Model|Model.*header.*ceiling/);
		expect(delegates).toMatch(/ceiling.*header|header.*ceiling/);
		expect(core).not.toContain("40 to 50 percent");
		const count = Bun.spawnSync([
			"wc",
			"-w",
			join(repo, "system-prompts/shepherd/core.md"),
		]);
		expect(count.exitCode).toBe(0);
		expect(
			Number(count.stdout.toString().trim().split(/\s+/)[0]),
		).toBeLessThanOrEqual(4100);
	});
});

test("handoff family and fallback defaults can be configured", async () => {
	const { cwd } = build("plain");
	write(
		join(cwd, ".shepherd/config.json"),
		JSON.stringify({ handoffCeilings: { claude: 48, codex: 88, default: 55 } }),
	);
	for (const [backend, model, ceiling] of [
		["claude", "haiku", 48],
		["codex", "gpt-5", 88],
		["codex", "other", 88],
	] as const) {
		// An interactive Claude session has its ceiling in tokens, so the
		// configured one shows in print mode.
		const envelope = await preview(
			["--backend", backend, "--model", model, "--print", "hi"],
			cwd,
		);
		expect(envelope.systemPrompt).toContain(
			`- Model: ${model}; handoff ceiling: ${ceiling}% of context window`,
		);
	}
});

test("delegate ceilings on the Model line include resolved families and exact overrides", async () => {
	const { cwd } = build("plain");
	write(
		join(cwd, ".shepherd/config.json"),
		JSON.stringify({
			handoffCeilings: {
				claude: 48,
				codex: 88,
				default: 55,
				"gpt-custom": 92,
				"claude-custom": 47,
			},
		}),
	);
	const modelLine = async (...args: string[]) =>
		(await preview(args, cwd)).systemPrompt
			.split("\n")
			.find((line) => line.startsWith("- Model:"));
	expect(await modelLine("--print", "hi")).toEndWith(
		"delegates: Claude 48%, Codex 88%, other backends 55%; model overrides: gpt-custom 92%, claude-custom 47%",
	);
	// An interactive Claude Shepherd uses no Claude entry: its delegates'
	// ceiling is in tokens too.
	expect(await modelLine()).toEndWith(
		"delegates: Claude 300K tokens, Codex 88% of context window, other backends 55% of context window; model overrides: gpt-custom 92%",
	);
});

test("empty passthrough model values use the backend default label", async () => {
	const { cwd } = build("plain");
	for (const args of [
		["--", "--model="],
		["--", "--model", ""],
	]) {
		const envelope = await preview(["--backend", "codex", ...args], cwd);
		expect(envelope.systemPrompt).toContain(
			"- Model: backend default (unknown); handoff ceiling: 80%",
		);
	}
});

test("Codex config overrides select the header model and stop at the backend separator", async () => {
	const { cwd } = build("plain");
	for (const value of ["model=gpt-5", 'model="gpt-5"']) {
		const envelope = await preview(
			[
				"--backend",
				"codex",
				"--",
				"-c",
				"model_reasoning_effort=low",
				"-c",
				value,
			],
			cwd,
		);
		expect(envelope.systemPrompt).toContain(
			"- Model: gpt-5; handoff ceiling: 80%",
		);
		const afterSeparator = await preview(
			["--backend", "codex", "--", "--", "-c", value],
			cwd,
		);
		expect(afterSeparator.systemPrompt).toContain(
			"- Model: backend default (unknown)",
		);
	}
});

describe("module failures degrade with notices on both backends", () => {
	const doc = (name: string, extra: string, body: string) =>
		`---\nname: ${name}\ntype: domain\ndescription: rules\nbudget: 10\n${extra}---\n${body}`;
	const cases = [
		[
			"invalid local",
			{
				"workspace/.shepherd/integrations/bad.md": doc(
					"bad",
					"extra: true\n",
					"degraded local\n",
				),
			},
			"",
			"module-schema",
			"degraded local\n",
		],
		[
			"invalid inherited",
			{
				".shepherd/integrations/bad.md": doc(
					"bad",
					"budget: bad\n",
					"degraded inherited\n",
				),
			},
			"",
			"module-schema",
			"degraded inherited\n",
		],
		[
			"unclosed",
			{ "workspace/.shepherd/integrations/bad.md": "---\nname: bad\nskipped" },
			"",
			"module-schema",
			"",
		],
		[
			"explicit conflict",
			{
				"workspace/.shepherd/integrations/alpha.md": doc(
					"alpha",
					"provides: craft\n",
					"alpha body\n",
				),
				"workspace/.shepherd/integrations/beta.md": doc(
					"beta",
					"provides: craft\n",
					"beta body\n",
				),
			},
			"alpha, beta",
			"module-slot-conflict",
			"",
		],
		[
			"default conflict",
			{
				"workspace/.shepherd/integrations/alpha.md": doc(
					"alpha",
					"provides: craft\ndefault: true\n",
					"alpha body\n",
				),
				"workspace/.shepherd/integrations/beta.md": doc(
					"beta",
					"provides: craft\ndefault: true\n",
					"beta body\n",
				),
			},
			"craft",
			"module-slot-conflict",
			"",
		],
		[
			"unresolved",
			{
				"workspace/.shepherd/integrations/alpha.md": doc(
					"alpha",
					"provides: craft\n",
					"alpha body\n",
				),
			},
			"craft",
			"module-slot-unresolved",
			"",
		],
	] as const;
	for (const backend of BACKENDS)
		for (const [name, files, tokens, code, body] of cases) {
			test(`${backend}: ${name} launch, print, preview and check agree`, async () => {
				const { cwd } = buildFrom({
					cwd: "workspace",
					files: {
						".shepherd/charter.md": "",
						"workspace/.shepherd/charter.md": `Modules: ${tokens}\n`,
						...files,
					},
				});
				const expectedPrompts = new Map<boolean, string>();
				if (name === "invalid local") {
					const file = join(cwd, ".shepherd/integrations/bad.md");
					const raw = readFileSync(file, "utf8");
					writeFileSync(file, body);
					try {
						for (const print of [false, true]) {
							const clean = await preview(
								["--backend", backend, ...(print ? ["--print"] : []), "hello"],
								cwd,
							);
							expect(clean.code).toBe(0);
							expectedPrompts.set(
								print,
								`${clean.systemPrompt}\n- Module problems: ${file}: module-schema: extra: unknown key; stripped body loaded ungated`,
							);
						}
					} finally {
						writeFileSync(file, raw);
					}
				}
				const before = Object.entries(files).map(([path]) => [
					path,
					readFileSync(join(dirname(cwd), path), "utf8"),
				]);
				const stderr = spyOn(process.stderr, "write").mockImplementation(
					() => true,
				);
				try {
					const shown = await preview(["--backend", backend], cwd);
					expect(shown.code).toBe(0);
					expect(shown.systemPrompt).toContain(`- Module problems: `);
					expect(shown.systemPrompt).toContain(code);
					if (body) expect(shown.systemPrompt).toContain(body);
					expect(shown.systemPrompt).not.toContain("description: rules");
					for (const flags of [[], ["--print"]]) {
						const result = await execute(
							[
								"--backend",
								backend,
								...flags,
								"hello",
								...(backend === "codex" ? ["--", "--skip-git-repo-check"] : []),
							],
							cwd,
						);
						expect(result.code).toBe(0);
						expect(result.records).toHaveLength(1);
						const argv = result.records[0]?.argv ?? [];
						expect(argv.join("\n")).toContain(code);
						expect(argv.join("\n")).not.toContain("description: rules");
						const received =
							backend === "claude"
								? argv[argv.indexOf("--append-system-prompt") + 1]
								: JSON.parse(
										(
											argv.find((arg) =>
												arg.startsWith("developer_instructions="),
											) ?? ""
										).slice("developer_instructions=".length),
									);
						if (name === "invalid local")
							expect(received).toBe(expectedPrompts.get(flags.length > 0));
						const withoutLaunchNames = (prompt: string) =>
							prompt.replace(/^- (?:Session name|Codex home):.*\n/gm, "");
						// Print mode has a Model line of its own on Claude.
						const same = flags.length
							? await preview(["--backend", backend, ...flags, "hello"], cwd)
							: shown;
						expect(withoutLaunchNames(received ?? "")).toBe(
							withoutLaunchNames(same.systemPrompt),
						);
						if (!body) {
							expect(received).not.toContain("alpha body");
							expect(received).not.toContain("beta body");
							expect(received).not.toContain("\nname: bad\nskipped");
						}
					}
					// One notice a run: two previews and two launches.
					expect(stderr.mock.calls).toHaveLength(4);
					for (const call of stderr.mock.calls)
						expect(String(call[0])).toBe(
							`shepherd: ${shown.systemPrompt
								.split("\n")
								.find((line) => line.startsWith("- Module problems: "))
								?.slice("- Module problems: ".length)}\n`,
						);
					const checked = await shepherd.prepare(
						context(backend, cwd, {
							args: ["tool", "check"],
							flags: { json: true },
							preview: false,
						}),
						testToolEnv(context(backend, cwd)),
					);
					if (!("exit" in checked)) throw new Error("expected tool exit");
					expect(checked.exit?.code).toBe(1);
					expect(checked.exit?.message).toContain(code);
					for (const [path, original] of before)
						expect(readFileSync(join(dirname(cwd), path ?? ""), "utf8")).toBe(
							original ?? "",
						);
				} finally {
					stderr.mockRestore();
				}
			});
		}
	for (const backend of BACKENDS)
		test(`${backend}: legacy thematic breaks load whole without problem header or stderr`, async () => {
			const raw = "---\n# Title\n---\nlegacy body\n";
			const { cwd } = buildFrom({
				cwd: "workspace",
				files: {
					"workspace/.shepherd/charter.md": "",
					"workspace/.shepherd/integrations/legacy.md": raw,
				},
			});
			const stderr = spyOn(process.stderr, "write").mockImplementation(
				() => true,
			);
			try {
				const output = await preview(["--backend", backend], cwd);
				expect(output.systemPrompt).toContain(raw);
				expect(output.systemPrompt).not.toContain("Module problems:");
				const launched = await execute(["--backend", backend, "hello"], cwd);
				expect(launched.code).toBe(0);
				expect(launched.records).toHaveLength(1);
				expect(launched.records[0]?.argv.join("\n")).not.toContain(
					"Module problems:",
				);
				expect(stderr).not.toHaveBeenCalled();
			} finally {
				stderr.mockRestore();
			}
		});
});

describe("package tools at launch (O14, O15, O16)", () => {
	const READ_RULES = [
		"Bash(shepherd tool software publish-check *)",
		"Bash(shepherd tool software contract *)",
	];
	const GUIDE_RULE = "Bash(shepherd tool guide *)";
	function softwareWorkspace(enclosing: boolean): {
		cwd: string;
		parent: string;
	} {
		const parent = join(root, `pkg-${counter++}`);
		const cwd = join(parent, "ws");
		if (enclosing) write(join(parent, ".shepherd/charter.md"), "# Parent\n");
		write(join(cwd, ".shepherd/charter.md"), "# Ws\n\nModules: software\n");
		return { cwd, parent };
	}

	test("prepare sets SHEPHERD_WORKSPACE to the launch directory on both backends", () => {
		const { cwd } = softwareWorkspace(false);
		for (const backend of BACKENDS)
			expect(extension.prepare(context(backend, cwd))).toMatchObject({
				env: { SHEPHERD_WORKSPACE: cwd },
			});
		const plain = join(root, `plain-${counter++}`);
		mkdirSync(plain);
		expect(extension.prepare(context("claude", plain))).toMatchObject({
			env: { SHEPHERD_WORKSPACE: plain },
		});
	});

	test("Claude gets one Bash rule per selected read tool, with or without an enclosing workspace", async () => {
		const alone = softwareWorkspace(false);
		expect((await preview(["--backend", "claude"], alone.cwd)).argv).toContain(
			settingsWith({ allow: [...STATIC_RULES, ...READ_RULES, GUIDE_RULE] }),
		);
		const nested = softwareWorkspace(true);
		const shared = `${realpathSync(nested.parent)}/.shepherd`;
		expect(extension.prepare(context("claude", nested.cwd))).toMatchObject({
			extraAllowRules: {
				rules: [`Read(/${shared}/**)`, ...READ_RULES, GUIDE_RULE],
				additionalDirectories: [shared],
			},
		});
	});

	test("a write tool gets no rule; an unselected package gets none", () => {
		const { cwd, parent } = softwareWorkspace(true);
		write(
			join(parent, ".shepherd/packages/mail/MODULE.md"),
			"---\nname: mail\ntype: domain\ndescription: Mail\napplies-when:\n  charter-declares: mail\nbudget: 100\ncontract: 1\ntools:\n  unread:\n    description: List unread\n    access: read\n  send:\n    description: Send a reply\n    access: write\n---\n# Mail\n",
		);
		const rules = (charter: string) => {
			write(join(cwd, ".shepherd/charter.md"), charter);
			const result = extension.prepare(context("claude", cwd));
			return "extraAllowRules" in result ? result.extraAllowRules?.rules : [];
		};
		const shared = `Read(/${realpathSync(parent)}/.shepherd/**)`;
		expect(rules("Modules: software, mail\n")).toEqual([
			shared,
			...READ_RULES,
			"Bash(shepherd tool mail unread *)",
			GUIDE_RULE,
		]);
		expect(rules("Modules: mail\n")).toEqual([
			shared,
			"Bash(shepherd tool mail unread *)",
		]);
		expect(rules("# none\n")).toEqual([shared]);
		expect(rules("Modules: software\n")?.join("\n")).not.toContain(
			"builder-hooks",
		);
	});

	test("one guide rule on Claude when a selected package declares a guide (D5)", () => {
		const { cwd, parent } = softwareWorkspace(true);
		write(
			join(parent, ".shepherd/packages/notes/MODULE.md"),
			"---\nname: notes\ntype: domain\ndescription: Notes\napplies-when:\n  charter-declares: notes\nbudget: 100\ncontract: 1\nguides:\n  filing:\n    description: How to file a note\n---\n# Notes\n",
		);
		write(
			join(parent, ".shepherd/packages/notes/guides/filing.md"),
			"# Filing\n",
		);
		const shared = `Read(/${realpathSync(parent)}/.shepherd/**)`;
		write(join(cwd, ".shepherd/charter.md"), "Modules: notes\n");
		expect(extension.prepare(context("claude", cwd))).toMatchObject({
			extraAllowRules: { rules: [shared, GUIDE_RULE] },
		});
		write(join(cwd, ".shepherd/charter.md"), "Modules: software, notes\n");
		expect(extension.prepare(context("claude", cwd))).toMatchObject({
			extraAllowRules: { rules: [shared, ...READ_RULES, GUIDE_RULE] },
		});
		expect(extension.prepare(context("codex", cwd))).not.toHaveProperty(
			"extraAllowRules",
		);
		for (const name of ["SHEPHERD.md", "PACKAGES.md"])
			expect(
				readFileSync(join(repo, "docs", name), "utf8").replace(/\s+/g, " "),
			).toContain(
				"`Bash(shepherd tool guide *)` once a selected package declares a guide",
			);
	});

	test("Codex gets no rule object and a software workspace previews with exit 0", async () => {
		for (const enclosing of [false, true]) {
			const { cwd } = softwareWorkspace(enclosing);
			expect(extension.prepare(context("codex", cwd))).not.toHaveProperty(
				"extraAllowRules",
			);
			const envelope = await preview(["--backend", "codex"], cwd);
			expect({ code: envelope.code, stderr: envelope.stderr }).toEqual({
				code: 0,
				stderr: "",
			});
			expect(envelope.systemPrompt).toContain(
				"- Package tools: software publish-check (read)",
			);
		}
	});
});

type Seams = Partial<Pick<ToolEnv, "coreRequest" | "parentPid" | "runCommand">>;

/** A TUI pane's variables, with a made up pane id. */
const TUI_ENV = {
	TERM_PROGRAM: "herdr",
	HERDR_ENV: "1",
	HERDR_PANE_ID: "w3:p12",
};

/**
 * The extension with a `ToolEnv` of the test's own: `env` is the only
 * environment it sees, never this process's, and `seams` are the core seams.
 */
function hostExtension(
	env: Record<string, string>,
	seams: Seams = {},
): typeof extension {
	return {
		prepare: (ctx: PrepareContext) =>
			shepherd.prepare(ctx, { ...testToolEnv(ctx), env, ...seams }),
	};
}

describe("terminal host on the header", () => {
	// The header names the host after the launcher's own lines, once.
	test("the TUI header has a Terminal host line", async () => {
		const { cwd } = build("plain");
		for (const backend of BACKENDS) {
			const { systemPrompt } = await preview(
				["--backend", backend],
				cwd,
				hostExtension(TUI_ENV),
			);
			const lines = (systemPrompt.split(PROMPT_SEPARATOR).at(-1) ?? "").split(
				"\n",
			);
			expect(lines.filter((l) => l.startsWith("- Terminal host:"))).toEqual([
				"- Terminal host: Herdr (TUI), pane w3:p12",
			]);
			expect(lines.indexOf("- Terminal host: Herdr (TUI), pane w3:p12")).toBe(
				lines.indexOf("- Enclosing workspace: none") - 1,
			);
		}
	});

	// Only the matching host module loads: outside both hosts, none.
	test("a session outside both hosts loads no Herdr module", async () => {
		const { cwd } = build("plain");
		const herdr =
			parseModule(text(MODULE("herdr")), "herdr.md").body ?? "unparsed";
		for (const backend of BACKENDS) {
			const { systemPrompt } = await preview(["--backend", backend], cwd);
			expect(systemPrompt).not.toContain("# Integration: Herdr\n");
			expect(systemPrompt).not.toContain(herdr);
		}
	});

	// Every form of the line, each in its place: TUI with and without a pane,
	// core, none, none with a reason (a two line ps error is one line), and
	// the tail when both hosts' variables are set.
	test("each form of the Terminal host line, once and before the enclosing workspace", async () => {
		const { cwd } = build("plain");
		const core = { HC_TERMINAL_ID: "t7", HC_TERMINAL_SOCKET: socketPath() };
		const tail =
			"; both Herdr and herdr-core variables are set here (shepherd tool doctor says how to clear that)";
		const cases: [Record<string, string>, Seams, string][] = [
			[TUI_ENV, refuseSeams(), "Herdr (TUI), pane w3:p12"],
			[
				{ TERM_PROGRAM: "herdr", HERDR_ENV: "1" },
				refuseSeams(),
				"Herdr (TUI), pane unknown",
			],
			[core, proofSeams(process.pid), "herdr-core, terminal t7"],
			[{}, refuseSeams(), "none"],
			[
				core,
				proofSeams(999_999, async () => 1),
				"none (HC_TERMINAL_ID is set: this process does not run inside terminal t7)",
			],
			[
				core,
				rejectingSeams(),
				"none (HC_TERMINAL_ID is set: no core socket answered)",
			],
			[
				core,
				proofSeams(999_999, async () => {
					throw new Error("ps: first line\n  second line");
				}),
				"none (HC_TERMINAL_ID is set: the ancestor walk failed: ps: first line second line)",
			],
			[
				{ ...TUI_ENV, HC_TERMINAL_ID: "t7" },
				refuseSeams(),
				`Herdr (TUI), pane w3:p12${tail}`,
			],
			[
				{ ...core, HERDR_ENV: "1", TERM_PROGRAM: "ghostty" },
				proofSeams(process.pid),
				`herdr-core, terminal t7${tail}`,
			],
		];
		for (const [env, seams, expected] of cases)
			for (const backend of BACKENDS) {
				const envelope = await preview(
					["--backend", backend],
					cwd,
					hostExtension(env, seams),
				);
				expect({ code: envelope.code, stderr: envelope.stderr }).toEqual({
					code: 0,
					stderr: "",
				});
				expect(hostLines(envelope.systemPrompt)).toEqual([
					`- Terminal host: ${expected}`,
				]);
			}
	});

	// A resume and a fork compose for the host this launch runs in, with the
	// line once in its place; a preview prints no notice.
	test("a resume and a fork preview carry the Terminal host line once", async () => {
		const { cwd } = build("plain");
		for (const argv of RESUMES)
			for (const [env, seams, expected] of [
				[TUI_ENV, refuseSeams(), "Herdr (TUI), pane w3:p12"],
				[
					{ HC_TERMINAL_ID: "t7", HC_TERMINAL_SOCKET: socketPath() },
					proofSeams(process.pid),
					"herdr-core, terminal t7",
				],
				[{}, refuseSeams(), "none"],
			] as const) {
				const envelope = await preview(argv, cwd, hostExtension(env, seams));
				expect({ code: envelope.code, stderr: envelope.stderr }).toEqual({
					code: 0,
					stderr: "",
				});
				expect(envelope.text).toStartWith("Backend: ");
				expect(envelope.text).not.toContain("shepherd: terminal host:");
				expect(hostLines(envelope.systemPrompt)).toEqual([
					`- Terminal host: ${expected}`,
				]);
				expect(envelope.systemPrompt).not.toMatch(/^- Session name:/m);
			}
	});

	// With HC_TERMINAL_ID unset `prepare` stays synchronous: it asks no
	// socket and runs no command, so seams that throw are never reached.
	test("prepare without HC_TERMINAL_ID returns its result, not a promise, and calls no seam", () => {
		const { cwd } = build("plain");
		for (const env of [TUI_ENV, {}])
			for (const backend of BACKENDS) {
				const ctx = context(backend, cwd);
				const result = shepherd.prepare(ctx, {
					...testToolEnv(ctx),
					env,
					...refuseSeams(),
				});
				expect(result).not.toBeInstanceOf(Promise);
				expect(result).toHaveProperty("systemPromptFragments");
			}
	});

	// A refused launch contacts no core: every usage refusal comes before
	// detection, so with HC_TERMINAL_ID set no seam is called.
	test("a refused launch with HC_TERMINAL_ID set calls no seam", async () => {
		const { cwd } = build("plain");
		const calls: string[] = [];
		const counting: Seams = {
			coreRequest: async (_socket, method) => {
				calls.push(method);
				throw new Error("no core request may be sent");
			},
			parentPid: async (pid) => {
				calls.push(`parent of ${pid}`);
				throw new Error("no ancestor walk may run");
			},
			runCommand: async ({ argv }) => {
				calls.push(argv.join(" "));
				throw new Error("no command may run");
			},
		};
		const env = { HC_TERMINAL_ID: "t7", HC_TERMINAL_SOCKET: socketPath() };
		for (const [argv, code, stderr] of [
			[
				["--print"],
				1,
				'Print mode requires a prompt: shepherd --print "..."\n',
			],
			[
				["--name", "x", "--", "--resume", "y"],
				2,
				"a resumed session keeps its name; rename it from inside the session\n",
			],
		] as const) {
			const run = await execute(
				[...argv],
				cwd,
				{},
				hostExtension(env, counting),
			);
			expect(run).toEqual({ code, stdout: "", stderr, records: [] });
		}
		expect(calls).toEqual([]);
	});

	// A failed proof never blocks a launch: the host is none, with the reason.
	test("a launch whose core does not answer composes, exits 0 and names the reason", async () => {
		const { cwd } = build("plain");
		const run = await execute(
			["hello"],
			cwd,
			{},
			hostExtension(
				{ HC_TERMINAL_ID: "t7", HC_TERMINAL_SOCKET: socketPath() },
				rejectingSeams(),
			),
		);
		expect({ code: run.code, stdout: run.stdout, stderr: run.stderr }).toEqual({
			code: 0,
			stdout: "",
			stderr: "",
		});
		const argv = run.records[0]?.argv ?? [];
		const prompt = argv[argv.indexOf("--append-system-prompt") + 1] ?? "";
		expect(hostLines(prompt)).toEqual([
			"- Terminal host: none (HC_TERMINAL_ID is set: no core socket answered)",
		]);
	});

	// In each of the eight environments the header, the host module loaded,
	// that module's own Availability test and doctor's host:variables line
	// agree with the rule: none refuses the host the rule selected, and none
	// names a host the rule did not select without saying so.
	describe("the eight environments agree", () => {
		const sock = () => ({ HC_TERMINAL_SOCKET: socketPath() });
		const tail =
			"; both Herdr and herdr-core variables are set here (shepherd tool doctor says how to clear that)";
		const both =
			"both Herdr TUI and herdr-core variables are set (HERDR_ENV=1 and HC_TERMINAL_ID)";
		const rows: {
			name: string;
			env: () => Record<string, string>;
			seams: () => Seams;
			header: string;
			herdr: boolean;
			core: boolean;
			doctor: [string, string];
		}[] = [
			{
				name: "TUI only",
				env: () => ({
					TERM_PROGRAM: "herdr",
					HERDR_ENV: "1",
					HERDR_PANE_ID: "w3:p12",
				}),
				seams: refuseSeams,
				header: "Herdr (TUI), pane w3:p12",
				herdr: true,
				core: false,
				doctor: ["ok", "terminal host variables: Herdr TUI"],
			},
			{
				name: "HERDR_ENV=1 with another TERM_PROGRAM and no HC_TERMINAL_ID",
				env: () => ({ TERM_PROGRAM: "ghostty", HERDR_ENV: "1" }),
				seams: refuseSeams,
				header: "none",
				herdr: false,
				core: false,
				doctor: [
					"ok",
					"terminal host variables: HERDR_ENV=1 without TERM_PROGRAM=herdr (a session here is on neither host)",
				],
			},
			{
				name: "core only, the proof passes",
				env: () => ({ HC_TERMINAL_ID: "t7", ...sock() }),
				seams: () => proofSeams(process.pid),
				header: "herdr-core, terminal t7",
				herdr: false,
				core: true,
				doctor: [
					"ok",
					"terminal host variables: herdr-core (a session here is on core only if it runs inside that terminal)",
				],
			},
			{
				name: "core only, the proof fails",
				env: () => ({ HC_TERMINAL_ID: "t7", ...sock() }),
				seams: rejectingSeams,
				header: "none (HC_TERMINAL_ID is set: no core socket answered)",
				herdr: false,
				core: false,
				doctor: [
					"ok",
					"terminal host variables: herdr-core (a session here is on core only if it runs inside that terminal)",
				],
			},
			{
				name: "both, TERM_PROGRAM=ghostty, the proof passes",
				env: () => ({
					TERM_PROGRAM: "ghostty",
					HERDR_ENV: "1",
					HC_TERMINAL_ID: "t7",
					...sock(),
				}),
				seams: () => proofSeams(process.pid),
				header: `herdr-core, terminal t7${tail}`,
				herdr: false,
				core: true,
				doctor: [
					"gap",
					`${both}; a session here is on herdr-core if it runs inside that terminal, else on neither`,
				],
			},
			{
				name: "both, another TERM_PROGRAM, the proof fails",
				env: () => ({
					TERM_PROGRAM: "xterm",
					HERDR_ENV: "1",
					HC_TERMINAL_ID: "t7",
					...sock(),
				}),
				seams: () => proofSeams(process.pid, undefined, "finished"),
				header: `none (HC_TERMINAL_ID is set: terminal t7 has finished)${tail}`,
				herdr: false,
				core: false,
				doctor: [
					"gap",
					`${both}; a session here is on herdr-core if it runs inside that terminal, else on neither`,
				],
			},
			{
				name: "both, TERM_PROGRAM=herdr",
				env: () => ({ ...TUI_ENV, HC_TERMINAL_ID: "t7", ...sock() }),
				seams: refuseSeams,
				header: `Herdr (TUI), pane w3:p12${tail}`,
				herdr: true,
				core: false,
				doctor: [
					"gap",
					`${both}; with TERM_PROGRAM=herdr a session here is on the Herdr TUI`,
				],
			},
			{
				name: "neither",
				env: () => ({}),
				seams: refuseSeams,
				header: "none",
				herdr: false,
				core: false,
				doctor: ["ok", "terminal host variables: none"],
			},
		];
		for (const row of rows)
			test(row.name, async () => {
				const { cwd } = build("plain");
				const env = row.env();
				const { systemPrompt } = await preview(
					[],
					cwd,
					hostExtension(env, row.seams()),
				);
				expect(hostLines(systemPrompt)).toEqual([
					`- Terminal host: ${row.header}`,
				]);
				const herdr =
					parseModule(text(MODULE("herdr")), "herdr.md").body ?? "unparsed";
				expect(systemPrompt.includes(herdr)).toBe(row.herdr);
				// The module's own test, `test "${HERDR_ENV:-}" = 1`, wherever it loads.
				// biome-ignore lint/suspicious/noTemplateCurlyInString: the module's shell text
				expect(herdr).toContain('test "${HERDR_ENV:-}" = 1');
				if (row.herdr) expect(env.HERDR_ENV).toBe("1");
				const core =
					parseModule(text(MODULE("herdr-core")), "herdr-core.md").body ??
					"unparsed";
				expect(systemPrompt.includes(core)).toBe(row.core);
				// The core module's own test, `test -n "${HC_TERMINAL_ID:-}"`,
				// wherever it loads.
				// biome-ignore lint/suspicious/noTemplateCurlyInString: the module's shell text
				expect(core).toContain('test -n "${HC_TERMINAL_ID:-}"');
				if (row.core) expect(env.HC_TERMINAL_ID ?? "").not.toBe("");
				const bin = join(root, `doctor-bin-${counter++}`);
				mkdirSync(bin);
				const doctor = await runDoctor({
					cwd,
					home: join(root, "home"),
					env: { ...env, PATH: bin },
					now: new Date(),
					clock: () => new Date(),
					pidAlive: () => false,
					...refuseSeams(),
					runCommand: async ({ argv }) => {
						throw new Error(`doctor ran ${argv.join(" ")}`);
					},
				});
				const line = doctor.checks.find(({ id }) => id === "host:variables");
				expect([line?.status, line?.summary]).toEqual(row.doctor);
			});
	});
});

// `Bash(hc:*)` is the launcher's, for Claude in a proven core terminal only:
// after an enclosing workspace's rule, before package rules. The TUI, a
// session outside both hosts and one whose core proof fails get no such rule,
// and Codex gets no rule object on any host.
describe("the hc rule", () => {
	const core = () => ({
		HC_TERMINAL_ID: "t7",
		HC_TERMINAL_SOCKET: socketPath(),
	});
	function workspaces(): { plain: string; nested: string; shared: string } {
		const base = join(root, `hc-${counter++}`);
		write(join(base, "plain/.shepherd/charter.md"), "# Plain\n");
		write(join(base, "parent/.shepherd/charter.md"), "# Parent\n");
		write(join(base, "parent/ws/.shepherd/charter.md"), "# Ws\n");
		return {
			plain: join(base, "plain"),
			nested: join(base, "parent/ws"),
			shared: `Read(/${realpathSync(join(base, "parent"))}/.shepherd/**)`,
		};
	}
	async function prepared(
		backend: Backend,
		cwd: string,
		env: Record<string, string>,
		seams: Seams,
		overrides: Partial<PrepareContext> = {},
	) {
		const ctx = context(backend, cwd, overrides);
		return await shepherd.prepare(ctx, { ...testToolEnv(ctx), env, ...seams });
	}

	test("on core with Claude the settings allow hc", async () => {
		const { plain, nested, shared } = workspaces();
		expect(
			await prepared("claude", plain, core(), proofSeams(process.pid)),
		).toMatchObject({ extraAllowRules: { rules: ["Bash(hc:*)"] } });
		expect(
			await prepared("claude", nested, core(), proofSeams(process.pid)),
		).toMatchObject({ extraAllowRules: { rules: [shared, "Bash(hc:*)"] } });
		const { argv } = await preview(
			["--backend", "claude"],
			plain,
			hostExtension(core(), proofSeams(process.pid)),
		);
		expect(argv).toContain(
			settingsWith({ allow: [...STATIC_RULES, "Bash(hc:*)"] }),
		);
	});

	test("on the TUI, outside both hosts and after a failed proof Claude gets no hc rule", async () => {
		const { plain, nested, shared } = workspaces();
		for (const [env, seams] of [
			[TUI_ENV, refuseSeams()],
			[{}, refuseSeams()],
			[core(), rejectingSeams()],
			[{ ...TUI_ENV, ...core() }, refuseSeams()],
			[
				{ ...TUI_ENV, TERM_PROGRAM: "ghostty", ...core() },
				proofSeams(process.pid, undefined, "finished"),
			],
		] as const) {
			expect(await prepared("claude", plain, env, seams)).not.toHaveProperty(
				"extraAllowRules",
			);
			expect(await prepared("claude", nested, env, seams)).toMatchObject({
				extraAllowRules: { rules: [shared] },
			});
			const { argv } = await preview(
				["--backend", "claude"],
				plain,
				hostExtension(env, seams),
			);
			expect(argv).toContain(settingsWith({ allow: STATIC_RULES }));
		}
	});

	// As built today: neither print mode nor a resume changes the rule. A
	// conversation first launched elsewhere and resumed on core gets it too.
	test("in print mode and at a resume or continue Claude gets the hc rule on core and none outside it", async () => {
		const { plain } = workspaces();
		for (const overrides of [
			{ mode: "print", args: ["summary"], preview: false },
			{ passthrough: ["--resume", "x"], preview: false },
			{ passthrough: ["--continue"], preview: false },
		] as const) {
			expect(
				await prepared(
					"claude",
					plain,
					core(),
					proofSeams(process.pid),
					overrides,
				),
			).toMatchObject({ extraAllowRules: { rules: ["Bash(hc:*)"] } });
			expect(
				await prepared("claude", plain, {}, refuseSeams(), overrides),
			).not.toHaveProperty("extraAllowRules");
		}
	});

	test("on core Codex gets no rule object", async () => {
		const { plain, nested } = workspaces();
		for (const cwd of [plain, nested])
			expect(
				await prepared("codex", cwd, core(), proofSeams(process.pid)),
			).not.toHaveProperty("extraAllowRules");
	});
});

// Decision 6 (b): at every resume or fork inside a host the launcher prints
// one line naming the host and saying the conversation keeps its first
// prompt: on stdout before the harness starts, after any config warning;
// on stderr in print mode, where stdout is the answer. Not on a new launch,
// not outside a host, not in a preview.
describe("the resume notice inside a host", () => {
	const notice = (host: string) =>
		`shepherd: terminal host: ${host}; a resumed or forked conversation keeps the system prompt of its first launch, so if that launch was in another host, start a fresh conversation here`;
	const hosts = () =>
		[
			[TUI_ENV, refuseSeams(), "Herdr (TUI), pane w3:p12"],
			[
				{ HC_TERMINAL_ID: "t7", HC_TERMINAL_SOCKET: socketPath() },
				proofSeams(process.pid),
				"herdr-core, terminal t7",
			],
		] as const;

	// On core a Codex launch also prints the Codex line, after the notice.
	test("a resume and a fork print the line once, a new launch none", async () => {
		const { cwd } = build("plain");
		for (const [env, seams, host] of hosts()) {
			const codexLine = (argv: readonly string[]) =>
				argv.includes("codex") && "HC_TERMINAL_ID" in env
					? `${CODEX_ON_CORE}\n`
					: "";
			for (const argv of RESUMES) {
				const run = await execute(argv, cwd, {}, hostExtension(env, seams));
				expect(run).toMatchObject({
					code: 0,
					stdout: `${notice(host)}\n${codexLine(argv)}`,
					stderr: "",
				});
				expect(run.records).toHaveLength(1);
			}
			for (const argv of [["hello"], ["--backend", "codex", "hello"]]) {
				const run = await execute(argv, cwd, {}, hostExtension(env, seams));
				expect(run).toMatchObject({
					code: 0,
					stdout: codexLine(argv),
					stderr: "",
				});
			}
		}
	});

	// A preview resumes nothing: its prepare puts no notice in the list and
	// writes none to stderr; the same launch outside a preview carries it.
	test("a preview's prepare carries no notice, the launch's does", async () => {
		const { cwd } = build("plain");
		const direct: string[] = [];
		const spy = spyOn(process.stderr, "write").mockImplementation((chunk) => {
			direct.push(String(chunk));
			return true;
		});
		try {
			for (const [env, seams, host] of hosts())
				for (const mode of ["interactive", "print"] as const)
					for (const preview of [true, false]) {
						const ctx = context("claude", cwd, {
							passthrough: ["--resume", "x"],
							args: mode === "print" ? ["summary"] : [],
							mode,
							preview,
						});
						const result = await shepherd.prepare(ctx, {
							...testToolEnv(ctx),
							env,
							...seams,
						});
						const messages =
							"beforeRunMessages" in result
								? result.beforeRunMessages
								: undefined;
						expect(messages ?? []).toEqual(
							!preview && mode === "interactive" ? [notice(host)] : [],
						);
						expect(direct.splice(0)).toEqual(
							!preview && mode === "print" ? [`${notice(host)}\n`] : [],
						);
					}
		} finally {
			spy.mockRestore();
		}
	});

	test("outside a host a resume prints no line, with or without a reason", async () => {
		const { cwd } = build("plain");
		for (const [env, seams] of [
			[{}, refuseSeams()],
			[
				{ HC_TERMINAL_ID: "t7", HC_TERMINAL_SOCKET: socketPath() },
				rejectingSeams(),
			],
		] as const)
			for (const argv of RESUMES) {
				const run = await execute(argv, cwd, {}, hostExtension(env, seams));
				expect(run).toMatchObject({ code: 0, stdout: "", stderr: "" });
			}
	});

	test("the line follows a workspace config warning", async () => {
		const { cwd } = buildFrom({
			cwd: "fallback",
			files: {
				"fallback/.shepherd/charter.md": "# Charter\n",
				"fallback/.shepherd/config.json": JSON.stringify({
					sessionPrefix: "bad prefix",
				}),
			},
		});
		const warning = `shepherd: ${join(cwd, ".shepherd", "config.json")}: sessionPrefix: must start with a letter and contain only letters, digits, and hyphens`;
		const run = await execute(
			["--", "--resume", "x"],
			cwd,
			{},
			hostExtension(TUI_ENV, refuseSeams()),
		);
		expect(run).toMatchObject({
			code: 0,
			stdout: `${warning}\n${notice("Herdr (TUI), pane w3:p12")}\n`,
			stderr: "",
		});
	});

	// With both hosts' variables set the line carries the header's tail.
	test("with both hosts' variables set the line carries the header's tail", async () => {
		const { cwd } = build("plain");
		const run = await execute(
			["--", "--resume", "x"],
			cwd,
			{},
			hostExtension(
				{ ...TUI_ENV, HC_TERMINAL_ID: "t7", HC_TERMINAL_SOCKET: socketPath() },
				refuseSeams(),
			),
		);
		expect(run).toMatchObject({
			code: 0,
			stdout: `${notice("Herdr (TUI), pane w3:p12; both Herdr and herdr-core variables are set here (shepherd tool doctor says how to clear that)")}\n`,
			stderr: "",
		});
	});

	test("in print mode the line goes to stderr and stdout gets nothing more", async () => {
		const { cwd } = build("plain");
		const printed = async (ext: typeof extension) => {
			const direct: string[] = [];
			const spy = spyOn(process.stderr, "write").mockImplementation((chunk) => {
				direct.push(String(chunk));
				return true;
			});
			try {
				const run = await execute(
					["--print", "summary", "--", "--resume", "x"],
					cwd,
					{},
					ext,
				);
				return { ...run, direct };
			} finally {
				spy.mockRestore();
			}
		};
		const outside = await printed(hostExtension({}, refuseSeams()));
		for (const [env, seams, host] of hosts()) {
			const inside = await printed(hostExtension(env, seams));
			expect(inside.code).toBe(0);
			expect(inside.direct).toEqual([`${notice(host)}\n`]);
			expect(inside.stdout).toBe(outside.stdout);
			expect(inside.stderr).toBe(outside.stderr);
		}
		expect(outside.direct).toEqual([]);
	});
});

const CODEX_ON_CORE =
	"shepherd: a Codex Shepherd on herdr-core is not supported in this version: shepherd tool will report no terminal host from its shell";

// An interactive Codex launch in a core terminal prints one line before the
// harness starts, with or without --no-daemon, and the launch goes on. Claude
// on core, Codex on the TUI or outside both hosts, print mode and a preview
// print none.
describe("the Codex line on core", () => {
	const core = () => ({
		HC_TERMINAL_ID: "t7",
		HC_TERMINAL_SOCKET: socketPath(),
	});

	test("a Codex launch on core prints the line and starts the harness", async () => {
		const { cwd } = build("plain");
		for (const argv of [
			["--backend", "codex", "hello"],
			["--backend", "codex", "hello", "--", "--no-daemon"],
		]) {
			const run = await execute(
				argv,
				cwd,
				{},
				hostExtension(core(), proofSeams(process.pid)),
			);
			expect(run).toMatchObject({
				code: 0,
				stdout: `${CODEX_ON_CORE}\n`,
				stderr: "",
			});
			expect(run.records).toHaveLength(1);
		}
	});

	test("Claude on core, and Codex on the TUI, outside both hosts or after a failed proof, print no line", async () => {
		const { cwd } = build("plain");
		for (const [backend, env, seams] of [
			["claude", core(), proofSeams(process.pid)],
			["codex", TUI_ENV, refuseSeams()],
			["codex", {}, refuseSeams()],
			["codex", core(), rejectingSeams()],
			["codex", { ...TUI_ENV, ...core() }, refuseSeams()],
			[
				"codex",
				{ ...TUI_ENV, TERM_PROGRAM: "ghostty", ...core() },
				proofSeams(process.pid, undefined, "finished"),
			],
		] as const) {
			const run = await execute(
				["--backend", backend, "hello"],
				cwd,
				{},
				hostExtension(env, seams),
			);
			expect(run).toMatchObject({ code: 0, stdout: "", stderr: "" });
			expect(run.records).toHaveLength(1);
		}
	});

	test("a Codex resume on core prints the notice, then the line", async () => {
		const { cwd } = buildFrom({
			cwd: "fallback",
			files: {
				"fallback/.shepherd/charter.md": "# Charter\n",
				"fallback/.shepherd/config.json": JSON.stringify({
					sessionPrefix: "bad prefix",
				}),
			},
		});
		const warning = `shepherd: ${join(cwd, ".shepherd", "config.json")}: sessionPrefix: must start with a letter and contain only letters, digits, and hyphens`;
		const run = await execute(
			["--backend", "codex", "--", "resume", "id"],
			cwd,
			{},
			hostExtension(core(), proofSeams(process.pid)),
		);
		expect(run).toMatchObject({
			code: 0,
			stdout: `${warning}\nshepherd: terminal host: herdr-core, terminal t7; a resumed or forked conversation keeps the system prompt of its first launch, so if that launch was in another host, start a fresh conversation here\n${CODEX_ON_CORE}\n`,
			stderr: "",
		});
		expect(run.records).toHaveLength(1);
	});

	test("print mode prints no line on either stream", async () => {
		const { cwd } = build("plain");
		const printed = async (env: Record<string, string>, seams: Seams) => {
			const direct: string[] = [];
			const spy = spyOn(process.stderr, "write").mockImplementation((chunk) => {
				direct.push(String(chunk));
				return true;
			});
			try {
				const run = await execute(
					[
						"--backend",
						"codex",
						"--print",
						"summary",
						"--",
						"--skip-git-repo-check",
					],
					cwd,
					{},
					hostExtension(env, seams),
				);
				return { ...run, direct };
			} finally {
				spy.mockRestore();
			}
		};
		const outside = await printed({}, refuseSeams());
		const inside = await printed(core(), proofSeams(process.pid));
		expect(inside.code).toBe(0);
		expect(inside.records).toHaveLength(1);
		expect(inside.direct).toEqual([]);
		expect(inside.stdout).toBe(outside.stdout);
		expect(inside.stderr).toBe(outside.stderr);
		expect(`${inside.stdout}${inside.stderr}`).not.toContain(CODEX_ON_CORE);
	});

	// A preview starts nothing: its prepare carries no line, the launch's does.
	test("a preview's prepare carries no line, the launch's does", async () => {
		const { cwd } = build("plain");
		for (const isPreview of [true, false]) {
			const ctx = context("codex", cwd, {
				args: ["hello"],
				preview: isPreview,
			});
			const result = await shepherd.prepare(ctx, {
				...testToolEnv(ctx),
				env: core(),
				...proofSeams(process.pid),
			});
			const messages =
				"beforeRunMessages" in result ? result.beforeRunMessages : undefined;
			expect(messages ?? []).toEqual(isPreview ? [] : [CODEX_ON_CORE]);
		}
		const envelope = await preview(
			["--backend", "codex"],
			cwd,
			hostExtension(core(), proofSeams(process.pid)),
		);
		expect({ code: envelope.code, stderr: envelope.stderr }).toEqual({
			code: 0,
			stderr: "",
		});
		expect(envelope.text).not.toContain(CODEX_ON_CORE);
	});
});

/** The header's `- Terminal host:` lines, when each sits right before `- Enclosing workspace:`. */
function hostLines(systemPrompt: string): string[] {
	const lines = (systemPrompt.split(PROMPT_SEPARATOR).at(-1) ?? "").split("\n");
	return lines
		.filter(
			(line, i) =>
				line.startsWith("- Terminal host:") &&
				lines[i + 1]?.startsWith("- Enclosing workspace:"),
		)
		.concat(
			lines
				.filter(
					(line, i) =>
						line.startsWith("- Terminal host:") &&
						!lines[i + 1]?.startsWith("- Enclosing workspace:"),
				)
				.map((line) => `misplaced: ${line}`),
		);
}

/** A made up socket path under the test root, never a real core's. */
function socketPath(): string {
	return join(root, "core", "core.sock");
}

/** Seams that throw when called: no socket, no walk, no command. */
function refuseSeams(): Seams {
	return {
		coreRequest: async () => {
			throw new Error("no core request may be sent");
		},
		parentPid: async () => {
			throw new Error("no ancestor walk may run");
		},
		runCommand: async ({ argv }) => {
			throw new Error(`no command may run: ${argv.join(" ")}`);
		},
	};
}

/** A core that does not answer: every request rejects. */
function rejectingSeams(): Seams {
	return {
		...refuseSeams(),
		coreRequest: async () => {
			throw new Error("connect ENOENT");
		},
	};
}

/** A core that answers `terminal.get` with one record. */
function proofSeams(
	pid: number,
	parentPid?: (pid: number) => Promise<number>,
	state = "live",
): Seams {
	return {
		...refuseSeams(),
		coreRequest: async (_socket, method, params) => {
			if (method !== "terminal.get" || params.terminal !== "t7")
				throw new Error(`unexpected request ${method}`);
			return { jsonrpc: "2.0", id: 1, result: { state, pid } };
		},
		...(parentPid ? { parentPid } : {}),
	};
}

/** A resume and a fork on each backend, as the launcher passes them through. */
const RESUMES = [
	["--", "--resume", "x"],
	["--", "--resume", "x", "--fork-session"],
	["--backend", "codex", "--", "resume", "id"],
	["--backend", "codex", "--", "fork", "id"],
	["--backend", "antigravity", "--", "--conversation", "x"],
];
