import { describe, expect, test } from "bun:test";
import type { AgentMode, Backend } from "troupe";
import { defaultSessionName, launchKind, sessionNameFor } from "./session-name";

const now = new Date(2026, 9, 5, 14, 7);

function naming(
	overrides: Partial<{
		backend: Backend;
		passthrough: string[];
		mode: AgentMode;
		cwd: string;
		requestedName: string;
		sessionPrefix: string;
		hasChildren: boolean;
		takenNames: Set<string>;
	}> = {},
) {
	return sessionNameFor({
		backend: "claude",
		passthrough: [],
		mode: "interactive",
		cwd: "/work/forge",
		now,
		hasChildren: false,
		takenNames: new Set(),
		...overrides,
	});
}

describe("launchKind", () => {
	test("recognizes every Claude resume spelling and long equals form", () => {
		for (const token of [
			"--resume",
			"-r",
			"--continue",
			"-c",
			"--from-pr",
			"--teleport",
			"--resume=id",
			"--continue=id",
			"--from-pr=42",
			"--teleport=task",
		]) {
			expect(launchKind("claude", [token])).toBe("resume");
			expect(launchKind("claude", [token, "--fork-session"])).toBe("resume");
		}
	});

	test("classifies Claude forks as resumes and ignores fork-session on its own", () => {
		expect(launchKind("claude", ["--resume", "x", "--fork-session"])).toBe(
			"resume",
		);
		expect(launchKind("claude", ["--fork-session"])).toBe("new");
	});

	test("recognizes Codex subcommands without treating Claude tokens as Codex", () => {
		expect(launchKind("codex", ["resume"])).toBe("resume");
		expect(launchKind("codex", ["fork", "id"])).toBe("resume");
		expect(launchKind("codex", ["-c"])).toBe("new");
	});

	// agy reads its flags as Go does: one dash or two, the value after a space
	// or an equals sign.
	test("recognizes every agy resume spelling", () => {
		for (const token of [
			"--conversation",
			"--conversation=id",
			"-conversation=id",
			"--resume",
			"--resume=id",
			"-r",
			"-r=id",
			"--continue",
			"-continue",
			"-c",
		])
			expect(launchKind("antigravity", [token])).toBe("resume");
		for (const token of [
			"resume",
			"id",
			"--conversations",
			"--from-pr",
			"--teleport",
			"--mode",
		])
			expect(launchKind("antigravity", [token])).toBe("new");
	});

	// agy knows a flag by its whole name, in its own case.
	test("a token that only resembles an agy flag is neither a resume nor a name", () => {
		for (const token of [
			"--x=--continue",
			"x-c",
			"-C",
			"--Resume",
			"--x=-n",
			"x-n",
			"-N",
			"--Name=x",
			"--names",
			"--no-color",
			"--no-server",
		])
			expect(naming({ backend: "antigravity", passthrough: [token] })).toEqual(
				naming({ backend: "antigravity" }),
			);
	});

	// Go's spellings of false. The last of several --continue and -c decides,
	// and a conversation id resumes whatever they say. Claude's rule differs.
	test("a false --continue is not a resume on agy", () => {
		for (const value of ["false", "0", "f", "F", "FALSE", "False"])
			for (const flag of ["--continue", "-continue", "-c"])
				expect(launchKind("antigravity", [`${flag}=${value}`])).toBe("new");
		for (const passthrough of [
			["--continue=true"],
			["-c=1"],
			["--continue=false", "-c"],
			["--continue=false", "--conversation", "id"],
			["--conversation", "false"],
		])
			expect(launchKind("antigravity", passthrough)).toBe("resume");
		expect(launchKind("antigravity", ["-c", "--continue=false"])).toBe("new");
		expect(launchKind("claude", ["--continue=false"])).toBe("resume");
	});

	// The flags of `agy --help` 1.6.4: one that takes a value takes the next
	// token whatever it looks like, `--` included; a boolean one takes none.
	test("on agy the token after a value flag is its value, not a flag", () => {
		for (const flag of [
			"--add-dir",
			"--agent",
			"--effort",
			"--hub-port",
			"-i",
			"--input-format",
			"--json-schema",
			"--log-file",
			"--mode",
			"--model",
			"-model",
			"--output-format",
			"-p",
			"--print",
			"--print-timeout",
			"--project",
			"--prompt",
			"--prompt-interactive",
			"--settings",
		]) {
			expect(launchKind("antigravity", [flag, "-c"])).toBe("new");
			expect(launchKind("antigravity", [flag, "x", "-c"])).toBe("resume");
			expect(launchKind("antigravity", [`${flag}=x`, "-c"])).toBe("resume");
			expect(launchKind("antigravity", [flag, "--", "-c"])).toBe("resume");
			expect(
				naming({ backend: "antigravity", passthrough: [flag, "-n"] }).error,
			).toBeUndefined();
		}
		for (const flag of [
			"--dangerously-skip-permissions",
			"--disable-slash-commands",
			"--hub",
			"--new-project",
			"--no-server",
			"--remote-agent",
			"--remote-control",
			"--sandbox",
			"--server",
		])
			expect(launchKind("antigravity", [flag, "-c"])).toBe("resume");
		for (const flag of ["--conversation", "--resume", "-r"])
			expect(
				naming({ backend: "antigravity", passthrough: [flag, "-n"] }),
			).toEqual({ kind: "resume", headerLines: [] });
	});

	test("stops every scan at the passthrough's own separator", () => {
		expect(launchKind("claude", ["--", "--resume", "notes"])).toBe("new");
		expect(launchKind("codex", ["--", "resume"])).toBe("new");
		expect(launchKind("antigravity", ["--", "--resume", "x"])).toBe("new");
		expect(
			naming({ backend: "antigravity", passthrough: ["--", "-n", "x"] }).error,
		).toBeUndefined();
		expect(naming({ passthrough: ["--", "-n", "tail-name"] })).toMatchObject({
			sessionName: "forge-1005",
		});
	});
});

describe("sessionNameFor", () => {
	test("sets a default Claude name and reports it", () => {
		expect(naming()).toEqual({
			kind: "new",
			sessionName: "forge-1005",
			headerLines: [
				"- Session name: forge-1005 (set by the launcher: use it as it stands in CURRENT.md and in messages, do not rename yourself)",
			],
		});
	});

	test("uses a valid requested name and rejects invalid or reserved names", () => {
		expect(naming({ requestedName: "forge-task-7" })).toMatchObject({
			sessionName: "forge-task-7",
		});
		expect(naming({ requestedName: "nohyphen" }).error).toContain(
			"must start with a letter",
		);
		expect(naming({ requestedName: "my-SHEPHERD-7" }).error).toContain(
			"must not contain",
		);
	});

	test("leaves a passthrough Claude name untouched and reports it", () => {
		for (const passthrough of [
			["-n", "forge-1005"],
			["--name", "forge-1005"],
			["--name=forge-1005"],
		]) {
			expect(naming({ passthrough })).toEqual({
				kind: "new",
				headerLines: [
					"- Session name: forge-1005 (given at launch: use it as it stands in CURRENT.md and in messages, do not rename yourself)",
				],
			});
		}
	});

	test("rejects names given both ways and names on resumed sessions", () => {
		expect(
			naming({
				requestedName: "forge-1005",
				passthrough: ["--name=other-1005"],
			}).error,
		).toContain("given twice");
		expect(
			naming({ requestedName: "forge-1005", passthrough: ["--resume"] }),
		).toMatchObject({
			kind: "resume",
			error:
				"a resumed session keeps its name; rename it from inside the session",
		});
		expect(
			naming({ passthrough: ["--resume", "x", "-n", "other-1"] }),
		).toMatchObject({
			kind: "resume",
			error:
				"a resumed session keeps its name; rename it from inside the session",
		});
	});

	test("resumes and forks emit no line and refuse launch names", () => {
		for (const [backend, passthrough] of [
			["claude", ["--resume"]],
			["claude", ["--resume", "x"]],
			["claude", ["--resume", "x", "--fork-session"]],
			["claude", ["--continue", "--fork-session"]],
			["codex", ["resume"]],
			["codex", ["resume", "id"]],
			["codex", ["fork", "id"]],
			["antigravity", ["--conversation", "id"]],
			["antigravity", ["--continue"]],
		] as const) {
			expect(naming({ backend, passthrough: [...passthrough] })).toEqual({
				kind: "resume",
				headerLines: [],
			});
			expect(
				naming({
					backend,
					passthrough: [...passthrough],
					requestedName: "forge-1005",
				}),
			).toEqual({
				kind: "resume",
				headerLines: [],
				error:
					"a resumed session keeps its name; rename it from inside the session",
			});
			if (backend !== "codex") {
				expect(
					naming({ backend, passthrough: [...passthrough, "-n", "forge-1005"] })
						.error,
				).toBe(
					"a resumed session keeps its name; rename it from inside the session",
				);
			}
		}
	});

	test("applies prefix sanitation, reserved prefix, config, and suffix rules", () => {
		expect(defaultSessionName("/work/my project!", now, undefined, false)).toBe(
			"my-project-1005",
		);
		expect(defaultSessionName("/work/123", now, undefined, false)).toBe(
			"ws-123-1005",
		);
		expect(defaultSessionName("/work/shepherds", now, undefined, false)).toBe(
			"ws-1005",
		);
		expect(defaultSessionName("/work/shepherds", now, undefined, true)).toBe(
			"root-1005",
		);
		expect(defaultSessionName("/work/forge", now, "flock", false)).toBe(
			"flock-1005",
		);
		expect(naming({ takenNames: new Set(["forge-1005"]) })).toMatchObject({
			sessionName: "forge-1005b",
		});
		const alphabet = new Set(["forge-1005"]);
		for (let code = 98; code <= 122; code++) {
			alphabet.add(`forge-1005${String.fromCharCode(code)}`);
		}
		expect(naming({ takenNames: alphabet })).toMatchObject({
			sessionName: "forge-1005-1407",
		});
	});

	test("Codex suggests names but never sets them", () => {
		expect(naming({ backend: "codex" })).toEqual({
			kind: "new",
			headerLines: [
				"- Session name: not set (Codex takes no name at launch: name it with its rename dialog, suggested forge-1005, then record the name the host reports)",
			],
		});
		expect(
			naming({ backend: "codex", takenNames: new Set(["forge-1005"]) }),
		).toMatchObject({
			headerLines: [
				"- Session name: not set (Codex takes no name at launch: name it with its rename dialog, suggested forge-1005b, then record the name the host reports)",
			],
		});
		expect(
			naming({ backend: "codex", requestedName: "forge-1005" }).error,
		).toBe(
			"Codex takes no session name at launch; start the session and name it with its rename dialog",
		);
	});

	test("agy suggests a name and refuses one from either side of the separator", () => {
		for (const [taken, suggested] of [
			[[], "forge-1005"],
			[["forge-1005"], "forge-1005b"],
		] as const)
			expect(
				naming({ backend: "antigravity", takenNames: new Set(taken) }),
			).toEqual({
				kind: "new",
				headerLines: [
					`- Session name: not set (agy takes no name at launch: rename the session inside agy, suggested ${suggested}, then record the name the host reports)`,
				],
			});
		for (const [requestedName, passthrough] of [
			["forge-1005", []],
			["", []],
			[undefined, ["-n", "forge-1005"]],
			[undefined, ["-n"]],
			[undefined, ["--name=forge-1005"]],
			[undefined, ["-name", "forge-1005"]],
		] as const)
			for (const mode of ["interactive", "print"] as const)
				expect(
					naming({
						backend: "antigravity",
						mode,
						requestedName,
						passthrough: [...passthrough],
					}),
				).toEqual({
					kind: "new",
					headerLines: [],
					error:
						"agy takes no session name at launch; start the session and rename it inside agy",
				});
	});

	test("print mode sets no name and adds no header line", () => {
		expect(naming({ mode: "print" })).toEqual({
			kind: "new",
			headerLines: [],
		});
		expect(naming({ mode: "print", requestedName: "invalid" })).toEqual({
			kind: "new",
			headerLines: [],
			error:
				"session name must start with a letter and contain at least one hyphen-separated letters-or-digits segment",
		});
	});
});
