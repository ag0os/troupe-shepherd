import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { promptWords } from "./compose";
import type { Config } from "./config";
import type { Host } from "./host";
import { parseModule } from "./module-format";
import type { ToolEnv } from "./sessions";
import { collectStart, type StartWords } from "./start-collect";
import { mdFiles, read, words, wordsIn } from "./text";
import type { Workspace } from "./tree";

const WORDS_TO_TOKENS = 1.35;

export type ContextTiers = {
	name: string;
	loaded: number;
	start: number;
	startBreakdown: StartWords;
	journalMode: "boundary" | "fallback";
	opens: number;
	onDemand: number;
	cold: number;
	over: string[];
};

function readableWords(paths: readonly string[], modules = false): number {
	let count = 0;
	for (const path of paths) {
		try {
			if (existsSync(path))
				count += words(
					modules
						? (parseModule(read(path), basename(path)).body ?? "")
						: read(path),
				);
		} catch {
			// A readable fragment still contributes when another one is broken.
		}
	}
	return count;
}

function localIntegrationFiles(state: string): string[] {
	const dir = join(state, "integrations");
	if (!existsSync(dir)) return [];
	try {
		return readdirSync(dir)
			.filter((file) => file.endsWith(".md"))
			.sort()
			.map((file) => join(dir, file));
	} catch {
		return [];
	}
}

function linkedIntegrationTargets(state: string): string[] {
	const targets: string[] = [];
	for (const path of localIntegrationFiles(state)) {
		try {
			if (lstatSync(path).isSymbolicLink()) targets.push(realpathSync(path));
		} catch {
			// Broken links are diagnosed by the workspace check.
		}
	}
	return targets;
}

/**
 * Count the four context tiers for one workspace. `loaded` is the prompt a
 * launch on `host` composes: that host's modules and its header line;
 * outside both hosts when absent.
 */
export function contextTiers(
	workspace: Workspace,
	config: Config,
	onPromptError?: (message: string) => void,
	toolEnv?: ToolEnv,
	/** The day Due is counted for; the environment's clock when absent. */
	today?: Date,
	host?: Host,
): ContextTiers {
	const state = workspace.state;
	const journal = join(state, "journal.md");
	const journalText = existsSync(journal) ? read(journal) : "";
	const now = today ?? new Date();
	const env: ToolEnv = toolEnv ?? {
		cwd: workspace.dir,
		home: "",
		env: {},
		now,
		clock: () => now,
		pidAlive: () => false,
		runCommand: async () => {
			throw new Error("context does not run commands");
		},
	};
	const data = collectStart(
		workspace,
		env,
		config,
		undefined,
		today ?? env.now,
	);
	const startFiles = [
		"CURRENT.md",
		"pending.md",
		"MEMORY.md",
		"docs/INDEX.md",
	].map((file) => join(state, file));
	const start = data.words.start;
	const keptJournalWords = [...data.journal.entries, ...data.journal.orphans]
		.filter((entry) => entry.file === "journal.md")
		.reduce((count, entry) => count + words(entry.text), 0);
	const journalRest = Math.max(0, words(journalText) - keptJournalWords);
	const linkedTargets = new Set(linkedIntegrationTargets(state));
	const skip = [
		join(state, "archive"),
		join(state, "integrations"),
		join(state, "charter.md"),
		journal,
		...startFiles,
	];
	const onDemandFiles = mdFiles(state, skip).filter((path) => {
		try {
			return !linkedTargets.has(realpathSync(path));
		} catch {
			return true;
		}
	});
	const onDemand = wordsIn(onDemandFiles) + journalRest;
	const cold = wordsIn(mdFiles(join(state, "archive")));

	let loaded: number;
	try {
		loaded = promptWords(workspace.dir, undefined, host);
	} catch (error) {
		loaded =
			readableWords([join(state, "charter.md")]) +
			readableWords(localIntegrationFiles(state), true);
		onPromptError?.(
			error instanceof Error ? error.message : "could not compose prompt",
		);
	}

	const opens = loaded + start;
	const over: string[] = [];
	if (opens > config.marks.opening) {
		over.push(`opening > ${config.marks.opening}`);
	}
	if (readableWords([join(state, "charter.md")]) > config.marks.charter) {
		over.push(`charter > ${config.marks.charter}`);
	}
	if (readableWords([join(state, "CURRENT.md")]) > config.marks.current) {
		over.push(`CURRENT > ${config.marks.current}`);
	}

	return {
		name: workspace.name,
		loaded,
		start,
		startBreakdown: data.words,
		journalMode: data.journal.mode,
		opens,
		onDemand,
		cold,
		over,
	};
}

function compact(count: number): string {
	return count >= 1000 ? `${(count / 1000).toFixed(1)}k` : `${count}`;
}

function tokens(words: number): string {
	return `~${compact(Math.round(words * WORDS_TO_TOKENS))} tok`;
}

/** Render the human context table. */
export function renderContextTable(rows: readonly ContextTiers[]): string {
	const lines = [
		"Words per context tier (tokens are about words x 1.35):",
		"",
		`${"workspace".padEnd(14)}${"1 loaded".padStart(10)}${"2 at start".padStart(12)}${"= a session opens with".padStart(26)}${"3 on demand".padStart(13)}${"4 cold".padStart(9)}   past a review mark`,
	];
	for (const row of rows) {
		lines.push(
			`${row.name.padEnd(14)}${compact(row.loaded).padStart(10)}${compact(row.start).padStart(12)}${`${compact(row.opens)} (${tokens(row.opens)})`.padStart(26)}${compact(row.onDemand).padStart(13)}${compact(row.cold).padStart(9)}   ${row.over.join(", ") || "-"}`,
		);
	}
	const sum = (field: "onDemand" | "cold") =>
		rows.reduce((count, row) => count + row[field], 0);
	lines.push(
		`${"all".padEnd(14)}${"".padStart(10)}${"".padStart(12)}${"".padStart(26)}${compact(sum("onDemand")).padStart(13)}${compact(sum("cold")).padStart(9)}`,
		"",
		"1 loaded: the composed prompt (core, modules, charter). 2 at start: the sources `shepherd tool start` prints, findings excluded",
		"3 on demand: memories, docs, work items, older journal, other files. 4 cold: archive/.",
	);
	return lines.join("\n");
}
