import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const path = join(
	import.meta.dir,
	"../../system-prompts/shepherd/guides/records.md",
);
const source = () => readFileSync(path, "utf8");

// CURRENT's shape lives in the records guide: the template block is pinned whole.
test("the records guide holds CURRENT's template block whole", () => {
	expect(source()).toContain(
		'\n```\nUpdated: YYYY-MM-DD HH:MM, <your session name>\n\n## Next session\n<the first move, what not to ask the user again; nothing else>\n\n## Promises\n- YYYY-MM-DD to <whom>: <what, and on what event>; due: YYYY-MM-DD\n\n## Items\n- **NEXT** [<slug>](work/in-progress/<slug>/STATUS.md): one line\n- **WAITING** <a small entry needs no directory and no link>: on whom, since when\n- **SCHEDULED** <one line>; due: YYYY-MM-DD\n- **ASK** <the question and its options, in one line>\n  since: YYYY-MM-DD; asked: <the day of each ask>\n  stops: <what is held behind it>\n  default: YYYY-MM-DD <what happens then>, or none: <why it waits>\n<add the line "No NEXT is set." when no entry is NEXT>\n\n## Live sessions\n- <session name>: harness, model, the item it serves\n```\n',
	);
});

// The item directory, the closing steps and the keeping rules are whole lines of the guide.
test("the records guide holds the item directory, closing and keeping lines", () => {
	const lines = source().split("\n");
	for (const line of [
		"An item with more to it than its line is one directory, `work/todo|in-progress|done/<slug>/`, holding `STATUS.md` plus the artifacts the work produced; advancing a state is a move. Keep artifacts here, not scattered in the directories the work touches. `STATUS.md` answers on its own, in the shape of `docs/STATUS-template.md` (`shepherd tool init` restores a missing one); its `## State` holds current truth only, and superseded detail moves to the journal.",
		"To close a small entry, journal its outcome and take it out of CURRENT. To close an item with a directory: put `## Outcome` first in its STATUS and set `state: done` and `closed:` in its frontmatter, promote what outlives the item into `docs/` or the place it belongs outside the workspace (the step that gets skipped), move the directory to `done/`, fix links to the old path, and take the item out of CURRENT. `shepherd tool archive` does the rest, a month on.",
		"Rewrite CURRENT whole at handoff, and when patching has left it out of shape; in between, edit the entry that changed. `Updated:` stays. It holds what changes with the work: a standing value goes in the charter, a rule in core or a module; a standing how-to, in a doc indexed by the action it guards; what is costly on first misuse stays in CURRENT or in the charter. The 1,500-word mark is for review.",
	])
		expect(lines).toContain(line);
});

// A new or reordered section of the records guide fails a test.
test("the records guide has exactly its sections, in order", () => {
	const outsideFences = source()
		.split("```")
		.filter((_, index) => index % 2 === 0)
		.join("");
	expect(
		outsideFences.split("\n").filter((line) => line.startsWith("## ")),
	).toEqual(["## The shape of CURRENT", "## Keeping CURRENT", "## Items"]);
});

// The records guide's opening and its prose sections are pinned whole, so no edit slips through.
test("the records guide's opening and prose sections are whole", () => {
	const text = source();
	expect(text.split("\n## The shape of CURRENT\n")[0]).toBe(
		"# Guide: the records\n\nRead before you rewrite `CURRENT.md` whole, or open, advance or close an item.\n",
	);
	const shape =
		text
			.split("\n## The shape of CURRENT\n\n")[1]
			?.split("\n\n## Keeping CURRENT\n")[0] ?? "";
	expect(shape.startsWith("```\n")).toBe(true);
	expect(shape.endsWith("\n```")).toBe(true);
	expect(shape.split("```").length).toBe(3);
	expect(
		text
			.split("\n## Keeping CURRENT\n\n")[1]
			?.split("\n\n## Items\n\n")[0]
			?.split("\n").length,
	).toBe(1);
	const items = text.split("\n## Items\n\n")[1]?.split("\n\n") ?? [];
	expect(items.length).toBe(3);
	expect(items.map((part) => part.split("\n").length)).toEqual([1, 1, 2]);
	expect(items.at(-1)).toBe(
		"Bring an older entry or item into line with this guide when you next touch it; do not sweep.\n",
	);
});
