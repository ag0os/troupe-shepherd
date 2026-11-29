import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Assessment, assessCheckpoint } from "./checkpoint";
import type { Config } from "./config";
import { localTimestamp } from "./dates";
import { agePhrase, type DueLine, dueWork } from "./due";
import { TEMPLATES } from "./guides";
import type { ToolEnv } from "./sessions";
import { type ChainEntry, proseLines, words } from "./text";
import type { Workspace } from "./tree";

export type StartWords = {
	due: number;
	current: number;
	pending: number;
	journal: number;
	memoryIndex: number;
	docsIndex: number;
	start: number;
};
/** What `## Due` shows; when CURRENT is missing or unreadable it lists nothing. */
export type DueView = {
	status: "ok" | "missing" | "unreadable";
	reason?: string;
	scheduled: DueLine[];
	defaults: DueLine[];
	promises: DueLine[];
	promisesOpen: { count: number; lines: number[] } | null;
	parked: { count: number; lines: number[] } | null;
	text: string;
};
export type StartData = {
	workspace: string;
	now: string;
	binary: string;
	assessment: Assessment;
	due: DueView;
	current: string;
	pending: string;
	memoryIndex: string;
	docsIndex: string;
	journal: {
		mode: "boundary" | "fallback";
		sections: string[];
		entries: ChainEntry[];
		orphans: ChainEntry[];
		uncertified: number;
		cut?: { entries: number; words: number; from: string; to: string };
		text: string;
	};
	words: StartWords;
};

function source(state: string, path: string): string | undefined {
	try {
		return readFileSync(join(state, path), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		return `unreadable: ${path}: ${error instanceof Error ? error.message : String(error)}`;
	}
}

function entryLine(entry: ChainEntry): string {
	return `${entry.file}:${entry.line} ${entry.text}`;
}

function entryEnd(state: string, entry: ChainEntry): number {
	let end = entry.line;
	for (const { n, line } of proseLines(source(state, entry.file) ?? "")) {
		if (n <= entry.line) continue;
		if (n !== end + 1 || !/^[ \t]/.test(line) || !line.trim()) break;
		end = n;
	}
	return end;
}

const counted = (lines: number[]) =>
	lines.length ? { count: lines.length, lines } : null;
const lineList = (lines: number[]) =>
	`CURRENT.md ${lines.length === 1 ? "line" : "lines"} ${lines.join(", ")}`;

/** The Due section of CURRENT's text on `today`, or why it lists nothing. */
export function dueView(current: string | undefined, today: Date): DueView {
	const empty = {
		scheduled: [],
		defaults: [],
		promises: [],
		promisesOpen: null,
		parked: null,
	};
	if (current === undefined)
		return {
			status: "missing",
			...empty,
			text: "none (CURRENT.md is missing)",
		};
	const work = dueWork(current, today);
	if (work.unreadable !== undefined)
		return {
			status: "unreadable",
			reason: work.unreadable,
			...empty,
			text: `unreadable: ${work.unreadable}`,
		};
	const view: DueView = {
		status: "ok",
		scheduled: work.scheduled,
		defaults: work.defaults,
		promises: work.promises,
		promisesOpen: counted(work.promisesOpen),
		parked: counted(work.parked),
		text: "",
	};
	const lines: string[] = [];
	for (const [heading, group, label] of [
		["SCHEDULED entries due:", work.scheduled, "due"],
		["Defaults due:", work.defaults, "default"],
		["Promises due:", work.promises, "due"],
	] as const) {
		if (!group.length) continue;
		lines.push(
			heading,
			...group.map(
				({ line, date, age, text }) =>
					`  CURRENT.md:${line}  ${label} ${date} (${agePhrase(age)})  ${text}`,
			),
		);
	}
	if (lines.length)
		lines.unshift(
			"Listed, not authorized: core, Work tracking, and shepherd tool guide decisions say what each needs.",
		);
	if (work.promisesOpen.length)
		lines.push(
			`Promises open, not due: ${work.promisesOpen.length} (${lineList(work.promisesOpen)})`,
		);
	if (work.parked.length)
		lines.push(
			`Parked decisions: ${work.parked.length} (${lineList(work.parked)}); for you, not for a message`,
		);
	view.text = lines.length ? lines.join("\n") : "none";
	return view;
}

/** Collect startup sources and their printed word counts, without checking or rendering. */
export function collectStart(
	workspace: Workspace,
	toolEnv: ToolEnv,
	config: Config,
	budget = config.start.journalWords,
	today: Date = toolEnv.now,
): StartData {
	const assessment = assessCheckpoint(workspace, toolEnv);
	const current = source(workspace.state, "CURRENT.md");
	if (current === undefined) {
		assessment.verdict = "RECONCILE";
		if (!assessment.reasons.includes("CURRENT.md is missing"))
			assessment.reasons.push("CURRENT.md is missing");
	}
	const pending = source(workspace.state, "pending.md");
	const PENDING_TEMPLATE = TEMPLATES.find(
		(template) => String(template.path) === "pending.md",
	)?.text;
	const pendingText =
		pending === undefined ||
		(PENDING_TEMPLATE === undefined && !pending.trim()) ||
		(PENDING_TEMPLATE !== undefined && pending === PENDING_TEMPLATE)
			? "none"
			: pending.trim()
				? pending
				: "(empty file)";
	const all = assessment.unreviewed.entries;
	let first = all.length;
	let used = 0;
	let oversized = false;
	if (budget > 0) {
		for (let index = all.length - 1; index >= 0; index--) {
			const entry = all[index];
			if (!entry) continue;
			const count = words(entryLine(entry));
			if (used + count > budget) {
				if (index === all.length - 1) {
					first = index;
					oversized = true;
				}
				break;
			}
			used += count;
			first = index;
		}
	}
	const removed = all.slice(0, first);
	const entries = all.slice(first);
	const cutFrom = removed[0];
	const cutTo = removed.at(-1);
	const cutEnd = cutTo ? entryEnd(workspace.state, cutTo) : undefined;
	const cut =
		cutFrom && cutTo
			? {
					entries: removed.length,
					words: removed.reduce(
						(sum, entry) => sum + words(entryLine(entry)),
						0,
					),
					from: `${cutFrom.file}:${cutFrom.line}`,
					to: `${cutTo.file}:${cutEnd}`,
				}
			: undefined;
	const lines: string[] = [];
	if (cut && cutFrom && cutTo) {
		const range =
			cutFrom.file === cutTo.file
				? `${cutFrom.file} lines ${cutFrom.line} to ${cutEnd}`
				: `${cut.from} to ${cut.to}`;
		lines.push(
			`[cut: ${cut.entries} earlier entries, ${cut.words} words, ${range}: read them before any action they could concern and before you checkpoint]`,
		);
	}
	if (oversized)
		lines.push(
			`[newest entry exceeds the ${budget}-word budget; printed whole]`,
		);
	if (!all.length) lines.push("none");
	lines.push(...entries.map(entryLine));
	if (assessment.orphans.length) {
		lines.push(
			"entries without a heading (not certified: give them a heading)",
			...assessment.orphans.map(entryLine),
		);
	}
	lines.push(
		`${assessment.uncertified} uncertified entries before the reviewed range`,
	);
	const data: StartData = {
		workspace: workspace.name,
		now: localTimestamp(toolEnv.clock()),
		binary: toolEnv.execPath ?? process.execPath,
		assessment,
		due: dueView(current, today),
		current: current ?? "CURRENT.md is missing",
		pending: pendingText,
		memoryIndex: source(workspace.state, "MEMORY.md") ?? "missing",
		docsIndex: source(workspace.state, "docs/INDEX.md") ?? "missing",
		journal: {
			mode: assessment.unreviewed.mode,
			sections:
				assessment.unreviewed.sections?.map((section) => section.day) ?? [],
			entries,
			orphans: assessment.orphans,
			uncertified: assessment.uncertified,
			...(cut ? { cut } : {}),
			text: lines.join("\n"),
		},
		words: {
			due: 0,
			current: 0,
			pending: 0,
			journal: 0,
			memoryIndex: 0,
			docsIndex: 0,
			start: 0,
		},
	};
	for (const part of [
		"current",
		"pending",
		"memoryIndex",
		"docsIndex",
	] as const)
		data.words[part] = words(data[part]);
	data.words.journal = words(data.journal.text);
	data.words.due = words(data.due.text);
	data.words.start = Object.values(data.words).reduce(
		(sum, count) => sum + count,
		0,
	);
	return data;
}
