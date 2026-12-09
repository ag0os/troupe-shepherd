import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkWorkspace, type Finding } from "./check";
import { FIXED_PATHS } from "./checkpoint";
import {
	type Config,
	DEFAULT_HANDOFF_CEILINGS,
	DEFAULT_MARKS,
	DEFAULT_START,
	DEFAULT_WINDOWS,
	loadConfig,
} from "./config";
import { contentHash } from "./current-prev";
import { dueWork } from "./due";
import type { Host } from "./host";
import {
	LockError,
	lockFs,
	lockStatus,
	unlockState,
	withStateLock,
} from "./lock";
import { fakeToolEnv, type MakeTreeOptions, makeTree } from "./test-support";
import { runTool } from "./tool";
import { discoverTree } from "./tree";

const TODAY = new Date(2026, 9, 5);
const MEMORY = `---
name: note
description: A note
type: reference
---
Text
`;
const cleanFiles = {
	"root/.shepherd/charter.md": "A charter",
	"root/.shepherd/CURRENT.md":
		"Updated: 2026-10-05\nCurrent work\n\n## Items\n- **NEXT** keep going\n",
};
const cleanups: Array<() => void> = [];

afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

function config(overrides: Partial<Config> = {}): Config {
	return {
		marks: { ...DEFAULT_MARKS },
		windows: { ...DEFAULT_WINDOWS },
		start: { ...DEFAULT_START },
		handoffCeilings: { ...DEFAULT_HANDOFF_CEILINGS },
		codex: {},
		problems: [],
		...overrides,
	};
}

function fixture(
	files: Record<string, string> = {},
	options: MakeTreeOptions = {},
) {
	const result = makeTree({ ...cleanFiles, ...files }, options);
	cleanups.push(result.cleanup);
	const root = join(result.root, "root");
	const tree = discoverTree(root);
	return { root, tree, workspace: tree.root };
}

function finding(findings: Finding[], code: string): Finding {
	const match = findings.find((candidate) => candidate.code === code);
	if (!match) throw new Error(`missing ${code}: ${JSON.stringify(findings)}`);
	return match;
}

describe("checkWorkspace", () => {
	test("reports config-invalid for a problem in this workspace", () => {
		const { workspace, tree } = fixture();
		const file = join(workspace.state, "config.json");
		const findings = checkWorkspace(
			workspace,
			tree,
			config({
				problems: [
					{ file, key: "marks.extra", problem: "unknown key" },
					{ file: "/elsewhere/config.json", key: "x", problem: "unknown key" },
				],
			}),
			TODAY,
		);

		expect(finding(findings, "config-invalid")).toEqual({
			level: "error",
			code: "config-invalid",
			file: "config.json",
			message: "marks.extra: unknown key",
		});
		expect(
			findings.filter(({ code }) => code === "config-invalid"),
		).toHaveLength(1);
	});

	test("reports charter-missing", () => {
		const files = { ...cleanFiles };
		delete (files as Partial<typeof cleanFiles>)["root/.shepherd/charter.md"];
		const { root, cleanup } = makeTree(files);
		cleanups.push(cleanup);
		const tree = discoverTree(join(root, "root"));

		expect(
			finding(
				checkWorkspace(tree.root, tree, config(), TODAY),
				"charter-missing",
			),
		).toMatchObject({
			level: "info",
			file: "charter.md",
		});
	});

	test("reports charter-over-mark", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/charter.md": "one two three",
		});
		const settings = config({ marks: { ...DEFAULT_MARKS, charter: 2 } });

		expect(
			finding(
				checkWorkspace(workspace, tree, settings, TODAY),
				"charter-over-mark",
			).message,
		).toContain("3 words, past the 2-word review mark");
	});

	test("reports current-missing", () => {
		const { root, cleanup } = makeTree({
			"root/.shepherd/charter.md": "A charter",
		});
		cleanups.push(cleanup);
		const tree = discoverTree(join(root, "root"));

		expect(
			finding(
				checkWorkspace(tree.root, tree, config(), TODAY),
				"current-missing",
			),
		).toMatchObject({
			level: "error",
			file: "CURRENT.md",
			message: "CURRENT.md is missing",
		});
	});

	test("reports current-over-mark", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/CURRENT.md": "Updated: 2026-10-05\nLots of words",
		});
		const settings = config({ marks: { ...DEFAULT_MARKS, current: 2 } });

		expect(
			finding(
				checkWorkspace(workspace, tree, settings, TODAY),
				"current-over-mark",
			).message,
		).toContain("5 words, past the 2-word review mark");
	});

	test("reports current-no-updated", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/CURRENT.md": "Current work",
		});

		expect(
			finding(
				checkWorkspace(workspace, tree, config(), TODAY),
				"current-no-updated",
			),
		).toMatchObject({
			level: "info",
			file: "CURRENT.md",
		});
	});

	test("reports current-stale only after the configured window", () => {
		const previousTimezone = process.env.TZ;
		process.env.TZ = "America/Argentina/Buenos_Aires";
		const { workspace, tree } = fixture({
			"root/.shepherd/CURRENT.md": "Updated: 2026-09-27",
		});
		try {
			expect(
				checkWorkspace(workspace, tree, config(), new Date(2026, 9, 4)).some(
					({ code }) => code === "current-stale",
				),
			).toBeFalse();
			expect(
				finding(
					checkWorkspace(workspace, tree, config(), new Date(2026, 9, 5)),
					"current-stale",
				),
			).toMatchObject({
				level: "warn",
				message: "last updated 2026-09-27, 8 days ago",
			});
		} finally {
			if (previousTimezone === undefined) delete process.env.TZ;
			else process.env.TZ = previousTimezone;
		}
	});

	test("reports handoff-file", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/HANDOFF.md": "Old handoff",
		});

		expect(
			finding(checkWorkspace(workspace, tree, config(), TODAY), "handoff-file"),
		).toMatchObject({
			level: "info",
			file: "HANDOFF.md",
		});
	});

	test("reports shared-over-mark for a workspace with a descendant", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/integrations/one.md": "one two",
			"root/.shepherd/integrations/two.md": "three four",
			"root/child/.shepherd/charter.md": "Child",
			"root/child/.shepherd/CURRENT.md": "Updated: 2026-10-05",
		});
		const settings = config({ marks: { ...DEFAULT_MARKS, shared: 3 } });

		expect(
			finding(
				checkWorkspace(workspace, tree, settings, TODAY),
				"shared-over-mark",
			),
		).toMatchObject({
			level: "warn",
			file: "integrations",
		});
	});

	test("reports both kinds of module-duplicate", () => {
		const { root, cleanup } = makeTree(
			{
				...cleanFiles,
				"root/.shepherd/integrations/rules.md": "Inherited",
				"root/same/.shepherd/charter.md": "Same",
				"root/same/.shepherd/CURRENT.md": "Updated: 2026-10-05",
				"root/copy/.shepherd/charter.md": "Copy",
				"root/copy/.shepherd/CURRENT.md": "Updated: 2026-10-05",
				"root/copy/.shepherd/integrations/rules.md": "A copy",
			},
			{
				symlinks: {
					"root/same/.shepherd/integrations/rules.md":
						"root/.shepherd/integrations/rules.md",
				},
			},
		);
		cleanups.push(cleanup);
		const tree = discoverTree(join(root, "root"));
		const same = tree.workspaces.find(({ name }) => name === "same");
		const copy = tree.workspaces.find(({ name }) => name === "copy");
		if (!same || !copy) throw new Error("missing child fixtures");

		expect(
			finding(checkWorkspace(same, tree, config(), TODAY), "module-duplicate")
				.message,
		).toContain("same file");
		expect(
			finding(checkWorkspace(copy, tree, config(), TODAY), "module-duplicate")
				.message,
		).toContain("both load");
	});

	test("reports broken-symlink anywhere under state", () => {
		const { workspace, tree } = fixture(
			{},
			{
				symlinks: { "root/.shepherd/docs/missing.md": "does-not-exist" },
			},
		);

		expect(
			finding(
				checkWorkspace(workspace, tree, config(), TODAY),
				"broken-symlink",
			),
		).toMatchObject({
			level: "error",
			file: "docs/missing.md",
		});
	});

	test("reports a dangling work item symlink without crashing", () => {
		const { workspace, tree } = fixture(
			{},
			{
				symlinks: {
					"root/.shepherd/work/done/missing": "does-not-exist",
				},
			},
		);

		expect(
			finding(
				checkWorkspace(workspace, tree, config(), TODAY),
				"broken-symlink",
			),
		).toMatchObject({ file: "work/done/missing" });
	});

	test("keeps malformed percent escapes literal in the docs index", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/docs/INDEX.md": "[Listed](bad%ZZ.md)",
			"root/.shepherd/docs/bad%ZZ.md": "Listed",
		});

		expect(
			checkWorkspace(workspace, tree, config(), TODAY).filter(
				({ code }) => code === "doc-unlisted",
			),
		).toEqual([]);
	});

	test("reports memory-index-missing", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/memories/note.md": MEMORY,
		});

		expect(
			finding(
				checkWorkspace(workspace, tree, config(), TODAY),
				"memory-index-missing",
			),
		).toMatchObject({
			level: "error",
			file: "MEMORY.md",
		});
	});

	test("reports memory-index-dangling with its line", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/MEMORY.md": "# Index\n\n[Missing](memories/missing.md)\n",
		});

		expect(
			finding(
				checkWorkspace(workspace, tree, config(), TODAY),
				"memory-index-dangling",
			),
		).toEqual({
			level: "error",
			code: "memory-index-dangling",
			file: "MEMORY.md",
			line: 3,
			message: "index points at missing memories/missing.md",
		});
	});

	test("reports memory-unlisted", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/MEMORY.md": "# Index\n",
			"root/.shepherd/memories/note.md": MEMORY,
		});

		expect(
			finding(
				checkWorkspace(workspace, tree, config(), TODAY),
				"memory-unlisted",
			),
		).toMatchObject({
			level: "error",
			file: "memories/note.md",
		});
	});

	test("reports memory-no-frontmatter", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/MEMORY.md": "[Note](memories/note.md)",
			"root/.shepherd/memories/note.md": "No metadata",
		});

		expect(
			finding(
				checkWorkspace(workspace, tree, config(), TODAY),
				"memory-no-frontmatter",
			),
		).toMatchObject({
			level: "warn",
			file: "memories/note.md",
		});
	});

	test("reports one memory-frontmatter-key finding per missing key", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/MEMORY.md": "[Note](memories/note.md)",
			"root/.shepherd/memories/note.md": "---\nname: note\n---\nText",
		});
		const findings = checkWorkspace(workspace, tree, config(), TODAY).filter(
			({ code }) => code === "memory-frontmatter-key",
		);

		expect(findings.map(({ message }) => message)).toEqual([
			"frontmatter lacks `description`",
			"frontmatter lacks `type`",
		]);
	});

	test("reports memory-type", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/MEMORY.md": "[Note](memories/note.md)",
			"root/.shepherd/memories/note.md": MEMORY.replace("reference", "other"),
		});

		expect(
			finding(checkWorkspace(workspace, tree, config(), TODAY), "memory-type")
				.message,
		).toContain("type `other`");
	});

	test("reports memory-name", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/MEMORY.md": "[Note](memories/note.md)",
			"root/.shepherd/memories/note.md": MEMORY.replace(
				"name: note",
				"name: other",
			),
		});

		expect(
			finding(checkWorkspace(workspace, tree, config(), TODAY), "memory-name")
				.message,
		).toContain("doesn't match the filename");
	});

	test("reports docs-index-missing", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/docs/guide.md": "Guide",
		});

		expect(
			finding(
				checkWorkspace(workspace, tree, config(), TODAY),
				"docs-index-missing",
			),
		).toEqual({
			level: "warn",
			code: "docs-index-missing",
			file: "docs/INDEX.md",
			message: "1 docs but no docs/INDEX.md",
		});
	});

	test("reports doc-unlisted unless a parent README is indexed", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/docs/INDEX.md": "[Area](area/README.md)",
			"root/.shepherd/docs/area/README.md": "Area",
			"root/.shepherd/docs/area/listed-by-folder.md": "Covered",
			"root/.shepherd/docs/loose.md": "Loose",
		});
		const findings = checkWorkspace(workspace, tree, config(), TODAY).filter(
			({ code }) => code === "doc-unlisted",
		);

		expect(findings).toHaveLength(1);
		expect(findings[0]).toMatchObject({
			level: "warn",
			file: "docs/loose.md",
			message: "not listed in docs/INDEX.md",
		});
	});

	test("reports only checkpoint-missing for a clean workspace with an action trigger", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/MEMORY.md": "[Note](memories/note.md)",
			"root/.shepherd/memories/note.md": MEMORY,
			"root/.shepherd/docs/INDEX.md":
				"[Guide](guide.md) before deploying, read this",
			"root/.shepherd/docs/guide.md": "Guide",
		});

		expect(
			checkWorkspace(workspace, tree, config(), TODAY).map(({ code }) => code),
		).toEqual(["checkpoint-missing"]);
	});
});

function checkpointFiles(
	baseline: string | null = null,
): Record<string, string> {
	return {
		"root/.shepherd/checkpoint.json": JSON.stringify({
			schema: 1,
			revision: 1,
			written: TODAY.toISOString(),
			snapshot: "checkpoints/1-CURRENT.md",
			journal: { from: null, to: null, count: 0 },
			files: Object.fromEntries(
				FIXED_PATHS.map((path) => [
					path,
					path === "CURRENT.md" && baseline !== null
						? contentHash(baseline)
						: null,
				]),
			),
			evidence: {},
		}),
		...(baseline === null
			? {}
			: { "root/.shepherd/checkpoints/1-CURRENT.md": baseline }),
	};
}

describe("staged workspace findings", () => {
	test("checkpoint-missing supplies reconciliation steps only when absent", () => {
		for (const present of [false, true]) {
			const { workspace, tree } = fixture(present ? checkpointFiles() : {});
			const matches = checkWorkspace(workspace, tree, config(), TODAY).filter(
				({ code }) => code === "checkpoint-missing",
			);
			expect(matches).toHaveLength(present ? 0 : 1);
			if (!present)
				expect(matches[0]).toEqual({
					level: "info",
					code: "checkpoint-missing",
					file: "checkpoint.json",
					message:
						"run `shepherd tool start`, reconcile, then `shepherd tool checkpoint`",
				});
		}
	});

	test("checkpoint-invalid reports bad JSON and missing or mismatched snapshots", () => {
		for (const mode of ["json", "missing", "mismatch", "valid"]) {
			const files = checkpointFiles("Keep this warning");
			if (mode === "json") files["root/.shepherd/checkpoint.json"] = "{";
			if (mode === "missing")
				delete files["root/.shepherd/checkpoints/1-CURRENT.md"];
			if (mode === "mismatch")
				files["root/.shepherd/checkpoints/1-CURRENT.md"] = "Other";
			const { workspace, tree } = fixture(files);
			const matches = checkWorkspace(workspace, tree, config(), TODAY).filter(
				({ code }) => code === "checkpoint-invalid",
			);
			expect(matches).toHaveLength(mode === "valid" ? 0 : 1);
			if (mode !== "valid")
				expect(matches[0]).toMatchObject({
					level: "error",
					file: "checkpoint.json",
				});
			if (mode === "missing" || mode === "mismatch")
				expect(matches[0]?.message).toBe("snapshot missing or does not match");
		}
	});

	test("lock-stale distinguishes both locks and ignores live owners", () => {
		for (const which of ["state", "unlock"]) {
			for (const mode of ["dead", "live", "malformed", "missing"]) {
				const { workspace, tree, root } = fixture();
				const path = join(workspace.state, `.${which}.lock`);
				mkdirSync(path);
				if (mode !== "missing")
					writeFileSync(
						join(path, "owner"),
						mode === "malformed"
							? "bad"
							: JSON.stringify({ pid: 42, started: TODAY.toISOString() }),
					);
				const env = fakeToolEnv({
					home: root,
					alivePids: mode === "live" ? [42] : [],
				});
				const matches = checkWorkspace(
					workspace,
					tree,
					config(),
					TODAY,
					root,
					env,
				).filter(({ code }) => code === "lock-stale");
				expect(matches).toHaveLength(mode === "live" ? 0 : 1);
				if (mode !== "live") {
					expect(matches[0]).toMatchObject({
						level: "error",
						file: `.${which}.lock`,
					});
					expect(matches[0]?.message).toContain(
						which === "state"
							? "run `shepherd tool unlock` when no Shepherd of this workspace is live"
							: `rm -r ${path}`,
					);
				}
			}
		}
	});

	test("lock-stale default probe recognizes the current process", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/.state.lock/owner": JSON.stringify({
				pid: process.pid,
				started: TODAY.toISOString(),
			}),
		});
		expect(
			checkWorkspace(workspace, tree, config(), TODAY).some(
				({ code }) => code === "lock-stale",
			),
		).toBeFalse();
	});

	test("current-older-than-journal requires over fifteen minutes and no checkpoint", () => {
		for (const [time, present, expected] of [
			["10:16", false, true],
			["10:15", false, false],
			["10:16", true, false],
		] as const) {
			const { workspace, tree } = fixture({
				"root/.shepherd/CURRENT.md": "# Current\nUpdated: 2026-10-05 10:00",
				"root/.shepherd/journal.md": `## 2026-10-05\n- ${time} Change\n- Untimed tail`,
				...(present ? checkpointFiles() : {}),
			});
			const matches = checkWorkspace(workspace, tree, config(), TODAY).filter(
				({ code }) => code === "current-older-than-journal",
			);
			expect(matches).toHaveLength(expected ? 1 : 0);
			if (expected) {
				expect(matches[0]).toMatchObject({
					level: "warn",
					file: "CURRENT.md",
					line: 2,
				});
				expect(matches[0]?.message).toContain("2026-10-05 10:00");
				expect(matches[0]?.message).toContain(`2026-10-05 ${time}`);
			}
		}
	});

	test("current-line-dropped reports baseline lines and nearest preservation text only with a baseline", () => {
		const baseline =
			"# Current\nUpdated: 2026-10-05\n- Never deploy without checking the database migration first";
		for (const present of [true, false]) {
			const { workspace, tree } = fixture({
				...(present ? checkpointFiles(baseline) : {}),
				"root/.shepherd/docs/guide.md":
					"Never deploy without checking the database migration carefully",
			});
			const matches = checkWorkspace(workspace, tree, config(), TODAY).filter(
				({ code }) => code === "current-line-dropped",
			);
			expect(matches).toHaveLength(present ? 1 : 0);
			if (present) {
				expect(matches[0]).toMatchObject({
					level: "warn",
					file: "CURRENT.md",
					line: 3,
				});
				expect(matches[0]?.message).toContain(
					"Never deploy without checking the database migration first",
				);
				expect(matches[0]?.message).toContain("nearest: docs/guide.md:1");
			}
		}
	});

	test("doc-trigger-missing flags topic-only links and ignores trigger words in link labels and fences", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/docs/INDEX.md":
				"[Before](guide.md) deployment topic\n[Guide](guide.md) before deploying, read this\n[Guide](guide.md) BEFORE deploying\n[Guide](guide.md) beforehand\n```\n[Guide](guide.md) topic\n```",
			"root/.shepherd/docs/guide.md": "Guide",
		});
		expect(
			checkWorkspace(workspace, tree, config(), TODAY)
				.filter(({ code }) => code === "doc-trigger-missing")
				.map(({ level, file, line }) => ({ level, file, line })),
		).toEqual([
			{ level: "warn", file: "docs/INDEX.md", line: 1 },
			{ level: "warn", file: "docs/INDEX.md", line: 4 },
		]);
	});

	test("current-over-mark uses the diet wording only above 1,500 words", () => {
		for (const count of [1_000, 1_500, 1_501]) {
			const { workspace, tree } = fixture({
				"root/.shepherd/CURRENT.md": Array(count).fill("word").join(" "),
			});
			const matches = checkWorkspace(workspace, tree, config(), TODAY).filter(
				({ code }) => code === "current-over-mark",
			);
			expect(matches).toHaveLength(count === 1_501 ? 1 : 0);
			if (count === 1_501) {
				expect(matches[0]).toMatchObject({ level: "info", file: "CURRENT.md" });
				expect(matches[0]?.message).toContain(
					"standing how-tos go to a doc with an action-named index line; standing values to the charter, rules to a module; keep what is costly on first misuse",
				);
			}
		}
	});
});

describe("T9 fix round 1", () => {
	test("files at either lock path are malformed stale locks and do not abort checking", () => {
		for (const which of ["state", "unlock"] as const) {
			const { workspace, tree, root } = fixture({
				[`root/.shepherd/.${which}.lock`]: "malformed lock",
			});
			const env = fakeToolEnv({ home: root });
			expect(lockStatus(workspace.state, env, which)).toEqual({
				status: "stale",
			});
			const findings = checkWorkspace(
				workspace,
				tree,
				config(),
				TODAY,
				root,
				env,
			);
			expect(finding(findings, "lock-stale")).toMatchObject({
				level: "error",
				file: `.${which}.lock`,
			});
			expect(finding(findings, "checkpoint-missing")).toMatchObject({
				level: "info",
			});
		}
	});

	test("a writer rejects a file lock with the stale message and unlock clears the file", async () => {
		const { workspace, root } = fixture({
			"root/.shepherd/.state.lock": "malformed lock",
		});
		const env = fakeToolEnv({ home: root });
		const action = withStateLock(workspace.state, env, () => {
			throw new Error("writer must not run");
		});
		await expect(action).rejects.toBeInstanceOf(LockError);
		await expect(action).rejects.toThrow("stale lock");
		expect(await unlockState(workspace.state, env)).toMatchObject({
			code: 0,
			outcome: "cleared",
			text: "cleared stale lock left by pid unknown",
		});
		expect(existsSync(join(workspace.state, ".state.lock"))).toBeFalse();
		expect(existsSync(join(workspace.state, ".unlock.lock"))).toBeFalse();
	});

	test("a file unlock lock returns the stale-unlock recovery message", async () => {
		const { workspace, root } = fixture({
			"root/.shepherd/.unlock.lock": "malformed lock",
		});
		const result = await unlockState(
			workspace.state,
			fakeToolEnv({ home: root }),
		);
		expect(result).toMatchObject({ code: 1, outcome: "stale-unlock" });
		expect(result.text).toContain(
			`rm -r ${join(workspace.state, ".unlock.lock")}`,
		);
	});

	test("lock probe exceptions become findings and checking continues for both locks", () => {
		const owner = JSON.stringify({ pid: 42, started: TODAY.toISOString() });
		const { workspace, tree, root } = fixture({
			"root/.shepherd/.state.lock/owner": owner,
			"root/.shepherd/.unlock.lock/owner": owner,
		});
		const env = fakeToolEnv({ home: root });
		env.pidAlive = () => {
			throw new Error("probe failed");
		};
		const findings = checkWorkspace(
			workspace,
			tree,
			config(),
			TODAY,
			root,
			env,
		);
		const locks = findings.filter(({ code }) => code === "lock-stale");
		expect(locks.map(({ file }) => file)).toEqual([
			".state.lock",
			".unlock.lock",
		]);
		for (const lock of locks)
			expect(lock.message).toContain("could not inspect lock: probe failed");
		expect(finding(findings, "checkpoint-missing")).toMatchObject({
			level: "info",
		});
	});

	test("a lock that never settles is its own warning, with no removal instruction", () => {
		const owner = JSON.stringify({ pid: 42, started: TODAY.toISOString() });
		const { workspace, tree, root } = fixture({
			"root/.shepherd/.state.lock/owner": owner,
			"root/.shepherd/.unlock.lock/owner": owner,
		});
		// Every lock descriptor's fstat reports the directory gone, as macOS
		// does while another process removes it, so no read ever settles.
		const realOpen = lockFs.openDirectory;
		const opened = new Set<number>();
		lockFs.openDirectory = (path) => {
			const fd = realOpen(path);
			opened.add(fd);
			return fd;
		};
		const realFstat = fs.fstatSync;
		const fstat = spyOn(fs, "fstatSync").mockImplementation(((
			fd: number,
			...rest: unknown[]
		) => {
			if (opened.delete(fd))
				throw Object.assign(
					new Error("ENOENT: no such file or directory, fstat"),
					{ code: "ENOENT", errno: -2, syscall: "fstat" },
				);
			return (realFstat as (...args: unknown[]) => unknown)(fd, ...rest);
		}) as typeof fs.fstatSync);
		let findings: Finding[];
		try {
			findings = checkWorkspace(
				workspace,
				tree,
				config(),
				TODAY,
				root,
				fakeToolEnv({ home: root }),
			);
		} finally {
			fstat.mockRestore();
			lockFs.openDirectory = realOpen;
		}
		expect(findings.filter(({ code }) => code === "lock-stale")).toEqual([]);
		const locks = findings.filter(({ code }) => code === "lock-unsettled");
		expect(locks.map(({ file, level }) => [file, level])).toEqual([
			[".state.lock", "warn"],
			[".unlock.lock", "warn"],
		]);
		for (const lock of locks) {
			expect(lock.message).toMatch(
				/^lock `\.shepherd\/\.(state|unlock)\.lock` changed on each of 1000 reads; last: ENOENT/,
			);
			expect(lock.message).not.toContain("rm -r");
			expect(lock.message).not.toContain("shepherd tool unlock");
		}
	});

	test("doc triggers recognize defined reference links and exclude inline code spans", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/docs/INDEX.md": [
				"[Guide][guide] deployment topic",
				"[Guide][guide] before deploying, read this",
				"[Guide] deployment topic",
				"[Guide] when deploying, read this",
				"[Guide][] deployment topic",
				"[Unknown] deployment topic",
				"`[Guide](guide.md)` deployment topic",
				"``[Guide][guide] `example` `` deployment topic",
				"[Guide](guide.md) `before` deployment topic",
				"`[Code](guide.md)` [Guide](guide.md) before deploying",
				"[guide]: guide.md",
				"```",
				"[Unknown]: guide.md",
				"```",
				"`[Other]: guide.md`",
				"[Other] deployment topic",
			].join("\n"),
			"root/.shepherd/docs/guide.md": "Guide",
		});
		expect(
			checkWorkspace(workspace, tree, config(), TODAY)
				.filter(({ code }) => code === "doc-trigger-missing")
				.map(({ line }) => line),
		).toEqual([1, 3, 5, 9]);
	});
});

test("check reports lost evidence and its carried CURRENT text", () => {
	const warning = "Warning: never paste the deploy key into a brief.";
	const current = "# Current\n";
	const { workspace, tree } = fixture({
		"root/.shepherd/CURRENT.md": current,
		"root/.shepherd/checkpoints/CURRENT.r2": current,
		"root/.shepherd/memories/backup.md": "",
		"root/.shepherd/checkpoint.json": JSON.stringify({
			schema: 1,
			revision: 2,
			written: "now",
			snapshot: "checkpoints/CURRENT.r2",
			journal: { from: null, to: null, count: 0 },
			files: Object.fromEntries(
				FIXED_PATHS.map((path) => [
					path,
					path === "CURRENT.md" ? contentHash(current) : null,
				]),
			),
			evidence: { "memories/backup.md": contentHash(warning) },
			evidenceLines: { "memories/backup.md": [warning] },
		}),
	});
	const findings = checkWorkspace(workspace, tree, config(), TODAY);
	expect(finding(findings, "evidence-lost")).toMatchObject({
		level: "warn",
		file: "memories/backup.md",
		message:
			"memories/backup.md held the copy of a dropped CURRENT line; check the copy is still there",
	});
	expect(finding(findings, "current-line-dropped").message).toContain(warning);
});

describe("finding shape across the check family", () => {
	test("keeps key order and omits line only where none is given", () => {
		const { workspace, tree } = fixture({
			"root/.shepherd/CURRENT.md":
				"Updated: 2026-10-05\nCurrent work\n\n## Items\n- **NEXT** keep going, see [x](missing.md)\n",
			"root/.shepherd/work/todo/loose/notes.md": "notes\n",
		});
		const findings = checkWorkspace(
			workspace,
			tree,
			config({
				problems: [
					{
						file: join(workspace.state, "config.json"),
						key: "marks.extra",
						problem: "unknown key",
					},
				],
			}),
			TODAY,
		);
		const shape = (code: string) => JSON.stringify(finding(findings, code));

		expect(shape("config-invalid")).toBe(
			'{"level":"error","code":"config-invalid","file":"config.json","message":"marks.extra: unknown key"}',
		);
		expect(shape("item-no-status")).toBe(
			'{"level":"warn","code":"item-no-status","file":"work/todo/loose","message":"work item has no STATUS.md"}',
		);
		expect(shape("link-broken")).toBe(
			'{"level":"error","code":"link-broken","file":"CURRENT.md","line":5,"message":"link to missing.md does not resolve"}',
		);
	});
});

const DECISION_TAIL = "; core, Work tracking; shepherd tool guide decisions";
function decisionCheck(body: string, today = TODAY) {
	const setup = fixture({
		"root/.shepherd/CURRENT.md": `Updated: 2026-10-05\n\n## Items\n${body}\n`,
	});
	const findings = checkWorkspace(setup.workspace, setup.tree, config(), today);
	return {
		...setup,
		findings,
		decisions: findings.filter(
			({ code }) =>
				code.startsWith("ask-") ||
				code === "entry-field-invalid" ||
				code === "current-fence-unclosed",
		),
	};
}
function ask(fields: string) {
	return `- **ASK** choose a layout: compact or detailed\n${fields}`;
}

describe("open decision checks", () => {
	// Without a valid since, an ASK gets no other ask finding; independent grammar problems still warn.
	test("an undated ASK warns once while NEXT and WAITING fields are ignored", () => {
		const { decisions } = decisionCheck(
			"- **ASK** choose\n- **NEXT** work\n- **WAITING** on a delivery\n  since: invalid; default: invalid",
		);
		expect(decisions).toEqual([
			{
				level: "warn",
				code: "ask-no-since",
				file: "CURRENT.md",
				line: 4,
				message:
					"ASK entry has no `since: YYYY-MM-DD`: its age cannot be checked" +
					DECISION_TAIL,
			},
		]);
	});
	test("invalid since preserves grammar warnings independently of ask-no-since", () => {
		const { decisions } = decisionCheck(
			ask("  since: 2026-13-40; asked: no date\n  default: invalid"),
		);
		expect(
			decisions
				.filter(({ code }) => code.startsWith("ask-"))
				.map(({ code }) => code),
		).toEqual(["ask-no-since"]);
		expect(
			decisions.filter(({ code }) => code === "entry-field-invalid"),
		).toHaveLength(3);
	});
	// An ASK older than three days without a dated default, deferral or park warns.
	test("the fixed window is silent at three days and warns at four", () => {
		expect(decisionCheck(ask("  since: 2026-10-02")).decisions).toEqual([]);
		expect(decisionCheck(ask("  since: 2026-10-01")).decisions).toEqual([
			{
				level: "warn",
				code: "ask-no-default",
				file: "CURRENT.md",
				line: 4,
				message:
					"open since 2026-10-01, 4 days ago, past the 3-day window, with no dated default and no park" +
					DECISION_TAIL,
			},
		]);
		expect(decisionCheck(ask("  since: 2026-10-05")).decisions).toEqual([]);
	});
	// No configuration changes the three day window.
	test("windows.askDays remains an unknown configuration key and cannot move the edge", () => {
		const { root, workspace, tree } = fixture({
			"root/.shepherd/config.json": JSON.stringify({
				windows: { askDays: 100 },
			}),
			"root/.shepherd/CURRENT.md": `Updated: 2026-10-05\n\n## Items\n${ask("  since: 2026-10-01")}`,
		});
		const settings = loadConfig({
			home: join(root, "home"),
			env: {},
			workspaceChain: [root],
		});
		expect(settings.problems).toContainEqual(
			expect.objectContaining({
				key: "windows.askDays",
				problem: "unknown key",
			}),
		);
		expect(
			checkWorkspace(workspace, tree, settings, TODAY).map(({ code }) => code),
		).toContain("ask-no-default");
	});
	// default: none does not count as a default.
	test("none still warns and uses the none wording", () => {
		const { decisions } = decisionCheck(
			ask("  since: 2026-10-01\n  default: none: needs judgment"),
		);
		expect(decisions).toHaveLength(1);
		expect(decisions[0]?.message).toBe(
			"open since 2026-10-01, 4 days ago, past the 3-day window, default none and no park" +
				DECISION_TAIL,
		);
	});
	// A deferral is silent through its date and judged as none from the day after.
	test("a user deferral includes its date", () => {
		const body = ask(
			"  since: 2026-09-01\n  default: none until 2026-10-05: after the meeting",
		);
		expect(decisionCheck(body, new Date(2026, 9, 4)).decisions).toEqual([]);
		expect(decisionCheck(body, TODAY).decisions).toEqual([]);
		const decisions = decisionCheck(body, new Date(2026, 9, 6)).decisions;
		expect(decisions.map(({ code }) => code)).toEqual(["ask-no-default"]);
		expect(decisions[0]?.message).toContain("default none and no park");
	});
	// A park counts only with a parked date and two asked dates.
	test("parking needs two recorded asks, including two on one day", () => {
		const fields =
			"  since: 2026-10-01; asked: 2026-10-01\n  default: none: needs judgment\n  parked: 2026-10-02";
		const { decisions } = decisionCheck(ask(fields));
		expect(decisions.map(({ code }) => code)).toEqual(["ask-no-default"]);
		expect(decisions[0]?.message).toContain(
			"parked 2026-10-02 with fewer than two asks recorded",
		);
		expect(
			decisionCheck(
				ask(
					fields.replace("asked: 2026-10-01", "asked: 2026-10-01, 2026-10-01"),
				),
			).decisions,
		).toEqual([]);
	});
	// A dated default today or earlier is due; tomorrow is silent whatever the age.
	test("dated defaults use today, singular and plural ages without a second age warning", () => {
		for (const [date, age] of [
			["2026-10-05", "today"],
			["2026-10-04", "1 day ago"],
			["2026-10-03", "2 days ago"],
		]) {
			expect(
				decisionCheck(
					ask(`  since: 2026-09-01\n  default: ${date} keep the draft`),
				).decisions,
			).toEqual([
				{
					level: "warn",
					code: "ask-default-due",
					file: "CURRENT.md",
					line: 4,
					message: `default dated ${date} is due (${age})${DECISION_TAIL}`,
				},
			]);
		}
		expect(
			decisionCheck(
				ask("  since: 2026-09-01\n  default: 2026-10-06 keep the draft"),
			).decisions,
		).toEqual([]);
	});
	// A park made on the day of the second ask, both asks today, is silent and valid.
	test("asks and a park dated today are silent with no problem", () => {
		expect(
			decisionCheck(
				ask(
					"  since: 2026-10-05; asked: 2026-10-05, 2026-10-05\n  default: none: x\n  parked: 2026-10-05",
				),
			).decisions,
		).toEqual([]);
	});
	// The common case: a default due a day after the ask, well inside the window.
	test("a default due today on a young entry is ask-default-due only", () => {
		expect(
			decisionCheck(
				ask("  since: 2026-10-04\n  default: 2026-10-05 keep the draft"),
			).decisions,
		).toEqual([
			{
				level: "warn",
				code: "ask-default-due",
				file: "CURRENT.md",
				line: 4,
				message: `default dated 2026-10-05 is due (today)${DECISION_TAIL}`,
			},
		]);
	});
	// Every malformed field is entry-field-invalid on the entry's first line.
	test("field problems warn without judging stops or other status words", () => {
		const { decisions } = decisionCheck(
			ask(
				"  since: 2026-10-03; asked: no date\n  default: invalid\n  stops: anything",
			),
		);
		expect(decisions.map(({ code }) => code)).toEqual([
			"entry-field-invalid",
			"entry-field-invalid",
		]);
		for (const finding of decisions)
			expect(finding).toMatchObject({
				level: "warn",
				file: "CURRENT.md",
				line: 4,
				message: expect.stringContaining(DECISION_TAIL),
			});
	});
	// An unreadable CURRENT is reported rather than passed as clean.
	test("an unclosed fence reports the parser reason and line with no entry findings", () => {
		const { decisions } = decisionCheck("```\n- **ASK** choose");
		expect(decisions).toEqual([
			{
				level: "warn",
				code: "current-fence-unclosed",
				file: "CURRENT.md",
				line: 4,
				message: `fence opened at line 4 is never closed; close or remove it${DECISION_TAIL}`,
			},
		]);
	});
	test("off shape entries get only the existing off-shape finding", () => {
		const { findings, decisions } = decisionCheck("- **ASK choice** choose");
		expect(decisions).toEqual([]);
		expect(findings.map(({ code }) => code)).toContain(
			"status-entry-off-shape",
		);
	});
	// New warning findings preserve exit code zero and never tell the reader to act.
	test("check prints each new warning with the rule tail and leaves exit zero", async () => {
		const examples = [
			{ body: "- **ASK** choose", codes: ["ask-no-since"] },
			{
				body: ask("  since: 2026-13-40; asked: invalid"),
				codes: ["entry-field-invalid", "entry-field-invalid", "ask-no-since"],
			},
			{ body: ask("  since: 2026-10-01"), codes: ["ask-no-default"] },
			{
				body: ask("  since: 2026-09-01\n  default: 2026-10-04 keep the draft"),
				codes: ["ask-default-due"],
			},
			{ body: "```\n- **ASK** choose", codes: ["current-fence-unclosed"] },
		];
		for (const { body, codes } of examples) {
			const { root } = decisionCheck(body);
			const env = fakeToolEnv({ cwd: root, home: join(root, "home") });
			const human = await runTool(["check"], {}, env);
			const json = await runTool(["check"], { json: true }, env);
			expect(human.code).toBe(0);
			expect(json.code).toBe(0);
			const report = JSON.parse(json.text);
			const newFindings: Finding[] = report.workspaces
				.flatMap((workspace: { findings: Finding[] }) => workspace.findings)
				.filter(
					({ code }: Finding) =>
						code.startsWith("ask-") ||
						code === "entry-field-invalid" ||
						code === "current-fence-unclosed",
				);
			expect(newFindings.map(({ code }) => code)).toEqual(codes);
			for (const finding of newFindings) {
				expect(finding.message).toEndWith(DECISION_TAIL);
				expect(human.text).toContain(
					`  WARN  CURRENT.md:4  ${finding.message}`,
				);
			}
		}
	});
});

const DUE_CODES = new Set([
	"scheduled-no-date",
	"scheduled-due",
	"promise-due",
	"entry-field-invalid",
	"current-fence-unclosed",
]);
function dueCheck(promises: string, items: string, today = TODAY) {
	const setup = fixture({
		"root/.shepherd/CURRENT.md": `Updated: 2026-10-05\n\n## Promises\n${promises}\n\n## Items\n${items}\n`,
	});
	const findings = checkWorkspace(setup.workspace, setup.tree, config(), today);
	return {
		...setup,
		findings,
		due: findings.filter(
			({ code }) => DUE_CODES.has(code) || code.startsWith("ask-"),
		),
	};
}

describe("scheduled and promise checks", () => {
	// A SCHEDULED entry without a valid `due:` is `scheduled-no-date`; an invalid one is also `entry-field-invalid`.
	test("a SCHEDULED entry without a valid due warns while other words are ignored", () => {
		const { due } = dueCheck(
			"",
			"- **SCHEDULED** renew the sample domain\n- **SCHEDULED** send the reminder; due: 2026-02-30\n- **NEXT** work; due: 2026-10-01\n- **WAITING** on a delivery; due: 2026-10-01",
		);
		expect(due).toEqual([
			{
				level: "warn",
				code: "scheduled-no-date",
				file: "CURRENT.md",
				line: 7,
				message:
					"SCHEDULED entry has no `due: YYYY-MM-DD`: its date cannot be checked" +
					DECISION_TAIL,
			},
			{
				level: "warn",
				code: "entry-field-invalid",
				file: "CURRENT.md",
				line: 8,
				message: `\`due: 2026-02-30\` is not a date${DECISION_TAIL}`,
			},
			{
				level: "warn",
				code: "scheduled-no-date",
				file: "CURRENT.md",
				line: 8,
				message:
					"SCHEDULED entry has no `due: YYYY-MM-DD`: its date cannot be checked" +
					DECISION_TAIL,
			},
		]);
	});
	// A SCHEDULED entry with `due:` today or earlier is `scheduled-due`; tomorrow is silent.
	test("a SCHEDULED due today or two days ago warns and tomorrow is silent", () => {
		const { due } = dueCheck(
			"",
			"- **SCHEDULED** renew the sample domain; due: 2026-10-03\n- **SCHEDULED** send the reminder\n  due: 2026-10-05\n- **SCHEDULED** file the return; due: 2026-10-06",
		);
		expect(due).toEqual([
			{
				level: "warn",
				code: "scheduled-due",
				file: "CURRENT.md",
				line: 7,
				message: `due 2026-10-03 (2 days ago)${DECISION_TAIL}`,
			},
			{
				level: "warn",
				code: "scheduled-due",
				file: "CURRENT.md",
				line: 8,
				message: `due 2026-10-05 (today)${DECISION_TAIL}`,
			},
		]);
	});
	// A promise with `due:` today or earlier is `promise-due`; tomorrow and no `due:` are silent.
	test("a promise due today warns at its first line and others are silent", () => {
		const { due } = dueCheck(
			"- 2026-10-01 to the user: say when the import finishes\n- 2026-10-01 to the bookkeeper: send the totals\n  due: 2026-10-05\n- 2026-10-01 to the user: the summary; due: 2026-10-06",
			"- **NEXT** work",
		);
		expect(due).toEqual([
			{
				level: "warn",
				code: "promise-due",
				file: "CURRENT.md",
				line: 5,
				message: `promise due 2026-10-05 (today)${DECISION_TAIL}`,
			},
		]);
	});
	// Only `due:` is read on a promise or a SCHEDULED entry; `due:` on an ASK is still judged as a date.
	test("other labels on a promise or SCHEDULED entry are not judged, and an invalid due is reported", () => {
		const { due } = dueCheck(
			"- 2026-10-01 to the user: x; due: 2026-13-40; since: never",
			"- **SCHEDULED** renew; due: 2026-10-09; since: never; default: someday\n- **ASK** choose; since: 2026-10-04; due: 2026-10-01; default: 2026-10-06 keep\n- **ASK** pick; since: 2026-10-04; due: 2026-02-30; default: 2026-10-06 keep",
		);
		expect(due.map(({ code, line, message }) => [code, line, message])).toEqual(
			[
				[
					"entry-field-invalid",
					4,
					`\`due: 2026-13-40\` is not a date${DECISION_TAIL}`,
				],
				[
					"entry-field-invalid",
					9,
					`\`due: 2026-02-30\` is not a date${DECISION_TAIL}`,
				],
			],
		);
	});
	// A CURRENT whose entries cannot be read gives `current-fence-unclosed` and none of the new findings.
	test("an unclosed fence hides every scheduled and promise finding", () => {
		const { due } = dueCheck(
			"- 2026-10-01 to the user: x; due: 2026-10-01",
			"- **SCHEDULED** renew\n- **SCHEDULED** send; due: 2026-10-01\n```\n",
		);
		expect(due.map(({ code }) => code)).toEqual(["current-fence-unclosed"]);
	});
	// None of these findings changes an exit code, and every message ends with the fixed tail.
	test("check prints each scheduled and promise warning with the tail and leaves exit zero", async () => {
		const examples = [
			{
				promises: "",
				items: "- **SCHEDULED** renew",
				codes: ["scheduled-no-date"],
			},
			{
				promises: "",
				items: "- **SCHEDULED** renew; due: 2026-10-04",
				codes: ["scheduled-due"],
			},
			{
				promises: "- 2026-10-01 to the user: x; due: 2026-10-05",
				items: "- **NEXT** work",
				codes: ["promise-due"],
			},
		];
		for (const { promises, items, codes } of examples) {
			const { root } = dueCheck(promises, items);
			const env = fakeToolEnv({ cwd: root, home: join(root, "home") });
			const human = await runTool(["check"], { today: "2026-10-05" }, env);
			const json = await runTool(
				["check"],
				{ json: true, today: "2026-10-05" },
				env,
			);
			expect(human.code).toBe(0);
			expect(json.code).toBe(0);
			const found: Finding[] = JSON.parse(json.text)
				.workspaces.flatMap(
					(workspace: { findings: Finding[] }) => workspace.findings,
				)
				.filter(({ code }: Finding) => DUE_CODES.has(code));
			expect(found.map(({ code }) => code)).toEqual(codes);
			for (const finding of found) {
				expect(finding.message).toEndWith(DECISION_TAIL);
				expect(human.text).toContain(
					`  WARN  CURRENT.md:${finding.line}  ${finding.message}`,
				);
			}
		}
	});
});

describe("fix round checks", () => {
	// D08: a WAITING entry's fields never make a default or a park in Due.
	test("Due takes no default or park from a WAITING entry", () => {
		expect(
			dueWork(
				"## Items\n- **WAITING** on the vendor\n  since: 2026-10-01; asked: 2026-10-01, 2026-10-02\n  default: 2026-10-03 chase them\n  parked: 2026-10-02\n",
				TODAY,
			),
		).toEqual({
			scheduled: [],
			defaults: [],
			promises: [],
			promisesOpen: [],
			parked: [],
		});
	});
	// Q05: a default's text is whole, however long.
	test("Due keeps a long default's text whole", () => {
		expect(
			dueWork(
				"## Items\n- **ASK** which bundle goes to the bookkeeper\n  since: 2026-10-01; asked: 2026-10-01\n  default: 2026-10-04 send the client's corrected totals, the receipts for March and April, the bank statement for the quarter, and a short note on the two refunds that are still open with the provider\n",
				TODAY,
			).defaults,
		).toEqual([
			{
				line: 2,
				date: "2026-10-04",
				age: 1,
				text: "which bundle goes to the bookkeeper -> send the client's corrected totals, the receipts for March and April, the bank statement for the quarter, and a short note on the two refunds that are still open with the provider",
			},
		]);
	});
	// C04 and C05: a one day old promise and SCHEDULED entry say `1 day ago`.
	test("a promise and a SCHEDULED entry due yesterday say 1 day ago", () => {
		const setup = fixture({
			"root/.shepherd/CURRENT.md":
				"Updated: 2026-10-05\n\n## Promises\n- 2026-10-01 to the user: x; due: 2026-10-04\n\n## Items\n- **SCHEDULED** renew; due: 2026-10-04\n",
		});
		expect(
			checkWorkspace(setup.workspace, setup.tree, config(), TODAY)
				.filter(
					({ code }) => code === "promise-due" || code === "scheduled-due",
				)
				.map(({ code, line, message }) => [code, line, message]),
		).toEqual([
			["promise-due", 4, `promise due 2026-10-04 (1 day ago)${DECISION_TAIL}`],
			["scheduled-due", 7, `due 2026-10-04 (1 day ago)${DECISION_TAIL}`],
		]);
	});

	// `check --status --today` judges a park on the selected day, not the clock's.
	test("check --status --today marks no park dated after that day", async () => {
		const { root } = fixture({
			"root/.shepherd/CURRENT.md":
				"Updated: 2026-10-05\n\n## Items\n- **ASK** q\n  since: 2026-10-01; asked: 2026-10-01, 2026-10-02\n  parked: 2026-10-05\n",
		});
		const env = fakeToolEnv({ cwd: root, home: join(root, "home") });
		const before = await runTool(
			["check"],
			{ status: true, today: "2026-10-04" },
			env,
		);
		const on = await runTool(
			["check"],
			{ status: true, today: "2026-10-05" },
			env,
		);
		expect(before.code).toBe(0);
		expect(before.text).toContain("  ASK       q\n");
		expect(before.text).not.toContain("(parked");
		expect(on.text).toContain("  ASK       (parked 2026-10-05) q\n");
	});

	// The unread date is reported at the promise's line; the field stays the promise's date.
	test("an unread due date beside a valid due field warns", () => {
		const text =
			"Updated: 2026-10-05\n\n## Promises\n- send totals, due: 2026-10-05; due: 2026-10-06\n\n## Items\n- **NEXT** work\n";
		const setup = fixture({ "root/.shepherd/CURRENT.md": text });
		expect(
			checkWorkspace(setup.workspace, setup.tree, config(), TODAY)
				.filter(
					({ code }) =>
						code === "entry-field-invalid" || code === "promise-due",
				)
				.map(({ code, line, message }) => [code, line, message]),
		).toEqual([
			[
				"entry-field-invalid",
				4,
				`\`due: 2026-10-05\` is not at the start of a line or after a semicolon and is not read${DECISION_TAIL}`,
			],
		]);
		expect(dueWork(text, TODAY).promisesOpen).toEqual([4]);
	});

	// tool check names each field a code span hides, beside the entry's other findings.
	test("a field hidden by a code span is entry-field-invalid", () => {
		const { decisions } = decisionCheck(
			[
				"- **ASK** which branch ships: main or the release branch",
				"  since: 2026-10-03; asked: 2026-10-03",
				"  stops: the `deploy job",
				"  default: 2026-10-04 keep `main`",
				"- **ASK** which of `a or b goes out",
				"  since: 2026-10-03; asked: 2026-10-03",
				"  default: 2026-10-04 send `a`",
			].join("\n"),
		);
		const hidden = (label: string) =>
			`\`${label}:\` is inside a code span and is not read${DECISION_TAIL}`;
		expect(
			decisions.map(({ code, line, message }) => [code, line, message]),
		).toEqual([
			["entry-field-invalid", 4, hidden("default")],
			["entry-field-invalid", 8, hidden("since")],
			["entry-field-invalid", 8, hidden("default")],
			[
				"ask-no-since",
				8,
				`ASK entry has no \`since: YYYY-MM-DD\`: its age cannot be checked${DECISION_TAIL}`,
			],
		]);
	});

	// Each such promise warns at its line and is still counted open.
	test("a promise whose due date is not a field warns and stays open", () => {
		const promises = [
			"- 2026-09-26 to the client: send the audit, due: 2026-09-27",
			"- 2026-09-26 to the client: send the audit (due: 2026-09-27)",
			"- 2026-09-26 to the client: send the audit. Due: 2026-09-27",
		];
		const text = `Updated: 2026-10-05\n\n## Promises\n${promises.join("\n")}\n\n## Items\n- **NEXT** work\n`;
		const setup = fixture({ "root/.shepherd/CURRENT.md": text });
		const found = checkWorkspace(setup.workspace, setup.tree, config(), TODAY)
			.filter(
				({ code }) => code === "entry-field-invalid" || code === "promise-due",
			)
			.map(({ code, line, message }) => [code, line, message]);
		const message = `\`due: 2026-09-27\` is not at the start of a line or after a semicolon and is not read${DECISION_TAIL}`;
		expect(found).toEqual([
			["entry-field-invalid", 4, message],
			["entry-field-invalid", 5, message],
			["entry-field-invalid", 6, message],
		]);
		expect(dueWork(text, TODAY).promisesOpen).toEqual([4, 5, 6]);
	});

	// A Promises heading with anything after the word is read, so its due promise is not silent.
	test("a promise under `## Promises:` is due", () => {
		const setup = fixture({
			"root/.shepherd/CURRENT.md":
				"Updated: 2026-10-05\n\n## Promises:\n- 2026-09-26 to the client: send the audit; due: 2026-09-27\n\n## Items\n- **NEXT** work\n",
		});
		const found = checkWorkspace(setup.workspace, setup.tree, config(), TODAY)
			.filter(({ code }) => code === "promise-due")
			.map(({ line, message }) => [line, message]);
		expect(found).toEqual([
			[4, `promise due 2026-09-27 (8 days ago)${DECISION_TAIL}`],
		]);
	});
});

// `tool check` counts the opening for the caller's terminal host: on the
// TUI the header's seven word host line and the Herdr module are counted,
// so an opening fewer than seven words under its mark without the line is
// over it; outside both hosts the same mark is far off.
test("checkWorkspace on the TUI warns of an opening the host line carries past its mark", () => {
	const { tree, workspace } = fixture();
	const tui: Host = { kind: "tui", pane: "w3:p12", mismatch: false };
	const opening = (host: Host | undefined, mark: number) =>
		checkWorkspace(
			workspace,
			tree,
			config({ marks: { ...DEFAULT_MARKS, opening: mark } }),
			TODAY,
			undefined,
			undefined,
			host,
		)
			.filter(({ code }) => code === "opening-over-mark")
			.map(({ message }) => message);
	const opens = 4984;
	expect(opening(tui, opens - 3)).toEqual([
		expect.stringContaining(
			`a session opens with ${opens} words (prompt 4962, session-start files 22)`,
		),
	]);
	expect(opening(undefined, opens - 3)).toEqual([]);
});

// checkWorkspace checks the modules for the caller's host: the same pair of
// host gated modules both load on the TUI and neither loads outside both.
test("checkWorkspace resolves the modules for the caller's terminal host", () => {
	const gated = (name: string) =>
		`---\nname: x\ntype: domain\ndescription: ${name}\napplies-when:\n  host: tui\nbudget: 10\n---\n${name} body\n`;
	const { tree } = fixture({
		"root/.shepherd/integrations/x.md": gated("shared"),
		"root/w/.shepherd/charter.md": "A charter",
		"root/w/.shepherd/integrations/x.md": gated("local"),
	});
	const workspace = tree.workspaces.find((w) => w.name.endsWith("w"));
	if (!workspace) throw new Error("no child workspace");
	const duplicate = (host?: Host) =>
		checkWorkspace(workspace, tree, config(), TODAY, undefined, undefined, host)
			.filter(({ code }) => code === "module-duplicate")
			.map(({ message }) => message);
	expect(duplicate({ kind: "tui", pane: null, mismatch: false })).toEqual([
		"local x.md has the same name as the inherited module; both load; an explicit selection of this name would be ambiguous",
	]);
	expect(duplicate()).toEqual([
		"local x.md has the same name as the inherited module; neither body loaded",
	]);
});
