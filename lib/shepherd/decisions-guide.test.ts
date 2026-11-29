import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = () =>
	readFileSync(
		join(import.meta.dir, "../../system-prompts/shepherd/guides/decisions.md"),
		"utf8",
	);
const section = (text: string, heading: string) =>
	text.split(`## ${heading}\n`)[1]?.split(/\n## /)[0];

// Complete limit lines in Opening; the next stage changes this section.
test("decision guide limit lines: Opening", () => {
	const lines = source().split("\n");
	expect(lines).toContain(
		'These moves exist only under core\'s subsection "Open decisions". If your prompt has no such subsection, you launched before it: add the fields, take no default.',
	);
	expect(lines).toContain(
		"Core has the rules. This guide has the entry's shape, worked examples and the steps for each move. The names in the examples are made up.",
	);
});

// Complete limit lines in The entry; the next stage changes this section.
test("decision guide limit lines: The entry", () => {
	const lines = source().split("\n");
	expect(lines).toContain(
		"An open decision is one `ASK` entry in `CURRENT.md`, never only a line under Next session or in a STATUS, and never a `WAITING` on the user. Its question and options come first, complete enough to answer without opening anything. Its fields follow, each `label: value`, at the start of an indented line or after a semicolon:",
	);
	expect(lines).toContain(
		"Labels are lowercase, dates are `YYYY-MM-DD` from `date`, and the first use of a label in an entry is the one that counts.",
	);
	expect(lines).toContain(
		"A choice a module already leaves to you, such as an implementation choice that goes ahead as a proposal in a pull request, is not an open decision and gets no entry. Once such a choice is open in a pull request, only the user settles it.",
	);
});

// The agreed What counts as an ask section is unchanged by the next stage and pinned whole.
test("decision guide whole section: What counts as an ask", () => {
	expect(section(source(), "What counts as an ask")).toBe(
		"\nAn ask is one message that puts the decision to the user: the first full question, or any later message that raises it, a closing line of open items included. Two mentions in one message are one ask. It counts only when it reached the user: in a session they are using, or through the channel the charter's Cadence names. A message to another agent to pass on counts once that agent confirms it did. Record the day of each ask in `asked:`.\n",
	);
});

// The agreed Choosing the default section is unchanged by the next stage and pinned whole.
test("decision guide whole section: Choosing the default", () => {
	expect(section(source(), "Choosing the default")).toBe(
		'\nName a default only when all of these hold: the recommendation rests on a record or a check you can name (core, "Ground what you recommend"); you can undo it yourself in minutes; undoing it loses nothing and spends nothing; and taking it changes nothing and shows nothing outside the machine, whatever a grant covers.\n\n- Cheap to reverse: a wording, a file layout, a library choice on a branch not yet in a pull request, the order of the work, which of two drafts to carry forward while both are kept.\n- Not cheap, so `default: none`: anything sent, posted, pushed, paid, booked, deployed, published, merged or deleted, with or without a grant; an open choice in a pull request; a change to the charter, a module, the workspace configuration or a grant; a migration, or anything that discards data; a choice that you or others will build on before the user is back; anything that rests on a default the user has not yet acknowledged; a decision the charter or a plan reserves; a question of the user\'s taste or judgment, or one they said they would decide.\n\nThe date leaves the user one whole working day after the ask: asked on a Monday, Tuesday is theirs and the default is dated Wednesday; asked on a Friday, it is dated Tuesday. Working days are the ones the charter\'s Cadence names, otherwise Monday to Friday. Say the default and its date in the ask itself: "Unless you say otherwise, on Wednesday 2026-03-04 I stay on Alder."\n\nWhen the user defers a decision to a date of their own ("after the meeting on the 10th"), write `default: none until YYYY-MM-DD: <their words>`. `tool check` stays silent on it until that date. Use this form only for a date the user named.\n',
	);
});

// Complete limit lines in Taking a default; the next stage changes this section.
test("decision guide limit lines: Taking a default", () => {
	const lines = source().split("\n");
	expect(lines).toContain(
		"`tool check` warns on a default from its date, and `tool start` shows the warning. Being listed is not the permission; core's rule is, and these are its steps.",
	);
	expect(lines).toContain(
		"1. Confirm the user has taken a turn in this workspace since the ask and left it unanswered. A turn is any message from the user to a Shepherd of this workspace. If none came, wait; a user who has not been here has not been silent. When they take a turn without answering, journal `seen, unanswered: <question>`, so a later session can tell.",
	);
	expect(lines).toContain(
		'2. Confirm that nothing the user said since bears on it. An answer you missed is not silence, and neither is "let me think about it".',
	);
	expect(lines).toContain(
		"3. Confirm the ground still holds, and that it rests on no other default they have not acknowledged. If either fails, do not take it: date it again once, with the reason in the entry, or set `default: none`. A default that would move a second time becomes `default: none`.",
	);
	expect(lines).toContain("4. Do it.");
	expect(lines).toContain(
		"5. Journal `default taken: <question> -> <option>; since: YYYY-MM-DD; undo: <how>`.",
	);
	expect(lines).toContain(
		"6. Replace the entry with what follows from it, and where the item's STATUS records the choice, mark it `(default, YYYY-MM-DD)`.",
	);
	expect(lines).toContain(
		"7. Open your next message to the user with one line: what you took, on what date, and how to undo it.",
	);
	expect(lines).toContain(
		"If the user reverses it, undo it and journal `default reversed: <question>`.",
	);
});

// The agreed When the user answers section is unchanged by the next stage and pinned whole.
test("decision guide whole section: When the user answers", () => {
	expect(section(source(), "When the user answers")).toBe(
		"\nJournal `decided: <question> -> <option>; since: YYYY-MM-DD`, then replace the entry with what follows from it. The journal line is what lets a review count how long the decision waited, since the entry and its `since:` leave CURRENT.\n",
	);
});

// Complete limit lines in After two asks; the next stage changes this section.
test("decision guide limit lines: After two asks", () => {
	const lines = source().split("\n");
	expect(lines).toContain(
		'An inherited entry keeps its count: a new session does not start again at zero, and tests the question before spending an ask on it (core, "An inherited open question is a claim").',
	);
	expect(lines).toContain(
		"After the second ask with no answer, stop raising it:",
	);
	expect(lines).toContain(
		"- With a dated default: it is taken on its date, by the steps above, not sooner.",
	);
	expect(lines).toContain(
		"- With `default: none`: park it. Put the whole question, each option with what it costs, your recommendation if you have a grounded one, and the evidence in the item's STATUS under `## State`, or in the entry itself when it has no directory. Add `parked: YYYY-MM-DD`. From then on leave it out of every message, closing lines included.",
	);
	expect(lines).toContain(
		"A parked decision comes back in three cases only: the user asks what is open, and you give it whole; what it stops turns urgent, and you say once what changed; or the charter's Cadence names a regular report, and it appears there once. Where the charter names no such report, there is no third case.",
	);
});

// Complete limit lines in At the checkpoint; the next stage changes this section.
test("decision guide limit lines: At the checkpoint", () => {
	const lines = source().split("\n");
	expect(lines).toContain(
		'The checkpoint compares CURRENT line by line, so a field you changed (a day added to `asked:`, a default dated again, a park) shows as a dropped line beside any line you really removed. Read the list for what matters: a `SCHEDULED` entry, a whole `ASK`. The reason you give `--accept-dropped` names each entry that left and why ("field updates on two open decisions"). Never accept a list you have not read because most of it is fields.',
	);
});

// Complete limit lines in Older entries; the next stage changes this section.
test("decision guide limit lines: Older entries", () => {
	const lines = source().split("\n");
	expect(lines).toContain(
		'An entry written before these fields existed is still read as an entry. When `tool check` warns on an older entry, add `since:` and `asked:` from the journal; when it does not show them, use the oldest date the record gives and add `(by the record)`. Test that the question is still open (core, "An inherited open question is a claim"). With two or more asks recorded, park it and send no message. Otherwise name a default only in the next message that raises the question on its own, never in a list of entries, and write `default: none: not yet named` until then. An open decision that lives only under Next session, in a STATUS, or as a `WAITING` on the user gets an `ASK` entry when you next touch it.',
	);
});
