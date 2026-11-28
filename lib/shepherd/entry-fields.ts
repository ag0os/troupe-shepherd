import { dayOf, localDate } from "./dates";
import { proseLines } from "./text";

export type FieldLabel =
	| "since"
	| "asked"
	| "stops"
	| "default"
	| "parked"
	| "due";
export type EntryFields = {
	question: string;
	fields: Partial<Record<FieldLabel, string>>;
	since?: string;
	asked: string[];
	parked?: string;
	due?: string;
	default?: { kind: "dated" | "deferred" | "none"; date?: string };
	problems: string[];
};

const LABELS = "since|asked|stops|default|parked|due";

/** Mask spans without shifting offsets used to find field boundaries. */
function maskCode(text: string): string {
	const runs = [...text.matchAll(/`+/g)];
	let masked = text;
	for (let index = 0; index < runs.length; index++) {
		const start = runs[index];
		if (!start) continue;
		const endIndex = runs.findIndex(
			(run, n) => n > index && run[0].length === start[0].length,
		);
		const end = runs[endIndex];
		if (!end) continue;
		const until = end.index + end[0].length;
		masked =
			masked.slice(0, start.index) +
			text.slice(start.index, until).replace(/[^\n]/g, " ") +
			masked.slice(until);
		index = endIndex;
	}
	return masked;
}

/** The matching delimiter, accounting for nesting and escaped delimiters. */
function closeBracket(text: string, start: number): number | undefined {
	let depth = 1;
	for (let index = start + 1; index < text.length; index++) {
		if (text[index] === "\\") index++;
		else if (text[index] === "[") depth++;
		else if (text[index] === "]" && --depth === 0) return index;
	}
	return undefined;
}

function closeTarget(text: string, start: number): number | undefined {
	let depth = 1;
	let quote: string | undefined;
	let angle = false;
	for (let index = start + 1; index < text.length; index++) {
		const char = text[index];
		if (char === "\\") {
			index++;
			continue;
		}
		if (quote) {
			if (char === quote) quote = undefined;
			continue;
		}
		if (angle) {
			if (char === ">") angle = false;
			continue;
		}
		if (char === "<") angle = true;
		else if ((char === '"' || char === "'") && /\s/.test(text[index - 1] ?? ""))
			quote = char;
		else if (char === "(") depth++;
		else if (char === ")" && --depth === 0) return index;
	}
	return undefined;
}

/** The text without link targets, and for each visible character its offset in `text`. */
function withoutTargets(text: string): { visible: string; origin: number[] } {
	let visible = "";
	const origin: number[] = [];
	let copied = 0;
	const keep = (from: number, to: number) => {
		visible += text.slice(from, to);
		for (let at = from; at < to; at++) origin.push(at);
	};
	for (let index = 0; index < text.length; index++) {
		if (text[index] === "\\") {
			index++;
			continue;
		}
		if (text[index] !== "[") continue;
		const labelEnd = closeBracket(text, index);
		if (labelEnd === undefined || text[labelEnd + 1] !== "(") continue;
		const targetEnd = closeTarget(text, labelEnd + 1);
		if (targetEnd === undefined) continue;
		keep(copied, index);
		keep(index + 1, labelEnd);
		// Retain line boundaries so proseLines continues to exclude the same fences.
		for (let at = labelEnd; at <= targetEnd; at++)
			if (text[at] === "\n") keep(at, at + 1);
		copied = targetEnd + 1;
		index = targetEnd;
	}
	keep(copied, text.length);
	return { visible, origin };
}

/** The question, first field values and grammar problems in one CURRENT entry. */
export function entryFields(raw: string, today: Date): EntryFields {
	const result: EntryFields = {
		question: "",
		fields: {},
		asked: [],
		problems: [],
	};
	const values: Partial<Record<FieldLabel, string>> = {};
	// Each field's text as the entry holds it, link targets included, for problems only.
	const written: Partial<Record<FieldLabel, string>> = {};
	const question: string[] = [];
	let hasField = false;
	const stripped = withoutTargets(raw);
	const visibleLines = stripped.visible.split("\n");
	const lineStart: number[] = [];
	for (let at = 0, n = 0; n < visibleLines.length; n++) {
		lineStart.push(at);
		at += (visibleLines[n]?.length ?? 0) + 1;
	}
	/** The raw text behind visible columns [from, to) of line n, to the next visible character. */
	const rawSpan = (n: number, from: number, to: number) => {
		const base = lineStart[n - 1] ?? 0;
		const start = (stripped.origin[base + from - 1] ?? -1) + 1;
		const end = stripped.origin[base + to] ?? raw.length;
		return raw.slice(start, end).trim();
	};
	const maskedLines = maskCode(visibleLines.join("\n")).split("\n");
	for (const { n } of proseLines(raw)) {
		const visible = visibleLines[n - 1] ?? "";
		const masked = maskedLines[n - 1] ?? "";
		const matches = [
			...masked.matchAll(new RegExp(`;[ \\t]+(${LABELS}):`, "g")),
		];
		if (n > 1) {
			const leading = new RegExp(`^[ \\t]+(?:[-*][ \\t]+)?(${LABELS}):`).exec(
				masked,
			);
			if (leading) matches.unshift(leading);
		}
		if (!hasField)
			question.push(visible.slice(0, matches[0]?.index ?? visible.length));
		if (matches.length) hasField = true;
		for (let index = 0; index < matches.length; index++) {
			const match = matches[index];
			if (!match?.[1]) continue;
			const label = match[1] as FieldLabel;
			const value = visible
				.slice(match.index + match[0].length, matches[index + 1]?.index)
				.trim();
			if (Object.hasOwn(result.fields, label)) {
				result.problems.push(`\`${label}:\` repeats; the first is used`);
			} else {
				result.fields[label] = value;
				written[label] = rawSpan(
					n,
					match.index + match[0].length,
					matches[index + 1]?.index ?? visible.length,
				);
				values[label] = masked
					.slice(match.index + match[0].length, matches[index + 1]?.index)
					.trim();
			}
		}
	}
	result.question = question
		.join(" ")
		.replace(/^[-*][ \t]+\*\*[A-Z]{3,}:?\*\*/, "")
		.replace(
			new RegExp(
				`^\\s*[:${String.fromCodePoint(0x2014)}${String.fromCodePoint(0x2013)}-]?\\s*`,
			),
			"",
		)
		.replace(/\s+/g, " ")
		.trim();

	const quote = (value: string) =>
		value.length > 40 ? `${value.slice(0, 40)}...` : value;
	/** The date at the start of `value`; a problem quotes the field as written. */
	const dateFrom = (label: FieldLabel, value: string): string | undefined => {
		const date = value.match(/^(\d{4}-\d{2}-\d{2})(?![\w-])/)?.[1];
		if (!date || Number.isNaN(localDate(date).getTime())) {
			result.problems.push(
				`\`${label}: ${quote(written[label] ?? value)}\` is not a date`,
			);
			return undefined;
		}
		return date;
	};
	for (const label of ["since", "due", "parked"] as const) {
		const value = values[label];
		if (value === undefined) continue;
		const date = dateFrom(label, value);
		if (!date) continue;
		if (label !== "due" && date > dayOf(today)) {
			result.problems.push(`\`${label}:\` is in the future`);
			continue;
		}
		result[label] = date;
	}
	const fallback = values.default;
	if (fallback !== undefined) {
		if (/^none until\b/.test(fallback)) {
			const date = dateFrom("default", fallback.replace(/^none until\s*/, ""));
			if (date) result.default = { kind: "deferred", date };
		} else if (/^none(?![\w-])/.test(fallback)) {
			result.default = { kind: "none" };
		} else if (/^\d{4}-\d{2}-\d{2}/.test(fallback)) {
			const date = dateFrom("default", fallback);
			if (date) result.default = { kind: "dated", date };
		} else result.problems.push("`default:` needs a date or `none`");
	}
	const asked = values.asked;
	if (asked !== undefined) {
		let calendarDates = 0;
		for (const [date] of asked.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)) {
			if (Number.isNaN(localDate(date).getTime())) {
				result.problems.push(`\`asked: ${date}\` is not a date`);
				continue;
			}
			calendarDates++;
			if (result.since && date < result.since) {
				result.problems.push(`\`asked: ${date}\` is before \`since:\``);
			} else if (date > dayOf(today)) {
				result.problems.push(`\`asked: ${date}\` is in the future`);
			} else result.asked.push(date);
		}
		if (!calendarDates) result.problems.push("`asked:` holds no date");
	}
	if (result.parked && result.asked[1] && result.parked < result.asked[1]) {
		result.problems.push("`parked:` is before the second ask");
		delete result.parked;
	}
	return result;
}
