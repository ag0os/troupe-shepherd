import { expect, test } from "bun:test";
import { GUIDES } from "./guides";

const source = () =>
	GUIDES.find((guide) => guide.name === "herdr-core-handoff")?.text ?? "";
const part = (text: string, heading: string) =>
	text.split(`\n## ${heading}\n`)[1]?.split("\n## ")[0];

// The handoff's verify, release and close on herdr-core are whole parts of
// the core handoff guide, so no edit to that protocol slips through.
test("core handoff guide has exactly its sections, in order", () => {
	expect(
		source()
			.split("\n")
			.filter((line) => line.startsWith("## ")),
	).toEqual([
		"## Handing off",
		"## Once released",
		"## When a line releases a session to you",
		"## A second handoff before the first close",
	]);
});

test("core handoff guide whole section: Opening", () => {
	expect(source().split("\n## ")[0]).toBe(
		"# Guide: the handoff on herdr-core\n\nRead this beside `shepherd tool guide handoff`, before a handoff on herdr-core and when a journal line releases a session to you. That guide's steps 1 to 3 stand, with the successor started as below. These steps replace its steps 4 and 5; where the two guides differ, this one wins.\n",
	);
});

test("core handoff guide whole section: Handing off", () => {
	expect(part(source(), "Handing off")).toBe(
		"\n1. Start your successor as a delegate: labels, `--no-notify`, `--outlive-parent`, its launch journaled; add your own record's `herdr.space` label, if it has one, so that the app gives the successor a tab. Its first task: read the record, say on its screen what is in flight, what is due and its first move, and stop, writing nothing; and read this guide when a journal line releases a session to it.\n2. Wait for it with `hc wait` and read its screen. If the answer falls short, send a follow-up, or end it and start another. Nothing is released yet.\n3. Run `hc get` on your own address and journal, from that record: `released <address> (<your session name>, <status.app>, pid <foreground.pid>) to <its name>: close authorized`.\n4. Send it one line: read the journal.\n5. Give the user your last message: which session took over, which of your open questions it holds, and: message it in its tab; it closes this tab, so do not close it yourself. If its record carries neither a `herdr.space` nor a `herdr.tab` label, add: keep it as a tab first. If you have live delegates, add in a clause that they leave the window and stay in core, where the successor finds them. Then stop.\n",
	);
});

test("core handoff guide whole section: Once released", () => {
	expect(part(source(), "Once released")).toBe(
		"\nTake no work and write nothing to the record. If the user types to you, read the journal, name the session that took over last, and say again to message it in its tab, after keeping it as a tab if its record carries neither a `herdr.space` nor a `herdr.tab` label. Only the user's word undoes a release, and only while no takeover line follows it: then journal `release undone`, and read the journal: if a takeover line stands before yours, the undo is void: point the user to the successor. After a takeover line, point the user to the successor.\n",
	);
});

test("core handoff guide whole section: When a line releases a session to you", () => {
	expect(part(source(), "When a line releases a session to you")).toBe(
		"\nAct on the journal line, never on the send, and not if a later line undoes it.\n\n1. Journal `took over from <its session name> as <yours>`, then read the journal: if a `release undone` stands between the release and your line, stop and tell the user. Otherwise you are the one writer.\n2. Run `hc wait` on the released address until its status is no longer `working`: its last message is then out.\n3. Close it with `hc kill`, then `hc rm`, once `hc get` on that address shows what the line names: an agent, stopped, with that harness and that `foreground.pid`, and for Claude a title equal to that session name. Where its record carries a `herdr.tab` or a `herdr.space` label, it is a tab on the user's screen: close it only once the user has typed a message to you in your own terminal, which shows they reach you, or your own record carries `herdr.tab`. A send from the released session, a delegate or a peer is not that message; one can arrive untagged, so judge by what it says. Nothing wakes you when a label changes, so check at each new turn.\n4. With no status there, any mismatch, or a failed close, leave it open and tell the user.\n\nThe kill of a tab the app opened ends the tab's shell and the tab. Until it is closed, a released session may show as `session-unrecorded` in `shepherd tool check --status`: leave it.\n",
	);
});

test("core handoff guide whole section: A second handoff before the first close", () => {
	expect(part(source(), "A second handoff before the first close")).toBe(
		"\nWhile a released session is still on the user's screen, start your own successor with `--parent` that terminal, and note the pending close in `CURRENT.md`. Your successor closes you as above, and closes that session, by that session's release line, once the user has typed a message to your successor or your successor's record carries `herdr.tab`.\n",
	);
});
