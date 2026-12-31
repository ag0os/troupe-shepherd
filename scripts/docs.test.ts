import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	CONTEXT_LIMITS,
	contextSettings,
} from "../lib/shepherd/context-limits";
import { PACKAGE_ROOT } from "./shepherd-definition";

// The documents AGENTS.md names as part of the contract, and SHEPHERD.md's
// context notices, say what the code does: STAMPS.md's marker rule, pin keys,
// digest framing and derivation command, SETUP.md's install commands and the
// proof's usage, and AGENTS.md's prerequisites for the checks and what CI
// runs. Editing one of these sentences alone fails here; change it with its
// test.

const doc = (name: string) =>
	readFileSync(join(PACKAGE_ROOT, "docs", name), "utf8").replace(/\s+/g, " ");
const agents = () =>
	readFileSync(join(PACKAGE_ROOT, "AGENTS.md"), "utf8").replace(/\s+/g, " ");
const normal = (text: string) => text.replace(/\s+/g, " ");

test("STAMPS.md states the marker rule, the pin's keys and the digest", () => {
	const stamps = doc("STAMPS.md");
	for (const sentence of [
		"It is the pin's full commit, unmarked, only when all three hold: `package.json` requests that commit from the pin's owner and repository; `bun.lock` names it (the same full commit under a Git resolution, or, under Bun's GitHub tarball resolution `github:<owner>/<repo>#<hex>`, the pin's owner and repository and a hex prefix of at least seven of the pin's commit); and the installed framework members hash to the pin's digest.",
		"Exactly these keys; a proof has exactly `date`, `bun`, `checks` (nonempty) and `evidence`.",
		"`digest` is the framework origin's own digest, the one the stamp's provenance records for `framework/troupe`: SHA-256, as `sha256:<hex>`, of `UTF8(\"troupe-agent-origin-v2\\0\")` followed by each selected member in unsigned UTF-8 path order, framed as a big-endian uint64 path length, the path bytes, one executable status byte (always 0, since the framework origin names no runtime tools), a big-endian uint64 content length and the raw content.",
		"bun scripts/pin-digest.ts <a clone holding the tag> <tag> --json",
	])
		expect(stamps).toContain(normal(sentence));
});

test("SETUP.md states the install commands and the proof's usage", () => {
	const setup = doc("SETUP.md");
	for (const sentence of [
		"run `bun install --frozen-lockfile`, then `bun run compile shepherd`.",
		"bun scripts/prove-installation.ts --commit <full commit> --parent <empty directory> --evidence <evidence directory> --avoid <root> [--avoid <root>]...",
	])
		expect(setup).toContain(normal(sentence));
});

// The section the hook's code and the launcher's lines point at.
test("SHEPHERD.md states the context notices' numbers, settings and limits", () => {
	const shepherd = doc("SHEPHERD.md");
	const { first, every, last, window } = CONTEXT_LIMITS;
	const { autoCompactWindow } = contextSettings("shepherd");
	for (const sentence of [
		`\`shepherd tool context-notice ${first} ${every} ${last} ${window}\``,
		"Each step is announced once, after a batch of tool calls or with the user's next message, and a resume announces the current step again.",
		"A subagent gets no notice.",
		"its last line says to hand off, or to carry on when the user typed `/compact`",
		"there is one notice, a last call 80K under that window.",
		`\`autoCompactWindow\` is ${autoCompactWindow}, which makes Claude Code compact at about 667K.`,
		"`precomputeCompactionEnabled` and `idleCompaction` are false",
		"`autoCompactEnabled` is true, so a Shepherd compacts even where the user's own settings turn compaction off. It is declared in `agents/shepherd.md`, so it is the one of these that Claude's print mode gets too.",
		"No variable, configuration key or flag changes the numbers.",
		"`--settings` after `--` replaces every setting Shepherd passes, since Claude Code reads only the last one: that session has no notices, no window and none of Shepherd's allow rules, and its header keeps the percentage.",
		"the command always exits 0 and prints nothing but its answer",
		"That guard hides stderr and the exit code, not what a program prints on stdout.",
		"Print mode, `-p` after `--`, Codex and Antigravity get no notices.",
		"A Claude Shepherd with [context notices](#context-notices) uses no Claude entry",
		"They still apply to Claude's print mode, to a Claude launch with `--settings` after `--`, and to the Model line of the other backends.",
		"a handoff at or past the ceiling, or after an automatic compaction, to the same harness and model runs on a standing word",
	])
		expect(shepherd).toContain(normal(sentence));
});

test("AGENTS.md states what the checks need and what CI runs", () => {
	const text = agents();
	expect(text).toContain(
		normal(
			"It needs Bun 1.2.22, Git and Python 3.10 or later on PATH (several eval tests run `python3`); zsh is optional, and without it the Python harness check expects one more skipped case (`evals/shepherd/harness.test.ts`).",
		),
	);
	expect(text).toContain(
		"the resolution guard (`bun --no-install scripts/resolution.ts`)",
	);
	const ci = readFileSync(
		join(PACKAGE_ROOT, ".github/workflows/ci.yml"),
		"utf8",
	);
	for (const command of [
		"bun install --frozen-lockfile",
		"bun --no-install scripts/resolution.ts",
		"bun run checks",
		"bun run compile shepherd",
		"bin/shepherd --version",
	])
		expect(ci).toContain(command);
});
