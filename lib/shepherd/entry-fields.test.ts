import { describe, expect, test } from "bun:test";
import { localDate } from "./dates";
import { dueWork } from "./due";
import { currentPromises, entryFields } from "./entry-fields";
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

	// A link opened and left unclosed on one line is no link; a linked value on the next line is still quoted as written.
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

describe("entry field grammar riders", () => {
	// A code span's reach ends at a continuation line that starts, after its indentation, with `- ` or `* `.
	test("a code span left open stops at the next bulleted continuation line", () => {
		const result = parse(
			"- **ASK** q\n  - since: 2026-03-07\n  - stops: the `deploy\n  - default: 2026-03-08 keep `main`",
		);
		expect(result.fields).toEqual({
			since: "2026-03-07",
			stops: "the `deploy",
			default: "2026-03-08 keep `main`",
		});
		expect(result.default).toEqual({ kind: "dated", date: "2026-03-08" });
		const starred = parse(
			"- **ASK** q\n  * stops: the `deploy\n  * since: 2026-03-07",
		);
		expect(starred.fields.since).toBe("2026-03-07");
	});

	// A line that would start a field but sits inside a code span is reported, so the entry is not passed in silence.
	test("reports a field line hidden by a code span", () => {
		expect(
			parse(
				"- **ASK** which branch ships: main or the release branch\n  since: 2026-03-06; asked: 2026-03-06\n  stops: the `deploy job\n  default: 2026-03-07 keep `main`",
			).problems,
		).toEqual(["`default:` is inside a code span and is not read"]);
		expect(
			parse(
				"- **ASK** which of `a or b goes out\n  since: 2026-03-06; asked: 2026-03-06\n  default: 2026-03-07 send `a`",
			).problems,
		).toEqual([
			"`since:` is inside a code span and is not read",
			"`default:` is inside a code span and is not read",
		]);
	});

	// A link target ends at a newline: `[a](b` with no `)` on its line is no link.
	test("a link target with no closing parenthesis on its line is no link", () => {
		const result = parse(
			"- **ASK** pick arr[0](the first\n    since: 2026-03-02\n    default: 2026-03-04 take option a) the compact one",
		);
		expect(result.fields).toEqual({
			since: "2026-03-02",
			default: "2026-03-04 take option a) the compact one",
		});
		expect(result.question).toBe("pick arr[0](the first");
	});

	// A backslash at the end of a line does not carry a link target over the newline.
	test("an escaped newline still ends a link target", () => {
		const result = parse(
			"- **ASK** pick [a](b\\\n  since: 2026-03-02) x\n  default: 2026-03-04 y",
		);
		expect(result.since).toBe("2026-03-02");
		expect(result.default).toEqual({ kind: "dated", date: "2026-03-04" });
		expect(result.question).toBe("pick [a](b\\");
	});

	// The `* ` barrier holds for a span that a later backtick would close.
	test("a starred continuation line stops a span that a later backtick closes", () => {
		const result = parse(
			"- **ASK** q\n  * stops: the `deploy\n  * since: 2026-03-07 `main`",
		);
		expect(result.fields.since).toBe("2026-03-07 `main`");
		expect(result.since).toBe("2026-03-07");
	});

	// A park is read without a valid `since:` (choice 12), and Due counts it.
	test("a park counts without a valid since", () => {
		const raw =
			"- **ASK** q\n  asked: 2026-03-02, 2026-03-03\n  default: none: x\n  parked: 2026-03-04";
		expect(parse(raw).parked).toBe("2026-03-04");
		expect(dueWork(`## Items\n${raw}\n`, today).parked).toEqual([2]);
	});

	// The `asked:` scanner ends a date by the rule the other fields use: a word character or hyphen after it makes it no date.
	test("an ask date followed by a hyphen or word character is no date", () => {
		expect(
			parse("- **ASK** q\n  since: 2026-03-01; asked: 2026-03-02-extra")
				.problems,
		).toEqual(["`asked:` holds no date"]);
		const underscore = parse(
			"- **ASK** q\n  since: 2026-03-01; asked: 2026-03-02_x, 2026-03-03",
		);
		expect(underscore.asked).toEqual(["2026-03-03"]);
		expect(underscore.problems).toEqual([]);
	});
});

describe("promise reader", () => {
	const promises = (text: string) => currentPromises(text, today);

	// A promise is a top level bullet under `## Promises`, outside fences, up to the next level 1 or 2 heading.
	test("reads each top level bullet of the section with its continuation lines", () => {
		const text = [
			"Updated: 2026-03-08 09:00, sample",
			"",
			"## Promises",
			"- 2026-03-03 to the user: say when the import finishes",
			"- 2026-03-03 to the client's bookkeeper: send the corrected totals; due: 2026-03-06",
			"  - and the receipts",
			"",
			"### a level three heading stays inside",
			"- 2026-03-04 to the user: the third",
			"",
			"## Items",
			"- **NEXT** not a promise; due: 2026-03-01",
			"",
		].join("\n");
		expect(promises(text)).toEqual([
			{
				line: 4,
				endLine: 4,
				made: "2026-03-03",
				text: "2026-03-03 to the user: say when the import finishes",
				problems: [],
			},
			{
				line: 5,
				endLine: 6,
				made: "2026-03-03",
				due: "2026-03-06",
				text: "2026-03-03 to the client's bookkeeper: send the corrected totals - and the receipts",
				problems: [],
			},
			{
				line: 9,
				endLine: 9,
				made: "2026-03-04",
				text: "2026-03-04 to the user: the third",
				problems: [],
			},
		]);
	});

	// The heading is the word Promises, whatever follows it, as the Items reader reads `## Items`.
	test("reads a Promises heading with a colon, a suffix or trailing whitespace", () => {
		for (const heading of [
			"## Promises:",
			"## Promises (to the client)",
			"## Promises  \t",
		])
			expect(
				promises(
					`${heading}\n- 2026-03-01 to the client: send the audit; due: 2026-03-02\n`,
				).map(({ line, due }) => [line, due]),
			).toEqual([[2, "2026-03-02"]]);
	});

	// A valid due field does not hide another due date written where it is not read.
	test("reports an unread due date beside a valid due field", () => {
		expect(
			promises(
				"## Promises\n- send totals, due: 2026-03-02; due: 2026-03-03\n",
			).map(({ due, problems }) => [due, problems]),
		).toEqual([
			[
				"2026-03-03",
				[
					"`due: 2026-03-02` is not at the start of a line or after a semicolon and is not read",
				],
			],
		]);
		expect(
			promises(
				"## Promises\n- send totals; due: 2026-03-02; due: 2026-03-03\n",
			)[0]?.problems,
		).toEqual(["`due:` repeats; the first is used"]);
	});

	// A promise reads only `due:`: a due date inside another label's value is still reported, and every unread date is.
	test("reports an unread due date inside another label's value", () => {
		const unread = (date: string) =>
			`\`due: ${date}\` is not at the start of a line or after a semicolon and is not read`;
		const read = (bullet: string) =>
			promises(`## Promises\n${bullet}\n`).map(({ line, due, problems }) => [
				line,
				due,
				problems,
			]);
		expect(
			read("- send totals; stops: review totals, due: 2026-03-02"),
		).toEqual([[2, undefined, [unread("2026-03-02")]]]);
		expect(
			read("- send totals\n  stops: review totals, due: 2026-03-02"),
		).toEqual([[2, undefined, [unread("2026-03-02")]]]);
		expect(
			read(
				"- send totals; stops: review totals, due: 2026-03-02; due: 2026-03-03",
			),
		).toEqual([[2, "2026-03-03", [unread("2026-03-02")]]]);
		expect(read("- send totals, due: 2026-03-02 and due: 2026-03-03")).toEqual([
			[2, undefined, [unread("2026-03-02"), unread("2026-03-03")]],
		]);
	});

	// A due date inside a code span is literal text: it is neither read nor reported.
	test("a due date inside a code span is not reported", () => {
		expect(
			promises(
				"## Promises\n- explain the literal `due: 2026-03-02` to the user\n",
			),
		).toEqual([
			{
				line: 2,
				endLine: 2,
				text: "explain the literal `due: 2026-03-02` to the user",
				problems: [],
			},
		]);
	});

	// A date written as due where the grammar does not read it is reported, not passed in silence.
	test("reports a due date that is not a field", () => {
		for (const written of [
			"send the audit, due: 2026-03-02",
			"send the audit (due: 2026-03-02)",
			"send the audit. Due: 2026-03-02",
		])
			expect(
				promises(`## Promises\n- 2026-03-01 to the client: ${written}\n`).map(
					({ due, problems }) => [due, problems],
				),
			).toEqual([
				[
					undefined,
					[
						"`due: 2026-03-02` is not at the start of a line or after a semicolon and is not read",
					],
				],
			]);
		expect(
			promises(
				"## Promises\n- 2026-03-01 to the client: send the audit; due: 2026-03-02\n",
			)[0]?.problems,
		).toEqual([]);
	});

	// The heading is read in any case, a level 1 heading ends the section, and a `* ` bullet is a promise.
	test("reads a lower case heading and a starred bullet, and stops at a level 1 heading", () => {
		expect(
			promises(
				"## promises\n- 2026-03-01 to the user: a\n* 2026-03-01 to the user: b\n# Notes\n- 2026-03-01 to the user: c\n",
			).map(({ line, text }) => [line, text]),
		).toEqual([
			[2, "2026-03-01 to the user: a"],
			[3, "2026-03-01 to the user: b"],
		]);
	});

	// P11: a CURRENT with CRLF line ends keeps its promises, their dates, text and lines.
	test("reads promises from a CURRENT with CRLF line ends", () => {
		expect(
			promises(
				"## Promises\r\n- 2026-03-03 to the user: a\r\n- 2026-03-03 to the bookkeeper: b; due: 2026-03-06\r\n",
			).map(({ line, made, due, text, problems }) => [
				line,
				made,
				due,
				text,
				problems,
			]),
		).toEqual([
			[2, "2026-03-03", undefined, "2026-03-03 to the user: a", []],
			[3, "2026-03-03", "2026-03-06", "2026-03-03 to the bookkeeper: b", []],
		]);
	});

	// P12: a Promises section after Items is read.
	test("reads a Promises section that follows Items", () => {
		expect(
			promises(
				"## Items\n- **NEXT** x\n\n## Promises\n- 2026-03-03 to the user: a; due: 2026-03-04\n",
			).map(({ line, due }) => [line, due]),
		).toEqual([[5, "2026-03-04"]]);
	});

	test("a CURRENT without the section, or with an empty one, has no promises", () => {
		expect(promises("## Items\n- **NEXT** x\n")).toEqual([]);
		expect(promises("## Promises\n\n## Items\n- **NEXT** x\n")).toEqual([]);
		expect(promises("## promises\nsome prose, no bullet\n# Next\n")).toEqual(
			[],
		);
	});

	test("a fenced bullet or heading is no promise, and an unclosed fence reads none", () => {
		expect(
			promises(
				"## Promises\n```\n- 2026-03-03 to the user: hidden; due: 2026-03-04\n```\n- 2026-03-03 to the user: shown\n",
			).map(({ line }) => line),
		).toEqual([5]);
		expect(
			promises("```\n## Promises\n- 2026-03-03 to the user: hidden\n```\n"),
		).toEqual([]);
		expect(
			promises("## Promises\n- 2026-03-03 to the user: x\n```\nopen\n"),
		).toEqual([]);
	});

	// The leading date and `due:` follow the same grammar as an entry's fields.
	test("reads the leading date and due by the entry grammar", () => {
		const [repeat, invalid, made, coded, none] = promises(
			[
				"## Promises",
				"- 2026-03-03 to the user: x; due: 2026-03-09; due: 2026-03-10",
				"- to the user: y\n  due: 2026-02-30",
				"- 2026-02-30 to the user: z; due: 2026-03-08",
				"- 2026-03-03 to the user: `a; due: 2026-03-01`",
				"- 2026-03-03-extra to the user: w; since: never; default: someday",
			].join("\n"),
		);
		expect(repeat?.due).toBe("2026-03-09");
		expect(repeat?.problems).toEqual(["`due:` repeats; the first is used"]);
		expect(invalid?.made).toBeUndefined();
		expect(invalid?.due).toBeUndefined();
		expect(invalid?.problems).toEqual(["`due: 2026-02-30` is not a date"]);
		expect(invalid?.text).toBe("to the user: y");
		expect(made?.made).toBeUndefined();
		expect(made?.due).toBe("2026-03-08");
		expect(made?.problems).toEqual(["`2026-02-30` is not a date"]);
		expect(coded?.due).toBeUndefined();
		expect(coded?.problems).toEqual([]);
		expect(none?.made).toBeUndefined();
		expect(none?.problems).toEqual([]);
	});
});
