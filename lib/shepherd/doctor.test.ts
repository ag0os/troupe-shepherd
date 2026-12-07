import { afterEach, describe, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { doctorExitCode, doctorJson, renderDoctor, runDoctor } from "./doctor";
import { fakeToolEnv, makeTree } from "./test-support";

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});
/** What the fake answers for `hc --version`: canned output, a throw, or never. */
type VersionAnswer =
	| { stdout?: string; stderr?: string; exitCode?: number }
	| { throws: string }
	| "never";
function fixture(
	options: {
		absent?: boolean;
		homeName?: string;
		bins?: string[];
		version?: VersionAnswer;
		limitMs?: number;
	} = {},
) {
	const tree = makeTree({});
	cleanups.push(tree.cleanup);
	const home = join(tree.root, options.homeName ?? "home");
	const bin = join(tree.root, "bin");
	mkdirSync(bin);
	if (!options.absent) mkdirSync(home);
	for (const name of options.bins ?? ["claude", "codex", "herdr", "jq"]) {
		writeFileSync(join(bin, name), "");
		chmodSync(join(bin, name), 0o755);
	}
	const calls: string[][] = [];
	const toolEnv = fakeToolEnv({
		home,
		env: { PATH: bin },
		// The one command doctor may run; any other argv is refused.
		runCommand: async ({ argv }) => {
			calls.push(argv);
			if (JSON.stringify(argv) !== JSON.stringify(["hc", "--version"]))
				throw new Error(`doctor must not run ${argv.join(" ")}`);
			const answer = options.version ?? { stdout: "hc 0.1.22\n" };
			if (answer === "never") return new Promise(() => {});
			if ("throws" in answer) throw new Error(answer.throws);
			return {
				exitCode: answer.exitCode ?? 0,
				stdout: answer.stdout ?? "",
				stderr: answer.stderr ?? "",
			};
		},
	});
	const put = (path: string, contents: string) => {
		const file = join(home, path);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, contents);
		return file;
	};
	const run = () => {
		const path = relative(tree.root, toolEnv.home);
		expect(path).not.toStartWith("..");
		expect(path).not.toBe("");
		return runDoctor(toolEnv, options.limitMs);
	};
	return { ...tree, home, bin, toolEnv, put, run, calls };
}
function check(result: Awaited<ReturnType<typeof runDoctor>>, id: string) {
	const found = result.checks.find((entry) => entry.id === id);
	expect(found).toBeDefined();
	if (!found) throw new Error(`missing check ${id}`);
	return found;
}
function hooks(command: string) {
	return {
		hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] },
	};
}
function complete(f: ReturnType<typeof fixture>) {
	const script = f.put(".claude/herdr-agent-state.sh", "");
	f.put(
		".claude/settings.json",
		JSON.stringify({
			crossSessionInbound: "accept",
			statusLine: { type: "command", command: "jq used_percentage" },
			...hooks(`'${script}'`),
		}),
	);
	f.put(".codex/auth.json", "{}");
	f.put(".codex/hooks.json", JSON.stringify(hooks(`'${script}'`)));
	f.toolEnv.execPath = join(f.bin, "shepherd");
	writeFileSync(f.toolEnv.execPath, "");
	chmodSync(f.toolEnv.execPath, 0o755);
}

describe("doctor filesystem checks", () => {
	test("doctor reads only the injected environment", () => {
		const source = readFileSync(join(import.meta.dir, "doctor.ts"), "utf8");
		expect(source).not.toMatch(/\bprocess\s*\.\s*env\b/);
		expect(source).not.toMatch(/\bhomedir\b/);
		expect(source).not.toContain("node:os");
	});
	test("Codex on PATH is ok without configuration; absent is skipped", async () => {
		const f = fixture();
		expect(check(await f.run(), "path:codex")).toMatchObject({
			status: "ok",
			summary: `codex on PATH: ${f.bin}/codex`,
		});
		chmodSync(join(f.bin, "codex"), 0o600);
		expect(check(await f.run(), "path:codex")).toMatchObject({
			status: "skip",
			summary: "codex not on PATH; Codex not configured",
		});
	});
	test.skipIf(process.getuid?.() === 0)(
		"other execute permission does not grant the owner access",
		async () => {
			const f = fixture();
			chmodSync(join(f.bin, "claude"), 0o001);
			expect(check(await f.run(), "path:claude").status).toBe("gap");
		},
	);
	test("commented and unterminated hook script words are gaps", async () => {
		const f = fixture();
		const script = f.put(".claude/herdr-agent-state.sh", "");
		for (const command of [
			`true # ${script}`,
			`'${script}`,
			`"${script}`,
			`${script} '`,
		]) {
			f.put(".claude/settings.json", JSON.stringify(hooks(command)));
			expect(check(await f.run(), "claude:herdr-hook")).toMatchObject({
				status: "gap",
				edit: "herdr integration install claude",
			});
		}
		const hashScript = f.put("#dir/herdr-agent-state.sh", "");
		for (const command of [`'${hashScript}'`, hashScript, `''#${script}`]) {
			f.put(".claude/settings.json", JSON.stringify(hooks(command)));
			expect(check(await f.run(), "claude:herdr-hook").status).toBe(
				command.startsWith("''") ? "gap" : "ok",
			);
		}
	});
	test("hook script words survive comments on other lines", async () => {
		const f = fixture();
		const script = f.put(".claude/herdr-agent-state.sh", "");
		for (const command of [
			`# Herdr SessionStart hook\n${script}`,
			`${script}\n# Herdr SessionStart hook`,
			`true # Herdr SessionStart hook\n${script}`,
		]) {
			f.put(".claude/settings.json", JSON.stringify(hooks(command)));
			f.put(".codex/hooks.json", JSON.stringify(hooks(command)));
			const result = await f.run();
			expect(check(result, "claude:herdr-hook").status).toBe("ok");
			expect(
				check(result, `codex:herdr-hook:${join(f.home, ".codex")}`).status,
			).toBe("ok");
		}
	});
	test("missing absolute configured home gets a home gap rather than config gap", async () => {
		const f = fixture({ homeName: "home '$" });
		const path = join(f.home, "missing-home");
		f.put(
			".config/shepherd/config.json",
			JSON.stringify({ codex: { home: path } }),
		);
		const result = await f.run();
		expect(check(result, "config:user").status).toBe("ok");
		const quoted = `'${path.replaceAll("'", "'\\''")}'`;
		expect(check(result, `codex:home:${path}`)).toMatchObject({
			status: "gap",
			subject: path,
			edit: `mkdir -p ${quoted}\nCODEX_HOME=${quoted} codex login`,
		});
	});
	test("relative configured home remains a config gap without a home check", async () => {
		const f = fixture();
		f.put(
			".config/shepherd/config.json",
			JSON.stringify({ codex: { home: "relative" } }),
		);
		const result = await f.run();
		expect(check(result, "config:user").edit).toBe(
			`${f.home}/.config/shepherd/config.json: Codex home is not an absolute path: relative`,
		);
		expect(
			result.checks.some((entry) => entry.id.startsWith("codex:home:")),
		).toBe(false);
	});
	test.skipIf(process.getuid?.() === 0)(
		"unreadable homeFile preserves launcher error and suppresses home check",
		async () => {
			const f = fixture();
			const file = f.put("selected-home", "~/missing-home");
			f.put(
				".config/shepherd/config.json",
				JSON.stringify({ codex: { homeFile: file } }),
			);
			chmodSync(file, 0);
			try {
				const result = await f.run();
				expect(check(result, "config:user")).toMatchObject({
					status: "gap",
					edit: expect.stringContaining(`${file}:`),
				});
				expect(
					result.checks.some((entry) => entry.id.startsWith("codex:home:")),
				).toBe(false);
			} finally {
				chmodSync(file, 0o600);
			}
		},
	);
	test("hook install edits distinguish default home, its alias, and another home", async () => {
		const f = fixture({ homeName: "home '$" });
		f.put(".codex/auth.json", "{}");
		const alternate = join(f.home, "other-home");
		mkdirSync(alternate);
		const alias = join(f.home, "default-alias");
		symlinkSync(join(f.home, ".codex"), alias);
		for (const path of [join(f.home, ".codex"), alias, alternate]) {
			f.toolEnv.env = { ...f.toolEnv.env, CODEX_HOME: path };
			const quoted = `'${path.replaceAll("'", "'\\''")}'`;
			expect(check(await f.run(), `codex:herdr-hook:${path}`).edit).toBe(
				path === alternate
					? `herdr integration install codex (it installs into ~/.codex; for ${quoted}, symlink its hooks.json and herdr-agent-state.sh from there)`
					: "herdr integration install codex",
			);
		}
	});
	test("CODEX_HOME expands tilde using the injected HOME", async () => {
		const f = fixture();
		f.toolEnv.env = { ...f.toolEnv.env, CODEX_HOME: "~/.codex-x" };
		const result = await f.run();
		expect(check(result, "config:user").status).toBe("ok");
		expect(check(result, `codex:home:${f.home}/.codex-x`)).toMatchObject({
			status: "gap",
			summary: `Codex home ${f.home}/.codex-x (environment): directory missing`,
		});
	});
	test("missing shepherd and wrong binary have distinct summaries and the same edit", async () => {
		const f = fixture();
		f.toolEnv.execPath = f.put("launcher/shepherd", "");
		chmodSync(f.toolEnv.execPath, 0o755);
		const edit = `add to your shell rc: export PATH='${f.home}/launcher':"$PATH"`;
		expect(check(await f.run(), "path:shepherd")).toMatchObject({
			status: "gap",
			summary: "shepherd not on PATH",
			edit,
		});
		writeFileSync(join(f.bin, "shepherd"), "");
		chmodSync(join(f.bin, "shepherd"), 0o755);
		expect(check(await f.run(), "path:shepherd")).toMatchObject({
			status: "gap",
			summary: "shepherd on PATH is not this binary",
			edit,
		});
	});
	// A program a core starts directly reads no shell rc, so in a core
	// terminal's environment the remedy for a missing shepherd is a link on the
	// PATH the core started with, beside hc when hc is on PATH. Doctor judges
	// the PATH it runs with and never asks a core.
	test("in a core terminal, the shepherd gap's edit is a link beside hc, not a shell rc line", async () => {
		const f = fixture({ bins: ["claude", "codex", "herdr", "hc", "jq"] });
		f.toolEnv.env = { ...f.toolEnv.env, HC_TERMINAL_ID: "t2" };
		f.toolEnv.execPath = f.put("launcher/shepherd", "");
		chmodSync(f.toolEnv.execPath, 0o755);
		const edit = `link it beside hc, on the PATH the core was started with: ln -s '${f.home}/launcher/shepherd' '${f.bin}/shepherd'`;
		expect(check(await f.run(), "path:shepherd")).toMatchObject({
			status: "gap",
			summary: "shepherd not on PATH",
			edit,
		});
		writeFileSync(join(f.bin, "shepherd"), "");
		chmodSync(join(f.bin, "shepherd"), 0o755);
		expect(check(await f.run(), "path:shepherd")).toMatchObject({
			status: "gap",
			summary: "shepherd on PATH is not this binary",
			edit: `'${f.bin}/shepherd' comes first on PATH: check it is an old shepherd, then replace it with a link: ln -sf '${f.home}/launcher/shepherd' '${f.bin}/shepherd'`,
		});
	});
	// A link beside hc does nothing when another shepherd comes earlier on PATH,
	// so the edit names the file found there.
	test("in a core terminal, another shepherd earlier on PATH than hc is named and replaced", async () => {
		const f = fixture({ bins: ["claude", "codex", "herdr", "hc", "jq"] });
		const earlier = join(f.root, "earlier");
		mkdirSync(earlier);
		writeFileSync(join(earlier, "shepherd"), "");
		chmodSync(join(earlier, "shepherd"), 0o755);
		f.toolEnv.env = {
			...f.toolEnv.env,
			PATH: `${earlier}:${f.bin}`,
			HC_TERMINAL_ID: "t2",
		};
		f.toolEnv.execPath = f.put("launcher/shepherd", "");
		chmodSync(f.toolEnv.execPath, 0o755);
		expect(check(await f.run(), "path:shepherd")).toMatchObject({
			status: "gap",
			summary: "shepherd on PATH is not this binary",
			edit: `'${earlier}/shepherd' comes first on PATH: check it is an old shepherd, then replace it with a link: ln -sf '${f.home}/launcher/shepherd' '${earlier}/shepherd'`,
		});
	});
	// A relative link target resolves from the link's directory, so a relative
	// executable path is resolved against the launch directory first.
	test("in a core terminal, a relative executable path is printed absolute in the link edit", async () => {
		const f = fixture({ bins: ["claude", "codex", "herdr", "hc", "jq"] });
		f.toolEnv.env = { ...f.toolEnv.env, HC_TERMINAL_ID: "t2" };
		chmodSync(f.put("launcher/shepherd", ""), 0o755);
		f.toolEnv.execPath = "launcher/shepherd";
		expect(check(await f.run(), "path:shepherd").edit).toBe(
			`link it beside hc, on the PATH the core was started with: ln -s '${f.home}/launcher/shepherd' '${f.bin}/shepherd'`,
		);
	});
	// The executable path is made absolute against the launch directory once,
	// before the comparison and every edit that prints it.
	test("a relative executable path that is the shepherd on PATH is ok, and the shell rc edit prints an absolute directory", async () => {
		const f = fixture({
			bins: ["claude", "codex", "herdr", "hc", "jq", "shepherd"],
		});
		f.toolEnv.env = { ...f.toolEnv.env, HC_TERMINAL_ID: "t2" };
		f.toolEnv.cwd = f.root;
		f.toolEnv.execPath = "bin/shepherd";
		expect(check(await f.run(), "path:shepherd")).toMatchObject({
			status: "ok",
		});
		f.toolEnv.env = { PATH: f.bin };
		chmodSync(f.put("launcher/shepherd", ""), 0o755);
		f.toolEnv.cwd = f.home;
		f.toolEnv.execPath = "launcher/shepherd";
		expect(check(await f.run(), "path:shepherd").edit).toBe(
			`add to your shell rc: export PATH='${f.home}/launcher':"$PATH"`,
		);
	});
	test("an empty executable path skips the shepherd check", async () => {
		const f = fixture();
		f.toolEnv.execPath = "";
		expect(check(await f.run(), "path:shepherd").status).toBe("skip");
	});
	test("in a core terminal without hc on PATH, the edit names a directory on the core's PATH", async () => {
		const f = fixture();
		f.toolEnv.env = { ...f.toolEnv.env, HC_TERMINAL_ID: "t2" };
		f.toolEnv.execPath = f.put("launcher/shepherd", "");
		chmodSync(f.toolEnv.execPath, 0o755);
		expect(check(await f.run(), "path:shepherd")).toMatchObject({
			status: "gap",
			summary: "shepherd not on PATH",
			edit: `link it into a directory on the PATH the core was started with: ln -s '${f.home}/launcher/shepherd' <that directory>/shepherd`,
		});
	});
	test("in a core terminal a shepherd on PATH is ok, and the Herdr TUI keeps the shell rc edit", async () => {
		const f = fixture({ bins: ["claude", "codex", "herdr", "hc", "jq"] });
		f.toolEnv.env = { ...f.toolEnv.env, HC_TERMINAL_ID: "t2" };
		f.toolEnv.execPath = join(f.bin, "claude");
		symlinkSync(f.toolEnv.execPath, join(f.bin, "shepherd"));
		expect(check(await f.run(), "path:shepherd")).toMatchObject({
			status: "ok",
		});
		f.toolEnv.execPath = f.put("launcher/shepherd", "");
		chmodSync(f.toolEnv.execPath, 0o755);
		f.toolEnv.env = { ...f.toolEnv.env, HERDR_ENV: "1", TERM_PROGRAM: "herdr" };
		expect(check(await f.run(), "path:shepherd").edit).toBe(
			`add to your shell rc: export PATH='${f.home}/launcher':"$PATH"`,
		);
	});

	test("everything present, stable table order, no external commands", async () => {
		const f = fixture();
		complete(f);
		const result = await f.run();
		expect(result.totals).toEqual({ ok: 14, gap: 0, skip: 2 });
		expect(doctorExitCode(result)).toBe(0);
		expect(result.checks.map((entry) => entry.id)).toEqual([
			"path:claude",
			"path:codex",
			"path:herdr",
			"path:hc",
			"path:jq",
			"path:shepherd",
			"core:version",
			"host:variables",
			"packages:base",
			"config:user",
			"claude:settings",
			"claude:cross-session-inbound",
			"claude:status-line",
			"claude:herdr-hook",
			`codex:home:${join(f.home, ".codex")}`,
			`codex:herdr-hook:${join(f.home, ".codex")}`,
		]);
	});
	test("bare absent HOME reports the dry run gaps and enumeration skip", async () => {
		const f = fixture({ absent: true, bins: [] });
		const result = await f.run();
		expect(
			result.checks
				.filter((entry) => entry.status === "gap")
				.map((entry) => entry.id),
		).toEqual([
			"path:claude",
			"path:jq",
			"claude:cross-session-inbound",
			"claude:status-line",
		]);
		expect(check(result, "path:claude").edit).toBe(
			"install Claude Code: https://claude.com/claude-code",
		);
		expect(check(result, "path:jq").edit).toBe(
			"install jq: https://jqlang.org/download/",
		);
		expect(check(result, "claude:cross-session-inbound").edit).toBe(
			`in ${f.home}/.claude/settings.json add: "crossSessionInbound": "accept"`,
		);
		expect(check(result, "claude:status-line").edit).toBe(
			`in ${f.home}/.claude/settings.json add:\n"statusLine": {"type": "command", "command": "jq -r '\\"\\\\(.model.display_name) \\\\(.context_window.used_percentage // 0 | floor)%\\"'"}`,
		);
		expect(
			result.checks
				.filter((entry) => entry.id === "codex:home")
				.map((entry) => entry.summary),
		).toEqual([
			expect.stringContaining("Codex homes under HOME not listed:"),
			"Codex not configured",
		]);
		for (const id of [
			"path:codex",
			"path:herdr",
			"path:shepherd",
			"claude:herdr-hook",
		])
			expect(check(result, id).status).toBe("skip");
		expect(doctorExitCode(result)).toBe(1);
	});
	for (const value of ["null", "[]", '"string"', "{invalid"]) {
		test(`invalid settings ${value} produces one gap and three dependent skips`, async () => {
			const f = fixture();
			f.put(".claude/settings.json", value);
			const result = await f.run();
			expect(check(result, "claude:settings").status).toBe("gap");
			expect(check(result, "claude:settings").edit).toStartWith(
				`fix the JSON in ${f.home}/.claude/settings.json:`,
			);
			for (const id of ["cross-session-inbound", "status-line", "herdr-hook"])
				expect(check(result, `claude:${id}`).status).toBe("skip");
		});
	}
	test.skipIf(process.getuid?.() === 0)("unreadable settings", async () => {
		const f = fixture();
		const path = f.put(".claude/settings.json", "{}");
		chmodSync(path, 0);
		try {
			expect(check(await f.run(), "claude:settings").status).toBe("gap");
		} finally {
			chmodSync(path, 0o600);
		}
	});
	test("malformed nested hook shapes are ignored", async () => {
		const f = fixture();
		for (const value of [
			{ hooks: { SessionStart: {} } },
			{ hooks: { SessionStart: [null, { hooks: [null, { command: 3 }] }] } },
		]) {
			f.put(".claude/settings.json", JSON.stringify(value));
			expect(check(await f.run(), "claude:herdr-hook").edit).toBe(
				"herdr integration install claude",
			);
		}
	});
	test("quoted missing script, relative script, tilde, and shell word concatenation", async () => {
		const f = fixture();
		f.put(
			".claude/settings.json",
			JSON.stringify(hooks(`'${f.home}/missing script/herdr-agent-state.sh'`)),
		);
		expect(check(await f.run(), "claude:herdr-hook").status).toBe("gap");
		f.put(
			".claude/settings.json",
			JSON.stringify(hooks("./herdr-agent-state.sh")),
		);
		expect(check(await f.run(), "claude:herdr-hook").summary).toBe(
			"hook script path must be absolute",
		);
		f.put("script dir/herdr-agent-state.sh", "");
		for (const command of [
			'"~/script dir/herdr-agent-state.sh"',
			`"${f.home}/script dir/"herdr-agent-state.sh`,
			`${f.home}/script\\ dir/herdr-agent-state.sh`,
		]) {
			f.put(".claude/settings.json", JSON.stringify(hooks(command)));
			expect(check(await f.run(), "claude:herdr-hook").status).toBe("ok");
		}
	});
	test("missing herdr skips both integrations and missing percentage is a gap", async () => {
		const f = fixture({ bins: ["claude", "codex", "jq"] });
		f.put(".codex/auth.json", "{}");
		f.put(
			".claude/settings.json",
			JSON.stringify({ statusLine: { type: "command", command: "jq model" } }),
		);
		const result = await f.run();
		expect(check(result, "claude:status-line").status).toBe("gap");
		expect(check(result, "claude:herdr-hook").status).toBe("skip");
		expect(check(result, `codex:herdr-hook:${f.home}/.codex`).status).toBe(
			"skip",
		);
	});
	for (const contents of ["", "relative/path", "~/missing-home"]) {
		test(`homeFile ${JSON.stringify(contents)} reuses launcher errors without a home check`, async () => {
			const f = fixture();
			const file = f.put("selected-home", contents);
			f.put(
				".config/shepherd/config.json",
				JSON.stringify({ codex: { homeFile: file } }),
			);
			const result = await f.run();
			const gap = check(result, "config:user");
			expect(gap.status).toBe("gap");
			expect(gap.edit).toBe(
				contents === ""
					? `${file}: expected a non-empty Codex home path`
					: contents === "relative/path"
						? `${file}: Codex home is not an absolute path: relative/path`
						: `${file}: Codex home is not an existing directory: ${f.home}/missing-home`,
			);
			expect(
				result.checks.some((entry) => entry.id.startsWith("codex:home:")),
			).toBe(false);
		});
	}
	test("homeFile reads the first nonempty line and expands the home prefix", async () => {
		const f = fixture();
		f.put(".codex-picked/auth.json", "{}");
		f.put("selected-home", "\n  ~/.codex-picked\nignored\n");
		f.put(
			".config/shepherd/config.json",
			JSON.stringify({ codex: { homeFile: "~/selected-home" } }),
		);
		const result = await f.run();
		expect(check(result, "config:user").status).toBe("ok");
		expect(
			check(result, `codex:home:${f.home}/.codex-picked`).summary,
		).toContain("(config): logged in");
		expect(
			result.checks.filter((entry) => entry.id.startsWith("codex:home:")),
		).toHaveLength(1);
	});

	test("missing homeFile and invalid user config stay diagnostic", async () => {
		const f = fixture();
		f.put(
			".config/shepherd/config.json",
			JSON.stringify({ codex: { homeFile: `${f.home}/missing-file` } }),
		);
		expect(check(await f.run(), "config:user").edit).toContain(
			`${f.home}/missing-file:`,
		);
		f.put(
			".config/shepherd/config.json",
			JSON.stringify({ unknown: 1, windows: { doneDays: -1 } }),
		);
		expect(
			(await f.run()).checks.filter((entry) => entry.id === "config:user"),
		).toHaveLength(2);
	});
	test("relative CODEX_HOME is a config gap", async () => {
		const f = fixture();
		f.toolEnv.env = { ...f.toolEnv.env, CODEX_HOME: "relative" };
		expect(check(await f.run(), "config:user").edit).toBe(
			"CODEX_HOME is not an absolute path: relative",
		);
	});
	test("homes follow config, environment, sorted discovery and deduplicate realpaths", async () => {
		const f = fixture();
		f.put(".codex/auth.json", "{}");
		mkdirSync(join(f.home, ".codex-work"));
		symlinkSync(join(f.home, ".codex"), join(f.home, ".codex-alias"));
		f.put(
			".config/shepherd/config.json",
			JSON.stringify({ codex: { home: "~/.codex-alias" } }),
		);
		f.toolEnv.env = { ...f.toolEnv.env, CODEX_HOME: join(f.home, ".codex") };
		const homes = (await await f.run()).checks.filter((entry) =>
			entry.id.startsWith("codex:home:"),
		);
		expect(homes.map((entry) => entry.subject)).toEqual([
			`${f.home}/.codex-alias`,
			`${f.home}/.codex-work`,
		]);
		expect(homes.map((entry) => entry.status)).toEqual(["ok", "gap"]);
		expect(homes[0]?.summary).toContain("logged in (auth.json present)");
	});
	test("absent HOME still checks explicit config and environment homes", async () => {
		const f = fixture({ absent: true });
		const explicit = join(f.root, "explicit");
		mkdirSync(explicit);
		writeFileSync(join(explicit, "auth.json"), "{}");
		const configDir = join(f.root, "config");
		mkdirSync(join(configDir, "shepherd"), { recursive: true });
		writeFileSync(
			join(configDir, "shepherd/config.json"),
			JSON.stringify({ codex: { home: explicit } }),
		);
		f.toolEnv.env = {
			...f.toolEnv.env,
			XDG_CONFIG_HOME: configDir,
			CODEX_HOME: join(f.root, "missing"),
		};
		const result = await f.run();
		expect(check(result, `codex:home:${explicit}`).status).toBe("ok");
		expect(check(result, `codex:home:${f.root}/missing`).edit).toBe(
			`mkdir -p '${f.root}/missing'\nCODEX_HOME='${f.root}/missing' codex login`,
		);
		expect(
			result.checks.filter((entry) => entry.id === "codex:home"),
		).toHaveLength(1);
	});
	test.skipIf(process.getuid?.() === 0)(
		"unlistable HOME still checks explicit home",
		async () => {
			const f = fixture();
			mkdirSync(join(f.root, "explicit"));
			f.toolEnv.env = {
				...f.toolEnv.env,
				CODEX_HOME: join(f.root, "explicit"),
			};
			chmodSync(f.home, 0);
			try {
				const result = await f.run();
				expect(check(result, "codex:home").summary).toStartWith(
					"Codex homes under HOME not listed:",
				);
				expect(check(result, `codex:home:${f.root}/explicit`).status).toBe(
					"gap",
				);
			} finally {
				chmodSync(f.home, 0o700);
			}
		},
	);
	test("edits quote spaces, apostrophes and dollars with absolute paths", async () => {
		const f = fixture({ homeName: "home with ' and $" });
		mkdirSync(join(f.home, ".codex-work"));
		f.toolEnv.execPath = join(f.home, "bin/shepherd");
		const result = await f.run();
		const escaped = f.home.replaceAll("'", "'\\''");
		expect(check(result, "path:shepherd").edit).toBe(
			`add to your shell rc: export PATH='${escaped}/bin':"$PATH"`,
		);
		expect(check(result, `codex:home:${f.home}/.codex-work`).edit).toBe(
			`CODEX_HOME='${escaped}/.codex-work' codex login`,
		);
		expect(doctorJson(result).home).toBe(f.home);
	});
	test("shepherd must be executable and resolve to execPath, including symlinks", async () => {
		const f = fixture();
		f.toolEnv.execPath = join(f.bin, "claude");
		expect(check(await f.run(), "path:shepherd").status).toBe("gap");
		symlinkSync(f.toolEnv.execPath, join(f.bin, "shepherd"));
		expect(check(await f.run(), "path:shepherd").status).toBe("ok");
		chmodSync(f.toolEnv.execPath, 0o644);
		expect(check(await f.run(), "path:shepherd").status).toBe("gap");
		delete f.toolEnv.execPath;
		expect(check(await f.run(), "path:shepherd").status).toBe("skip");
	});
	test("PATH ignores directories and nonexecutable files, and absent PATH has no entries", async () => {
		const f = fixture({ bins: [] });
		mkdirSync(join(f.bin, "claude"));
		writeFileSync(join(f.bin, "jq"), "");
		chmodSync(join(f.bin, "jq"), 0o644);
		expect(check(await f.run(), "path:claude").status).toBe("gap");
		expect(check(await f.run(), "path:jq").status).toBe("gap");
		const localClaude = f.put("claude", "");
		chmodSync(localClaude, 0o755);
		f.toolEnv.env = {};
		expect(check(await f.run(), "path:claude").status).toBe("gap");
		f.toolEnv.env = { PATH: "" };
		expect(check(await f.run(), "path:claude").status).toBe("ok");
	});

	test("settings location uses only absolute CLAUDE_CONFIG_DIR", async () => {
		const f = fixture();
		const file = f.put("alternate/settings.json", "null");
		f.toolEnv.env = {
			...f.toolEnv.env,
			CLAUDE_CONFIG_DIR: join(f.home, "alternate"),
		};
		expect(check(await f.run(), "claude:settings").subject).toBe(file);
		f.toolEnv.env = { ...f.toolEnv.env, CLAUDE_CONFIG_DIR: "relative" };
		expect(check(await f.run(), "claude:settings").subject).toBe(
			`${f.home}/.claude/settings.json`,
		);
	});
	for (const contents of ["null", "[]", "bad"]) {
		test(`malformed Codex hooks ${contents} are a gap`, async () => {
			const f = fixture();
			f.put(".codex/hooks.json", contents);
			expect(
				check(await f.run(), `codex:herdr-hook:${f.home}/.codex`).status,
			).toBe("gap");
		});
	}
	test("Codex configured without executable gets the install edit", async () => {
		const f = fixture({ bins: [] });
		f.put(".config/shepherd/config.json", '{"codex":{}}');
		expect(check(await f.run(), "path:codex").edit).toBe(
			"install the Codex CLI: https://github.com/openai/codex",
		);
	});
});

test("human mixed rendering and JSON schema", () => {
	const result = {
		home: "/fake/home",
		today: "2026-10-06",
		checks: [
			{
				id: "path:claude",
				status: "ok" as const,
				summary: "claude on PATH: /fake/bin/claude",
			},
			{
				id: "claude:status-line",
				status: "gap" as const,
				subject: "/fake/home/.claude/settings.json",
				summary: "no status line showing context %",
				edit: 'in /fake/home/.claude/settings.json add:\n"statusLine": {}',
			},
			{
				id: "path:herdr",
				status: "skip" as const,
				summary: "herdr not on PATH",
			},
		],
		totals: { ok: 1, gap: 1, skip: 1 },
	};
	expect(renderDoctor(result)).toBe(
		'Shepherd doctor, home /fake/home, 2026-10-06\n\nOK    claude on PATH: /fake/bin/claude\nGAP   /fake/home/.claude/settings.json: no status line showing context %\n      in /fake/home/.claude/settings.json add:\n      "statusLine": {}\nSKIP  herdr not on PATH\n\n1 ok, 1 gap, 1 skipped',
	);
	expect(doctorJson(result)).toEqual({
		schema: 1,
		command: "doctor",
		...result,
	});
	expect(JSON.parse(JSON.stringify(doctorJson(result)))).toEqual(
		doctorJson(result),
	);
});

describe("packages:base (O21, D2)", () => {
	test("ok with the path when the base location holds a package", async () => {
		const f = fixture();
		const base = join(f.root, "checkout/packages");
		mkdirSync(join(base, "software"), { recursive: true });
		writeFileSync(join(base, "software/MODULE.md"), "---\n---\n");
		f.toolEnv.packageBase = base;
		expect(check(await f.run(), "packages:base")).toMatchObject({
			status: "ok",
			summary: `base packages: ${base}`,
		});
	});

	test("a gap with the expected path when it is missing or empty", async () => {
		for (const make of [false, true]) {
			const f = fixture();
			const base = join(f.root, "copied/packages");
			if (make) mkdirSync(base, { recursive: true });
			f.toolEnv.packageBase = base;
			expect(check(await f.run(), "packages:base")).toMatchObject({
				status: "gap",
				summary: `no base packages at ${base}; this binary composes without them (software included)`,
			});
		}
	});

	test("by default the base is the one the binary reads", async () => {
		const f = fixture();
		expect(check(await f.run(), "packages:base")).toMatchObject({
			status: "ok",
			summary: `base packages: ${join(import.meta.dir, "../../packages")}`,
		});
	});
});

describe("hc on PATH", () => {
	test("ok with the path when hc is executable on PATH", async () => {
		const f = fixture({ bins: ["herdr", "hc"] });
		expect(check(await f.run(), "path:hc")).toMatchObject({
			status: "ok",
			summary: `hc on PATH: ${f.bin}/hc`,
		});
	});
	test("a skip when hc is absent or not executable: core is optional", async () => {
		const f = fixture();
		const absent = check(await f.run(), "path:hc");
		writeFileSync(join(f.bin, "hc"), "");
		chmodSync(join(f.bin, "hc"), 0o644);
		for (const found of [absent, check(await f.run(), "path:hc")])
			expect(found).toEqual({
				id: "path:hc",
				status: "skip",
				summary:
					"hc not on PATH; herdr-core checks skipped (Shepherd runs without it)",
			});
	});
});

describe("hc version", () => {
	const withHc = (version?: VersionAnswer, limitMs?: number) =>
		fixture({ bins: ["hc"], version, limitMs });
	const edit = "run hc --version yourself and compare with 0.1.22";

	test("ok at or above 0.1.22", async () => {
		for (const version of ["0.1.22", "0.1.100", "0.2.0", "1.0.0"]) {
			const f = withHc({ stdout: `hc ${version}\n` });
			expect(check(await f.run(), "core:version")).toEqual({
				id: "core:version",
				status: "ok",
				summary: `hc ${version} (minimum 0.1.22)`,
			});
		}
	});
	test("a gap below 0.1.22, compared as numbers", async () => {
		for (const version of ["0.1.15", "0.1.9", "0.0.99"]) {
			const f = withHc({ stdout: `hc ${version}\n` });
			expect(check(await f.run(), "core:version")).toEqual({
				id: "core:version",
				status: "gap",
				summary: `hc ${version} is older than 0.1.22, the oldest version Shepherd's herdr-core support was checked on`,
				edit: "hc update --version 0.1.22\n(an install from a package manager updates through that package manager)",
			});
		}
	});
	test("the version line is read from stdout, else stderr", async () => {
		const f = withHc({ stdout: "", stderr: "hc 0.1.22\n" });
		expect(check(await f.run(), "core:version").status).toBe("ok");
	});
	test("a gap naming the first line when no version parses", async () => {
		for (const [answer, shown] of [
			[{ stdout: "herdr-core 0.1.22\nmore\n" }, "herdr-core 0.1.22"],
			[{ stdout: "hc 0.1\n" }, "hc 0.1"],
			[{ stderr: "hc: unknown flag\n", exitCode: 2 }, "hc: unknown flag"],
			[{}, "no output"],
			[{ throws: "spawn hc EACCES" }, "spawn hc EACCES"],
		] as const) {
			const f = withHc(answer);
			expect(check(await f.run(), "core:version")).toEqual({
				id: "core:version",
				status: "gap",
				summary: `hc --version printed no version: ${shown}`,
				edit,
			});
		}
	});
	test("a gap when the command does not answer in time", async () => {
		const f = withHc("never", 20);
		const started = Date.now();
		const result = await f.run();
		expect(Date.now() - started).toBeLessThan(1000);
		expect(check(result, "core:version")).toEqual({
			id: "core:version",
			status: "gap",
			summary: "hc --version did not answer in 3 seconds",
			edit,
		});
	});
	test("a skip without hc", async () => {
		const f = fixture();
		expect(check(await f.run(), "core:version")).toEqual({
			id: "core:version",
			status: "skip",
			summary: "hc not on PATH; version check skipped",
		});
	});
	test("hc --version is the only command doctor runs, and only with hc on PATH", async () => {
		const present = withHc();
		complete(present);
		await present.run();
		expect(present.calls).toEqual([["hc", "--version"]]);
		const absent = fixture();
		complete(absent);
		await absent.run();
		expect(absent.calls).toEqual([]);
	});
});

describe("terminal host variables", () => {
	const clear = [
		"sessions work on the host named above; to clear the other host's variables:",
		"if the core was started from inside a Herdr pane: from a login shell outside both, run hc server restart --fresh, then open new terminals (running ones keep the old variables)",
		"if the Herdr TUI was started from inside a core terminal: quit it and start it from a terminal outside herdr-core",
	].join("\n");
	const both =
		"both Herdr TUI and herdr-core variables are set (HERDR_ENV=1 and HC_TERMINAL_ID)";
	const cases: [
		string,
		Record<string, string>,
		{ status: "ok" | "gap"; summary: string; edit?: string },
	][] = [
		[
			"the Herdr TUI's pair",
			{ HERDR_ENV: "1", TERM_PROGRAM: "herdr" },
			{ status: "ok", summary: "terminal host variables: Herdr TUI" },
		],
		[
			"HERDR_ENV=1 alone",
			{ HERDR_ENV: "1", TERM_PROGRAM: "other" },
			{
				status: "ok",
				summary:
					"terminal host variables: HERDR_ENV=1 without TERM_PROGRAM=herdr (a session here is on neither host)",
			},
		],
		[
			"core's terminal",
			{ HC_TERMINAL_ID: "t-7", HC_TERMINAL_SOCKET: "/made/up/core.sock" },
			{
				status: "ok",
				summary:
					"terminal host variables: herdr-core (a session here is on core only if it runs inside that terminal)",
			},
		],
		[
			"neither host",
			{ TERM_PROGRAM: "herdr" },
			{ status: "ok", summary: "terminal host variables: none" },
		],
		[
			"both, with the TUI's pair",
			{ HERDR_ENV: "1", TERM_PROGRAM: "herdr", HC_TERMINAL_ID: "t-7" },
			{
				status: "gap",
				summary: `${both}; with TERM_PROGRAM=herdr a session here is on the Herdr TUI`,
				edit: clear,
			},
		],
		[
			"both, without TERM_PROGRAM=herdr",
			{ HERDR_ENV: "1", HC_TERMINAL_ID: "t-7" },
			{
				status: "gap",
				summary: `${both}; a session here is on herdr-core if it runs inside that terminal, else on neither`,
				edit: clear,
			},
		],
	];
	for (const [name, variables, expected] of cases)
		test(`${name}: reported from variables only`, async () => {
			const f = fixture();
			f.toolEnv.env = { ...f.toolEnv.env, ...variables };
			const asked: string[] = [];
			f.toolEnv.coreRequest = async (socket) => {
				asked.push(`socket ${socket}`);
				throw new Error("doctor must not ask a core socket");
			};
			f.toolEnv.parentPid = async (pid) => {
				asked.push(`parent of ${pid}`);
				throw new Error("doctor must not look up a parent");
			};
			expect(check(await f.run(), "host:variables")).toEqual({
				id: "host:variables",
				...expected,
			});
			expect(asked).toEqual([]);
			expect(f.calls).toEqual([]);
		});
	test("doctor asks for no core hook and keeps the Herdr hook checks beside core's variables", async () => {
		const f = fixture({ bins: ["claude", "codex", "herdr", "hc", "jq"] });
		f.put(".codex/auth.json", "{}");
		f.toolEnv.env = { ...f.toolEnv.env, HC_TERMINAL_ID: "t-7" };
		const result = await f.run();
		const codexHome = join(f.home, ".codex");
		for (const id of ["claude:herdr-hook", `codex:herdr-hook:${codexHome}`])
			expect(check(result, id)).toMatchObject({
				status: "gap",
				summary: "Herdr SessionStart hook missing or script absent",
			});
		expect(check(result, "claude:herdr-hook").edit).toBe(
			"herdr integration install claude",
		);
		expect(check(result, `codex:herdr-hook:${codexHome}`).edit).toBe(
			"herdr integration install codex",
		);
		for (const id of ["path:hc", "core:version", "host:variables"])
			expect(check(result, id).status).toBe("ok");
		expect(
			result.checks
				.filter((entry) => /hook/.test(entry.id))
				.map((entry) => entry.id),
		).toEqual(["claude:herdr-hook", `codex:herdr-hook:${codexHome}`]);
	});
});
