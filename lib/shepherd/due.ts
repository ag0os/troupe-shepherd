import { dayOf, daysBetween, localDate } from "./dates";
import { currentPromises, entryFields, wrappedValue } from "./entry-fields";
import { currentItems } from "./query-items";

/** The tail every open decision, scheduled and promise message ends with. */
export const DECISION_TAIL =
	"; core, Work tracking; shepherd tool guide decisions";

export function agePhrase(days: number): string {
	return days === 0 ? "today" : `${days} ${days === 1 ? "day" : "days"} ago`;
}

export type DueLine = {
	line: number;
	date: string;
	age: number;
	text: string;
};

export type DueWork = {
	/** Why CURRENT's entries cannot be read; Due then says so and lists no entry. */
	unreadable?: string;
	scheduled: DueLine[];
	/** A default's text is the question, ` -> `, and the default's own text. */
	defaults: DueLine[];
	promises: DueLine[];
	/** Lines of promises with no `due:` or a later one. */
	promisesOpen: number[];
	/** Lines of parked entries: a `parked:` date and two `asked:` dates. */
	parked: number[];
};

/** What CURRENT holds that is due on `today`, computed once for `tool check` and `tool start`. */
export function dueWork(text: string, today: Date): DueWork {
	const day = dayOf(today);
	const work: DueWork = {
		scheduled: [],
		defaults: [],
		promises: [],
		promisesOpen: [],
		parked: [],
	};
	const age = (date: string) => daysBetween(localDate(date), today);
	for (const promise of currentPromises(text, today)) {
		if (promise.due && promise.due <= day)
			work.promises.push({
				line: promise.line,
				date: promise.due,
				age: age(promise.due),
				text: promise.text,
			});
		else work.promisesOpen.push(promise.line);
	}
	const entries = currentItems(text);
	const problem = entries.problems.find(
		({ code }) => code === "fence-unclosed" || code === "items-section-missing",
	);
	if (problem) {
		work.unreadable = problem.message;
		return work;
	}
	for (const item of entries.items) {
		if (item.word !== "ASK" && item.word !== "SCHEDULED") continue;
		const parsed = entryFields(item.raw, today);
		if (item.word === "SCHEDULED") {
			if (parsed.due && parsed.due <= day)
				work.scheduled.push({
					line: item.line,
					date: parsed.due,
					age: age(parsed.due),
					text: parsed.question,
				});
			continue;
		}
		if (parsed.parked && parsed.asked.length >= 2) work.parked.push(item.line);
		const date = parsed.default?.date;
		// Without a valid since an ASK is judged for nothing but its since.
		if (parsed.since && parsed.default?.kind === "dated" && date && date <= day)
			work.defaults.push({
				line: item.line,
				date,
				age: age(date),
				text: `${parsed.question} -> ${(wrappedValue(item.raw, "default", today) ?? "").replace(/^\d{4}-\d{2}-\d{2}\s*/, "")}`,
			});
	}
	return work;
}
