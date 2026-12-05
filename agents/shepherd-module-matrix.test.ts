import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Backend, PrepareContext } from "troupe";
import { parseCli } from "troupe/cli";
import { type LoadedAgent, loadAgentDefinition } from "troupe/compiler";
import { previewAgent } from "troupe/runtime";
import type { ToolEnv } from "../lib/shepherd/sessions";
import { shepherdDefinition } from "../scripts/shepherd-definition";
import * as shepherd from "./shepherd";

const repo = resolve(import.meta.dir, "..");
const fixtures = join(import.meta.dir, "__fixtures__/shepherd-module-matrix");
const fixedTime = "2026-10-02T12:00:00";
const backends: Backend[] = ["claude", "codex"];
const titles = {
	nested: "# Integration: Nested workspace",
	root: "# Integration: Root workspace",
	software: "# Integration: Software coordination",
};
const bodySources = {
	herdr: "system-prompts/shepherd/integrations/herdr.md",
	"herdr-core": "system-prompts/shepherd/integrations/herdr-core.md",
	"inter-agent": "system-prompts/shepherd/integrations/inter-agent.md",
	nested: "system-prompts/shepherd/integrations/nested.md",
	root: "system-prompts/shepherd/integrations/root.md",
	software: "packages/software/MODULE.md",
	"software-guides/build": "packages/software/guides/build.md",
	"software-guides/check": "packages/software/guides/check.md",
	"software-guides/ship": "packages/software/guides/ship.md",
	"integrations-shared":
		"system-prompts/shepherd/templates/integrations-shared.md",
};

let agent: LoadedAgent;
let root: string;

beforeAll(async () => {
	agent = await loadAgentDefinition(
		shepherdDefinition(repo),
		"agents/shepherd.md",
	);
	root = realpathSync(mkdtempSync(join(tmpdir(), "shepherd-module-matrix-")));
});

afterAll(() => {
	rmSync(root, { recursive: true, force: true });
});

function write(path: string, body: string) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, body);
}

type Gates = Record<keyof typeof titles, boolean>;

function build(name: string, gates: Gates, enclosing = true): string {
	const base = join(root, name);
	const parent = join(base, "parent");
	const cwd = join(parent, "workspace");
	if (enclosing) {
		write(join(parent, ".shepherd/charter.md"), "# Parent charter\n");
	}
	if (gates.nested) {
		write(
			join(parent, ".shepherd/integrations/shared.md"),
			"# Matrix shared integration\n\nUse the shared reference files.\n",
		);
	}
	write(
		join(cwd, ".shepherd/charter.md"),
		`# Matrix charter\n\n${gates.software ? "Modules: software\n\n" : ""}Coordinate this workspace.\n`,
	);
	write(
		join(cwd, ".shepherd/integrations/local.md"),
		"# Matrix local integration\n\nKeep the workspace records current.\n",
	);
	if (gates.root) {
		write(join(cwd, "child/.shepherd/charter.md"), "# Child charter\n");
	}
	return cwd;
}

/**
 * A TUI pane's variables, with a made up pane id: the baselines pin the whole
 * prompt of a session in the Herdr TUI, where the Herdr module loads.
 */
const TUI_ENV = {
	TERM_PROGRAM: "herdr",
	HERDR_ENV: "1",
	HERDR_PANE_ID: "w1:p1",
};

async function preview(
	backend: Backend,
	cwd: string,
	env: Record<string, string> = TUI_ENV,
	seams: Pick<ToolEnv, "coreRequest" | "parentPid"> = {},
): Promise<string> {
	const outcome = parseCli(
		agent.spec,
		["--backend", backend, "--show-prompt"],
		{
			cwd,
		},
	);
	if (outcome.kind !== "run") throw new Error("unexpected help");
	let stdout = "";
	let stderr = "";
	const chunks: string[] = [];
	const directStderr = spyOn(process.stderr, "write").mockImplementation(
		(chunk) => {
			chunks.push(String(chunk));
			return true;
		},
	);
	let code: number;
	try {
		code = await previewAgent(
			agent.spec,
			{
				prepare: (ctx: PrepareContext) =>
					shepherd.prepare(ctx, {
						cwd: ctx.cwd,
						home: join(root, "home"),
						env,
						...seams,
						now: new Date(fixedTime),
						clock: () => new Date(fixedTime),
						pidAlive: () => false,
						runCommand: ctx.runCommand,
					}),
			},
			outcome.invocation,
			{
				stdout: (chunk) => {
					stdout += chunk;
				},
				stderr: (chunk) => {
					stderr += chunk;
				},
				isDirectory: () => true,
				runCommand: async () => {
					throw new Error("a module matrix preview runs no command");
				},
			},
		);
		expect(chunks).toEqual([]);
	} finally {
		directStderr.mockRestore();
	}
	expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
	const match =
		/^Backend: \w+\n--- System prompt ---\n([\s\S]*)\n--- Initial prompt ---\n([\s\S]*)\n--- Argv ---\n(.*)\n$/.exec(
			stdout,
		);
	if (!match) throw new Error("missing preview envelope");
	const prompt = match[1] ?? "";
	const argv: string[] = JSON.parse(match[3] ?? "[]");
	const transported =
		backend === "claude"
			? argv[argv.indexOf("--append-system-prompt") + 1]
			: JSON.parse(
					argv
						.find((arg) => arg.startsWith("developer_instructions="))
						?.slice("developer_instructions=".length) ?? "null",
				);
	expect(transported).toBe(prompt);
	return prompt;
}

function normalize(prompt: string, name: string): string {
	return prompt
		.replaceAll(join(root, name), "<workspace-fixture>")
		.replaceAll(root, "<test-root>");
}

/** The moved text of each software guide: every paragraph after its pointer paragraph that is not a heading. */
function softwareGuideParagraphs(): string[] {
	return (["build", "check", "ship"] as const).flatMap((name) =>
		pinnedBody(`software-guides/${name}`)
			.split("\n\n")
			.filter((paragraph) => !paragraph.startsWith("#"))
			.slice(1)
			.map((paragraph) => paragraph.trim()),
	);
}

function pinnedBody(name: keyof typeof bodySources): string {
	return readFileSync(
		join(fixtures, "builtin-bodies", `${name}.md.txt`),
		"utf8",
	);
}

describe("prechange full prompt matrix", () => {
	for (const backend of backends) {
		test(`no-enclosing.${backend}`, async () => {
			const name = `no-enclosing.${backend}`;
			const cwd = build(
				name,
				{ nested: false, root: false, software: false },
				false,
			);
			for (let dir = dirname(cwd); ; dir = dirname(dir)) {
				expect(existsSync(join(dir, ".shepherd"))).toBe(false);
				if (dir === dirname(dir)) break;
			}
			const prompt = await preview(backend, cwd);
			expect(prompt).toContain("- Enclosing workspace: none\n");
			expect(prompt).toContain("- Gated modules loaded: none\n");
			expect(prompt).toContain("- Workspaces beneath: none within 3 levels\n");
			for (const gate of Object.keys(titles) as (keyof Gates)[]) {
				expect(prompt).not.toContain(titles[gate]);
				expect(prompt).not.toContain(pinnedBody(gate));
			}
			for (const capability of ["herdr", "inter-agent"] as const) {
				expect(prompt).toContain(pinnedBody(capability));
			}
			const baseline = join(fixtures, `${name}.prompt.txt`);
			const normalized = normalize(prompt, name);
			if (process.env.UPDATE_MODULE_MATRIX === "1") {
				write(baseline, normalized);
			}
			expect(Buffer.from(normalized)).toEqual(readFileSync(baseline));
		});
	}
	for (const nested of [false, true]) {
		for (const hasChildren of [false, true]) {
			for (const software of [false, true]) {
				const gates = { nested, root: hasChildren, software };
				const name = `nested-${Number(nested)}.root-${Number(hasChildren)}.software-${Number(software)}`;
				for (const backend of backends) {
					test(`${name}.${backend}`, async () => {
						const cwd = build(`${name}.${backend}`, gates);
						const prompt = await preview(backend, cwd);
						const loaded = Object.entries(gates)
							.filter(([, on]) => on)
							.map(([gate]) => gate);
						expect(prompt).toContain(
							`- Gated modules loaded: ${loaded.join(", ") || "none"}\n`,
						);
						for (const gate of Object.keys(titles) as (keyof Gates)[]) {
							expect(prompt.split(titles[gate]).length - 1).toBe(
								gates[gate] ? 1 : 0,
							);
							expect(prompt.includes(pinnedBody(gate))).toBe(gates[gate]);
						}
						for (const capability of ["herdr", "inter-agent"] as const) {
							expect(prompt).toContain(pinnedBody(capability));
						}
						for (const paragraph of softwareGuideParagraphs())
							expect(prompt).not.toContain(paragraph);
						expect(prompt).toContain("# Shepherd session context\n");
						expect(prompt).toContain("- Date: 2026-10-02\n");
						expect(prompt).toContain(
							`(inherited integrations: ${nested ? "shared.md" : "none"})\n`,
						);
						expect(prompt).toContain(
							`- Workspaces beneath: ${hasChildren ? "child" : "none within 3 levels"}\n`,
						);
						const baseline = join(fixtures, `${name}.${backend}.prompt.txt`);
						const normalized = normalize(prompt, `${name}.${backend}`);
						if (process.env.UPDATE_MODULE_MATRIX === "1") {
							write(baseline, normalized);
						}
						expect(Buffer.from(normalized)).toEqual(readFileSync(baseline));
					});
				}
			}
		}
	}
});

// A TUI session's prompt differs from the one before the host line existed by
// that line alone: the bytes stored from before it, compared with today's.
test("a TUI prompt is the prechange prompt plus its Terminal host line", () => {
	const name = "nested-1.root-1.software-1.claude.prompt.txt";
	const now = readFileSync(join(fixtures, name), "utf8");
	const line = "- Terminal host: Herdr (TUI), pane w1:p1\n";
	expect(now.split(line).length - 1).toBe(1);
	expect(Buffer.from(now.replace(line, ""))).toEqual(
		readFileSync(join(fixtures, "prechange", name)),
	);
});

describe("host modules by terminal host", () => {
	const gates = { nested: true, root: true, software: true };
	const herdrTitle = "# Integration: Herdr\n";
	const coreTitle = "# Integration: herdr-core\n";
	const hosts = {
		none: {
			env: {},
			line: "- Terminal host: none\n",
			seams: () => ({}),
		},
		core: {
			env: { HC_TERMINAL_ID: "t7" },
			line: "- Terminal host: herdr-core, terminal t7\n",
			// The proof passes: the terminal's record is live and its pid is
			// this process, so the ancestor walk takes no step.
			seams: (requests: string[]) => ({
				coreRequest: async (
					socket: string,
					method: string,
					params: Record<string, unknown>,
				) => {
					requests.push(`${socket} ${method} ${JSON.stringify(params)}`);
					return {
						jsonrpc: "2.0",
						id: 1,
						result: { state: "live", pid: process.pid },
					};
				},
				parentPid: async (): Promise<number> => {
					throw new Error("the walk takes no step");
				},
			}),
		},
	};
	for (const [host, { env, line, seams }] of Object.entries(hosts)) {
		for (const backend of backends) {
			// Only the matching host module loads: the core module on core,
			// none outside both, and the gated line names no host.
			test(`host-${host}.${backend}`, async () => {
				const name = `host-${host}.${backend}`;
				const cwd = build(name, gates);
				const socket = join(root, name, "core.sock");
				const requests: string[] = [];
				const prompt = await preview(
					backend,
					cwd,
					host === "core" ? { ...env, HC_TERMINAL_SOCKET: socket } : env,
					seams(requests),
				);
				expect(requests).toEqual(
					host === "core" ? [`${socket} terminal.get {"terminal":"t7"}`] : [],
				);
				expect(prompt).not.toContain(herdrTitle);
				expect(prompt).not.toContain(pinnedBody("herdr"));
				expect(prompt.includes(coreTitle)).toBe(host === "core");
				expect(prompt.includes(pinnedBody("herdr-core"))).toBe(host === "core");
				expect(prompt).toContain(pinnedBody("inter-agent"));
				expect(prompt.split("- Terminal host:").length - 1).toBe(1);
				expect(prompt).toContain(`${line}- Enclosing workspace: `);
				expect(prompt).toContain(
					"- Gated modules loaded: nested, root, software\n",
				);
				const baseline = join(fixtures, `${name}.prompt.txt`);
				const normalized = normalize(prompt, name);
				if (process.env.UPDATE_MODULE_MATRIX === "1") {
					write(baseline, normalized);
				}
				expect(Buffer.from(normalized)).toEqual(readFileSync(baseline));
			});
		}
	}

	// On the TUI the reverse of core: the Herdr module loads and the core
	// module does not.
	test("a TUI preview loads the Herdr module and not the core module", async () => {
		for (const backend of backends) {
			const name = `host-tui.${backend}`;
			const prompt = await preview(backend, build(name, gates));
			expect(prompt).toContain(herdrTitle);
			expect(prompt).toContain(pinnedBody("herdr"));
			expect(prompt).not.toContain(coreTitle);
			expect(prompt).not.toContain(pinnedBody("herdr-core"));
		}
	});
});

// Strip only a leading delimiter block, independently of the production parser.
function afterDelimiterBlock(source: string): string | undefined {
	const lineEnding = source.startsWith("---\r\n")
		? "\r\n"
		: source.startsWith("---\n")
			? "\n"
			: undefined;
	if (lineEnding === undefined) return undefined;
	let start = 3 + lineEnding.length;
	let signature = false;
	while (start < source.length) {
		const newline = source.indexOf("\n", start);
		const end = newline === -1 ? source.length : newline;
		const rawLine = source.slice(start, end);
		const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
		if (line === "---") {
			const closingEnding =
				newline === -1 ? "" : rawLine.endsWith("\r") ? "\r\n" : "\n";
			return signature && closingEnding === lineEnding
				? source.slice(end + 1)
				: undefined;
		}
		if (!signature && line.trim()) {
			if (
				!/^(name|type|description|applies-when|provides|default|budget|charter-keys|contract|tools|guides):(?:\s|$)/.test(
					line,
				)
			) {
				return undefined;
			}
			signature = true;
		}
		start = end + 1;
	}
	return undefined;
}

describe("original built-in body bytes", () => {
	for (const [name, path] of Object.entries(bodySources)) {
		test(name, () => {
			const source = readFileSync(join(repo, path));
			const pinned = readFileSync(
				join(fixtures, "builtin-bodies", `${name}.md.txt`),
			);
			if (source.equals(pinned)) return;
			const body = afterDelimiterBlock(source.toString("utf8"));
			expect(body).toBeDefined();
			expect(Buffer.from(body ?? "")).toEqual(pinned);
		});
	}
});

test("independent instrument preserves heading openers and requires colon whitespace", () => {
	for (const source of [
		"---\n# Title\nname: x\n---\nbody",
		"---\nname:sample\n---\nbody",
	])
		expect(afterDelimiterBlock(source)).toBeUndefined();
	expect(
		afterDelimiterBlock("---\n\nname:\tsample\n# comment\n---\nbody"),
	).toBe("body");
});
