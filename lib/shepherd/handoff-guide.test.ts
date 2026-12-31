import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = () =>
	readFileSync(
		join(import.meta.dir, "../../system-prompts/shepherd/guides/handoff.md"),
		"utf8",
	);
const part = (text: string, heading: string) =>
	text.split(`\n## ${heading}\n`)[1]?.split("\n## ")[0];

// The limits of the handoff on a standing word are whole parts of the guide, so no edit slips through.
test("handoff guide has exactly its sections, in order", () => {
	expect(
		source()
			.split("\n")
			.filter((line) => line.startsWith("## ")),
	).toEqual([
		"## Before you start",
		"## The steps",
		"## What the user is told",
	]);
});

test("handoff guide whole section: Opening", () => {
	expect(source().split("\n## ")[0]).toBe(
		'# Guide: the handoff\n\nThe standing word exists only where core\'s section "Hand off before you degrade" gives it. If your prompt says "On the user\'s go ahead" there, you launched before it: raise the handoff and wait for the go ahead.\n\nCore says when to hand off and on whose word. These are the steps.\n',
	);
});

test("handoff guide whole section: Before you start", () => {
	expect(part(source(), "Before you start")).toBe(
		"\nClosing a session cannot be undone, so confirm that nothing is mid-flight:\n\n- no command, tool call or interactive sequence of yours is still running;\n- no delegate runs inside your own session: a subagent or teammate your session hosts ends with it, so wait for its report; if it cannot finish before the ceiling, tell the user and ask;\n- every act outside the machine that you began has its result recorded;\n- no question or request for a yes that you put to the user is unanswered and unwritten: write each as an `ASK` entry, with its fields, before you go;\n- everything the user asked for in this session is either finished or an entry in `CURRENT.md`.\n\nA delegate in its own session keeps working through a handoff when its brief is on disk and its name is under Live sessions. It may reply to your session's name: say in CURRENT where each report lands, so the successor reads it there. A delegate you briefed only in conversation is mid-flight: write its brief into the item first.\n\nIf something cannot be cleared before the ceiling, tell the user what it is and ask. Do not hand off around it. A handoff that is not at or past the ceiling, nor after an automatic compaction, or to another harness or model, waits for the user's go ahead, as does every handoff where the charter says so.\n",
	);
});

test("handoff guide whole section: The steps", () => {
	expect(part(source(), "The steps")).toBe(
		'\n1. Bring the record up to date: rewrite `CURRENT.md` so a session that knows nothing can start from it. Carry every `SCHEDULED` entry, every `ASK` entry and every line under `## Promises` over as written; one that has ended is journaled as done, decided, kept or released before it leaves. Then run `shepherd tool check` from the launch directory. Fix the errors and warnings you can fix in minutes, and note the rest under Next session; do not start a sweep now. When it reports archiving due, `shepherd tool archive` shows the moves and `shepherd tool archive --apply` makes them. Journal the handoff, `handoff on the standing word at <usage>` (the usage as your header counts it: `462K tokens`, `81%`), `handoff on the standing word after a compaction`, or `handoff on the user\'s go ahead`: it goes in before the checkpoint, so the checkpoint certifies it. Then run `shepherd tool checkpoint`, read every entry, file and dropped line it lists, and apply with its token; a dropped line goes back, to a live place, or is accepted with `--accept-dropped "<reason>"`. If the commands are missing, check by hand what you know to be off.\n2. Start a fresh, named session of yourself, on the same harness and model unless the user asked for another. Read its name back.\n3. Write the successor\'s opening prompt, through the harness\'s handoff mechanism where one exists, otherwise by hand: where the workspace is, anything `CURRENT.md` cannot carry, and on whose word this handoff ran and at what usage, and that it reads "What the user is told" in this guide before its first message to the user.\n4. Before anything closes, verify the successor can actually see the state: have it read `CURRENT.md` and name what is in flight, what is due and its first move. It journals `took over from <your session name> as <its name>`.\n5. Only then say in your last message which session took over and which of your questions it now holds: those you put to the user in this session that are still unanswered. Then have the successor close the outgoing session.\n',
	);
});

test("handoff guide whole section: What the user is told", () => {
	expect(part(source(), "What the user is told")).toBe(
		"\nAfter a handoff on the standing word, the successor opens its first message to the user with one line: that a handoff happened, from which session and at what usage, and what it carried: the NEXT, what is due, and how many decisions are open and where they are listed. It names none of them on its own: naming one is an ask, and a parked one is not raised. The outgoing session's last message has already said which of its unanswered questions the successor holds. Then it carries on with the work. It asks nothing about the handoff.\n",
	);
});
