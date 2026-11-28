import { describe, expect, test } from "bun:test";
import { localDate } from "./dates";
import { entryFields } from "./entry-fields";
import { currentItems } from "./query-items";

const today = localDate("2026-03-08");
const parse = (raw: string) => entryFields(raw, today);

describe("entry field grammar", () => {
	// A field is a lowercase label at a continuation start or after a semicolon;
	// its value ends at the next field or the end of the line.
	test("reads both field positions, optional bullets and first-line fields", () => {
		const result = parse(
			"- **ASK** which draft?; since: 2026-03-02; asked: 2026-03-02\n  - stops: the draft; default: none: the user chooses\n  * parked: 2026-03-05\n  Due: ignored\n  unknown: ignored",
		);
		expect(result.question).toBe("which draft?");
		expect(result.fields).toEqual({
			since: "2026-03-02",
			asked: "2026-03-02",
			stops: "the draft",
			default: "none: the user chooses",
			parked: "2026-03-05",
		});
		expect(parse("- **ASK** choice since: 2026-03-02").fields).toEqual({});
		expect(parse("- **ASK** choice;since: 2026-03-02").fields).toEqual({});
	});

	// A label inside a code span, a link target or a fence is not a field.
	test("ignores inline code, link targets and fenced lines", () => {
		const raw =
			"- **ASK** choose `x; since: 2026-03-02` or ``x; due: 2026-03-03`` and [draft](path; parked: 2026-03-04)\n  stops: nothing";
		expect(parse(raw).fields).toEqual({ stops: "nothing" });
		const current = currentItems(
			"## Items\n```\n- **ASK** hidden; since: 2026-03-02\n```\n- **ASK** visible\n  stops: nothing\n",
		);
		expect(current.items).toHaveLength(1);
		expect(parse(current.items[0]?.raw ?? "").fields).toEqual({
			stops: "nothing",
		});
	});

	// Labels in a code span or complete balanced link target never become fields.
	test("ignores fields inside multiline code spans", () => {
		for (const delimiter of ["`", "``"]) {
			const result = parse(
				`- **ASK** choose ${delimiter}a wrapped example\n  default: 2026-03-10 keep\n  end${delimiter}\n  since: 2026-03-01`,
			);
			expect(result.fields).toEqual({ since: "2026-03-01" });
			expect(result.question).toBe(
				`choose ${delimiter}a wrapped example default: 2026-03-10 keep end${delimiter}`,
			);
		}
	});

	test("removes whole balanced or escaped link targets before finding fields", () => {
		for (const target of [
			"folder(nested); default: 2026-03-10 keep",
			"folder\\(nested\\); default: 2026-03-10 keep",
			"<folder(nested); default: 2026-03-10 keep>",
			'folder(nested) "title ) ; default: 2026-03-10 keep"',
		]) {
			const result = parse(
				`- **ASK** choose [draft](${target})\n  since: 2026-03-01`,
			);
			expect(result.fields).toEqual({ since: "2026-03-01" });
			expect(result.question).toBe("choose draft");
		}
	});

	test("dates inside code spans do not supply field values", () => {
		const result = parse(
			"- **ASK** choice; asked: `2026-03-02`, 2026-03-03; since: `2026-03-01` 2026-03-02",
		);
		expect(result.asked).toEqual(["2026-03-03"]);
		expect(result.since).toBe("2026-03-02");
	});

	// The first use of a label is its value; a repeat is reported.
	test("keeps the first due and reports the repeat", () => {
		const result = parse("- **ASK** choice; due: 2026-03-04; due: 2026-03-06");
		expect(result.due).toBe("2026-03-04");
		expect(result.problems).toEqual(["`due:` repeats; the first is used"]);
	});

	// due: is a date whatever its day; only since:, asked: and parked: may not be after today.
	test("a due date tomorrow is a date with no problem", () => {
		const result = parse("- **ASK** choice; due: 2026-03-09");
		expect(result.due).toBe("2026-03-09");
		expect(result.problems).toEqual([]);
	});

	// A date or none ends where the next character is not a letter, digit, underscore or hyphen.
	test("a date or none followed by punctuation is read, a run on is not", () => {
		expect(
			parse("- **ASK** choice; default: 2026-03-20, keep the draft").default,
		).toEqual({ kind: "dated", date: "2026-03-20" });
		const period = parse("- **ASK** choice; since: 2026-03-01.");
		expect(period.since).toBe("2026-03-01");
		expect(period.problems).toEqual([]);
		expect(parse("- **ASK** choice; default: none, see above")).toMatchObject({
			default: { kind: "none" },
			problems: [],
		});
		expect(parse("- **ASK** choice; since: 2026-03-02suffix").problems).toEqual(
			["`since: 2026-03-02suffix` is not a date"],
		);
		expect(
			parse("- **ASK** choice; since: 2026-03-02_suffix").problems,
		).toEqual(["`since: 2026-03-02_suffix` is not a date"]);
		expect(parse("- **ASK** choice; default: nonesuch").problems).toEqual([
			"`default:` needs a date or `none`",
		]);
	});

	// A problem quotes the value as written, cut at 40 characters.
	test("quotes the value as written and cuts a long one", () => {
		expect(
			parse("- **ASK** choice; default: none until tomorrow").problems,
		).toEqual(["`default: none until tomorrow` is not a date"]);
		expect(
			parse("- **ASK** choice; default: none until: 2026-03-10").problems,
		).toEqual(["`default: none until: 2026-03-10` is not a date"]);
		const long = "when the vendor answers, which may be next week or later";
		expect(parse(`- **ASK** choice; since: ${long}`).problems).toEqual([
			`\`since: ${long.slice(0, 40)}...\` is not a date`,
		]);
	});

	// A problem quotes a linked value as written.
	test("quotes a since holding a link as written", () => {
		expect(
			parse("- **ASK** Choose?; since: [tomorrow](notes.md)").problems,
		).toEqual(["`since: [tomorrow](notes.md)` is not a date"]);
	});

	test("quotes a deferral holding a link as written", () => {
		expect(
			parse("- **ASK** Choose?; default: none until [tomorrow](notes.md)")
				.problems,
		).toEqual(["`default: none until [tomorrow](notes.md)` is not a date"]);
	});

	// A quoted value on a continuation line maps back to that line's own text.
	test("quotes a linked since on a continuation line as written", () => {
		expect(
			parse("- **ASK** Choose?\n  since: [tomorrow](notes.md)").problems,
		).toEqual(["`since: [tomorrow](notes.md)` is not a date"]);
	});

	// A link target that spans a line break leaves the later offsets in place.
	test("quotes a linked since after a target that wraps a line", () => {
		expect(
			parse(
				"- **ASK** Choose [a](b\n  c); since:[tomorrow](notes.md); due: 2026-04-01",
			).problems,
		).toEqual(["`since: [tomorrow](notes.md)` is not a date"]);
	});

	// The cut at 40 characters counts the text as written, link target included.
	test("cuts a linked value at 40 characters of its written text", () => {
		const written =
			"[when the vendor answers](work/in-progress/vendor/STATUS.md) or later";
		expect(parse(`- **ASK** Choose?; since: ${written}`).problems).toEqual([
			`\`since: ${written.slice(0, 40)}...\` is not a date`,
		]);
	});

	// A date that is not a calendar date is reported and not used.
	test("rejects invalid calendar dates in every dated field", () => {
		for (const day of ["2026-13-40", "2026-02-30"]) {
			const result = parse(
				`- **ASK** choice\n  since: ${day}; due: ${day}; parked: ${day}; default: ${day} choose`,
			);
			expect(result.since).toBeUndefined();
			expect(result.due).toBeUndefined();
			expect(result.parked).toBeUndefined();
			expect(result.default).toBeUndefined();
			expect(result.problems).toHaveLength(4);
		}
		expect(parse("- **ASK** choice; since: 2026-03-09").problems).toContain(
			"`since:` is in the future",
		);
	});

	// An entry's question is its text up to its first field, however many lines it spans.
	test("keeps the whole wrapped question without link targets or status", () => {
		const raw =
			"- **ASK** [draft](work/in-progress/draft/STATUS.md): choose the compact\n  version or the expanded\n  version with notes\n  since: 2026-03-02\n  stops: the review";
		expect(parse(raw).question).toBe(
			"draft: choose the compact version or the expanded version with notes",
		);
		expect(parse("- **WAITING** plain\n  continued").question).toBe(
			"plain continued",
		);
	});

	// asked holds every date in order; duplicates count twice, and invalid ranges are reported.
	test("reads repeated ask dates and reports no date, earlier and future asks", () => {
		const result = parse(
			"- **ASK** choice\n  since: 2026-03-02; asked: 2026-03-02, 2026-03-02 and 2026-03-06",
		);
		expect(result.asked).toEqual(["2026-03-02", "2026-03-02", "2026-03-06"]);
		expect(result.problems).toEqual([]);
		expect(parse("- **ASK** choice; asked: never").problems).toEqual([
			"`asked:` holds no date",
		]);
		expect(parse("- **ASK** choice; asked: 2026-02-30").asked).toEqual([]);
		expect(
			parse(
				"- **ASK** choice; since: 2026-03-02; asked: 2026-03-01, 2026-03-09",
			).problems,
		).toEqual([
			"`asked: 2026-03-01` is before `since:`",
			"`asked: 2026-03-09` is in the future",
		]);
	});

	// parked before the second ask is reported.
	test("compares the park to the second ask", () => {
		expect(
			parse(
				"- **ASK** choice; asked: 2026-03-02, 2026-03-06; parked: 2026-03-05",
			).problems,
		).toEqual(["`parked:` is before the second ask"]);
		expect(
			parse(
				"- **ASK** choice; asked: 2026-03-02, 2026-03-06; parked: 2026-03-06",
			).problems,
		).toEqual([]);
	});

	// Invalid dates cannot make a park silence the age warning.
	test("omits future or reversed park dates and invalid ask dates from parsed values", () => {
		const future = parse(
			"- **ASK** choice; since: 2026-03-09; asked: 2026-03-01, 2026-03-09; parked: 2026-03-10",
		);
		expect(future.since).toBeUndefined();
		expect(future.parked).toBeUndefined();
		expect(future.asked).toEqual(["2026-03-01"]);
		expect(future.problems).toContain("`since:` is in the future");
		expect(future.problems).toContain("`parked:` is in the future");
		const range = parse(
			"- **ASK** choice; since: 2026-03-02; asked: 2026-03-01, 2026-03-09",
		);
		expect(range.asked).toEqual([]);
		const reversed = parse(
			"- **ASK** choice; asked: 2026-03-02, 2026-03-06; parked: 2026-03-05",
		);
		expect(reversed.parked).toBeUndefined();
	});

	test("does not replace an invalid first field with a valid repeat or judge stops", () => {
		const result = parse(
			"- **ASK** choice; since: unknown; since: 2026-03-02; stops: 2026-13-40",
		);
		expect(result.since).toBeUndefined();
		expect(result.fields.since).toBe("unknown");
		expect(result.fields.stops).toBe("2026-13-40");
		expect(result.problems).toEqual([
			"`since:` repeats; the first is used",
			"`since: unknown` is not a date",
		]);
	});

	test("reads dated, deferred and none defaults and rejects other forms", () => {
		expect(
			parse("- **ASK** choice; default: 2026-03-04 choose").default,
		).toEqual({ kind: "dated", date: "2026-03-04" });
		expect(
			parse("- **ASK** choice; default: none until 2026-03-10: after meeting")
				.default,
		).toEqual({ kind: "deferred", date: "2026-03-10" });
		expect(parse("- **ASK** choice; default: none: judgment").default).toEqual({
			kind: "none",
		});
		expect(
			parse("- **ASK** choice; default: none until 2026-02-30").default,
		).toBeUndefined();
		expect(parse("- **ASK** choice; default: someday").problems).toEqual([
			"`default:` needs a date or `none`",
		]);
	});
});
