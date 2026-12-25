import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentMode, Backend } from "troupe";
import {
	defaultSessionName,
	launchKind,
	recordedNames,
	sessionNameFor,
} from "./session-name";
import { makeTree } from "./test-support";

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
		runningNames: () => Set<string>;
		recordedNames: () => string[];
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
		runningNames: () => new Set(),
		recordedNames: () => [],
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
			["antigravity", ["--resume", "id"]],
			["antigravity", ["-r", "id"]],
			["antigravity", ["--continue"]],
			["antigravity", ["-c"]],
		] as const) {
			// agy resumes under the header of the first launch, and a session there
			// cannot rename itself.
			const error =
				backend === "antigravity"
					? "a resumed agy session keeps the name it was launched with; resume it without a name"
					: "a resumed session keeps its name; rename it from inside the session";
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
			).toEqual({ kind: "resume", headerLines: [], error });
			if (backend !== "codex") {
				expect(
					naming({ backend, passthrough: [...passthrough, "-n", "forge-1005"] })
						.error,
				).toBe(error);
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

	// The name lives in the header: the framework takes a session name for
	// Claude only, and agy has no flag for one.
	test("agy takes a launch name into its header, interactive and in print mode", () => {
		for (const mode of ["interactive", "print"] as const)
			expect(
				naming({
					backend: "antigravity",
					mode,
					requestedName: "forge-1005",
					// Listed in the record is not running: a name may be taken over.
					recordedNames: () => ["forge-1005"],
				}),
			).toEqual({
				kind: "new",
				headerLines: [
					"- Session name: forge-1005 (set by the launcher). Pass `--session forge-1005` to `shepherd tool checkpoint --apply`. Never take your name from the record, a label or a title.",
				],
			});
	});

	test("agy launch names follow the shape rules of Claude's", () => {
		for (const requestedName of ["nohyphen", "my-SHEPHERD-7", "a-b c", "1-a"]) {
			const refused = naming({ backend: "antigravity", requestedName });
			expect(refused.error).toBeString();
			expect(refused).toEqual(naming({ requestedName }));
		}
		// Claude reads an empty name as none; on agy it is a name out of shape.
		expect(
			naming({ backend: "antigravity", requestedName: "" }).error,
		).toContain("must start with a letter");
	});

	// Claude's launches are as they were: only agy's are refused for it.
	test("agy refuses a launch name that is already running", () => {
		const runningNames = () => new Set(["forge-1005"]);
		for (const mode of ["interactive", "print"] as const)
			expect(
				naming({
					backend: "antigravity",
					mode,
					requestedName: "forge-1005",
					runningNames,
				}),
			).toEqual({
				kind: "new",
				headerLines: [],
				error:
					"session name forge-1005 is already running; choose another or end that session first",
			});
		expect(
			naming({
				backend: "antigravity",
				requestedName: "forge-1005b",
				runningNames,
			}).error,
		).toBeUndefined();
		expect(
			naming({ requestedName: "forge-1005", runningNames }).error,
		).toBeUndefined();
	});

	test("agy without a name is told to ask for one, with a free suggestion", () => {
		for (const [taken, suggested] of [
			[[], "forge-1005"],
			[["forge-1005"], "forge-1005b"],
		] as const)
			expect(
				naming({
					backend: "antigravity",
					runningNames: () => new Set(taken),
				}),
			).toEqual({
				kind: "new",
				headerLines: [
					`- Session name: not set (ask the user for your name before you certify the record, suggested ${suggested})`,
				],
			});
	});

	// The timestamp name is the last one tried, and is checked like the others.
	test("agy is offered no name when every one is taken", () => {
		const suffixed = [
			"forge-1005",
			...Array.from("bcdefghijklmnopqrstuvwxyz", (c) => `forge-1005${c}`),
		];
		const line = (names: string[]) =>
			naming({
				backend: "antigravity",
				runningNames: () => new Set(names.slice(0, 5)),
				recordedNames: () => names.slice(5),
			}).headerLines;
		expect(line(suffixed)).toEqual([
			"- Session name: not set (ask the user for your name before you certify the record, suggested forge-1005-1407)",
		]);
		expect(line([...suffixed, "forge-1005-1407"])).toEqual([
			"- Session name: not set (ask the user for your name before you certify the record; no free name to suggest)",
		]);
	});

	// A read can only cost a launch time. The suggestion needs both sources and
	// the refusal of a running name the registry; nothing else asks for either.
	test("the record and the registry are read only for what needs them", () => {
		for (const [overrides, expected] of [
			[{}, ["running", "recorded"]],
			[{ requestedName: "forge-1005" }, ["running"]],
			[{ mode: "print", requestedName: "forge-1005" }, ["running"]],
			[{ requestedName: "invalid" }, []],
			[{ mode: "print" }, []],
			[{ passthrough: ["-c"] }, []],
			[{ passthrough: ["-n", "forge-1005"] }, []],
			[{ backend: "claude" }, []],
			[{ backend: "codex" }, []],
		] as [Parameters<typeof naming>[0], string[]][]) {
			const reads: string[] = [];
			naming({
				backend: "antigravity",
				runningNames: () => {
					reads.push("running");
					return new Set();
				},
				recordedNames: () => {
					reads.push("recorded");
					return [];
				},
				...overrides,
			});
			expect({ overrides, reads }).toEqual({ overrides, reads: expected });
		}
	});

	test("agy refuses a name after the separator and says where it goes", () => {
		for (const [requestedName, passthrough] of [
			[undefined, ["-n", "forge-1005"]],
			[undefined, ["-n"]],
			[undefined, ["--name=forge-1005"]],
			[undefined, ["-name", "forge-1005"]],
			["forge-1005", ["-n", "forge-1005"]],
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
						"agy takes no session name after --; give it to the launcher as -n <name> before --",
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

describe("recordedNames", () => {
	const UPDATED = "Updated: 2026-10-05 09:00, forge-1005\n";
	const CHECKPOINT = JSON.stringify({
		schema: 1,
		revision: 1,
		written: "2026-10-05T09:00:00+00:00",
		session: "forge-1005b",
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
	});
	const LIMIT = 1024 * 1024;

	/** The names in a record of these two files, at the end of a size if given. */
	function names(size?: number): string[] {
		const pad = (text: string) => text.padStart(size ?? 0, "\n");
		const tree = makeTree({
			"CURRENT.md": pad(UPDATED),
			"checkpoint.json": pad(CHECKPOINT),
		});
		try {
			return recordedNames(tree.root);
		} finally {
			tree.cleanup();
		}
	}

	test("a file over 1 MiB adds no names", () => {
		expect(names()).toEqual(["forge-1005", "forge-1005b"]);
		expect(names(LIMIT)).toEqual(["forge-1005", "forge-1005b"]);
		expect(names(LIMIT + 1)).toEqual([]);
	});

	// The pattern that reads the line takes time cubed in a run of spaces it
	// cannot match past, here at U+2028: 4000 of them take ten seconds. A name
	// that long is no name a launch would suggest.
	test("an Updated: line over 500 characters adds no name and takes no time", () => {
		const named = (line: string) => {
			const tree = makeTree({
				"CURRENT.md": `${line}\n\n## Live sessions\n- forge-1005c: agy\n`,
			});
			try {
				return recordedNames(tree.root);
			} finally {
				tree.cleanup();
			}
		};
		const start = performance.now();
		expect(
			named(`Updated: 2026-10-05 09:00, ${" ".repeat(4000)}\u2028x`),
		).toEqual(["forge-1005c"]);
		expect(performance.now() - start).toBeLessThan(1000);
		const line = "Updated: 2026-10-05 09:00, forge-1005";
		expect(named(line.padEnd(500))).toEqual(["forge-1005c", "forge-1005"]);
		expect(named(line.padEnd(501))).toEqual(["forge-1005c"]);
		// Any other long line still opens or closes what it does for every reader.
		const closing = "```".padEnd(501);
		expect(named(`\`\`\`\nexample\n${closing}\n${line}`)).toEqual([
			"forge-1005c",
			"forge-1005",
		]);
		expect(named(`${"## Items".padEnd(501)}\n${line}`)).toEqual([
			"forge-1005c",
		]);
	});

	// A FIFO without a writer would hold a launch forever, so the read runs in a
	// process that can be stopped.
	test("a symlink, a directory and a FIFO add no names and hold nothing up", () => {
		const script = `import { recordedNames } from ${JSON.stringify(join(import.meta.dir, "session-name.ts"))}; console.log(JSON.stringify(recordedNames(process.argv.at(-1))));`;
		for (const [file, other, kept] of [
			["CURRENT.md", "checkpoint.json", "forge-1005b"],
			["checkpoint.json", "CURRENT.md", "forge-1005"],
		] as const)
			for (const kind of ["symlink", "directory", "fifo"]) {
				const tree = makeTree({
					[other]: other === "CURRENT.md" ? UPDATED : CHECKPOINT,
				});
				try {
					const path = join(tree.root, file);
					if (kind === "directory") mkdirSync(path);
					else if (kind === "fifo")
						expect(spawnSync("mkfifo", [path]).status).toBe(0);
					else {
						const target = join(tree.root, "target");
						writeFileSync(target, file === "CURRENT.md" ? UPDATED : CHECKPOINT);
						symlinkSync(target, path);
					}
					const run = spawnSync(
						process.execPath,
						["-e", script, "--", tree.root],
						{ encoding: "utf8", timeout: 4000 },
					);
					expect({ file, kind, out: run.stdout }).toEqual({
						file,
						kind,
						out: `${JSON.stringify([kept])}\n`,
					});
				} finally {
					tree.cleanup();
				}
			}
	}, 30_000);
});
