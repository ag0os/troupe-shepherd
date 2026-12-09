import { expect, test } from "bun:test";
import { ITEM_LABEL, SESSION_LABEL, WORKSPACE_LABEL } from "./labels";
import { builtInModules } from "./module-resolution";

const body = () =>
	builtInModules().find((m) => m.name === "herdr-core.md")?.body ?? "";
const count = (text: string, part: string) => text.split(part).length - 1;

// The label keys the core module tells a Shepherd to set are the keys the
// sessions inventory reads.
test("the core module names every label key the inventory reads", () => {
	for (const key of [SESSION_LABEL, ITEM_LABEL, WORKSPACE_LABEL])
		expect(body()).toContain(`"${key}=`);
});

// The rules under which a Shepherd on core acts on another terminal, the
// pointer to the core handoff guide, and the line that keeps a delegate from
// typing into its parent. Each check pins wording, not behavior.
const fixed: [string, string[]][] = [
	[
		"labels are attribution, not proof",
		["Labels are attribution among cooperating sessions, not proof"],
	],
	[
		"another terminal is left alone",
		[
			"type nothing, press nothing and end nothing unless the user explicitly asks",
		],
	],
	[
		"every launch is journaled and every act is preceded by a read of the address",
		[
			"Journal every launch, a resume included",
			"`launched <session name> at <address>: <status.app>",
			"Immediately before any `send`, `keys`, `interrupt` or `kill`, run `hc get` on the address, never a name, and compare with the latest such line for it",
			"in `journal.md`, else `archive/journal/`",
		],
	],
	[
		"each act expects its status",
		[
			"The record must show an agent",
			"not `blocked` for a send, `blocked` for keys, `working` for an interrupt",
			"a Codex rename dialog you just opened also takes keys",
		],
	],
	[
		"a failed comparison stops the act",
		[
			"With no status, with two agents under one session label, or with any mismatch, do not act: tell the user what you found",
		],
	],
	[
		"the read leaves a residue",
		["cannot rule out a change between read and act"],
	],
	[
		"a harness is launched by its executable",
		["by its executable, never a template of the same name"],
	],
	[
		"a resume waits on a known end",
		[
			"only once its harness is known to have ended",
			"is unknown",
			"leave it, and tell the user",
		],
	],
	[
		"the handoff points to its guide",
		[
			"`shepherd tool guide herdr-core-handoff`",
			"where the two differ, it wins",
			"on the journal line, never on a send",
		],
	],
	[
		"a send into a shell is reported",
		["A send whose result shows no status went into a shell: tell the user"],
	],
	[
		"a Claude delegate at turn 0 is matched without a title, for keys only",
		[
			"A Claude delegate `blocked` at turn 0 with an empty title has not set it yet: for `keys` only, match it on label, pid and harness.",
		],
	],
	[
		"a delegate enters the user's window only when asked",
		[
			"Do not put a delegate in the user's window on your own",
			"your successor at a handoff aside",
			"When the user asks to see or talk with one",
			"and your own record carries `herdr.space`",
			'run `hc label <address> "herdr.space=<that value>"`',
			"the app then shows it as a tab",
			"with none on your record, give the user its address",
		],
	],
	[
		"at a start no handoff brought or a closed takeover, with its own herdr.space, a Shepherd offers its unoffered delegates outside the window in one message, then marks them offered",
		[
			"At a start no handoff brought you to, or at a takeover once your predecessor is closed, if your own record carries `herdr.space`, run `hc get` on each live delegate under Live sessions; in one message, offer to show the user, by name, those carrying none of `herdr.space`, `herdr.tab` and `shepherd.offered`, then label each `shepherd.offered=yes`; a yes asks to see them, as below.",
		],
	],
];
for (const [name, strings] of fixed)
	test(`core module: ${name}`, () => {
		for (const string of strings) expect(body()).toContain(string);
	});

test("core module: a delegate's brief forbids typing into a terminal, and no send asks for a report into the Shepherd's", () => {
	expect(body()).toContain("type into no terminal");
	expect(body()).not.toMatch(/send[^\n]*\$\{?HC_TERMINAL_ID/);
});

test("core module: every --force is refused", () => {
	expect(count(body(), "--force")).toBeGreaterThan(0);
	expect(count(body(), "never with `--force`")).toBe(count(body(), "--force"));
});

test("core module: hc interrupt is named once, for a working delegate", () => {
	expect(count(body(), "hc interrupt")).toBe(1);
	expect(body()).toContain("`hc interrupt` stops a working delegate's turn");
});

// Labelling a delegate into the user's window was seen to work; removing that
// label was not seen to hide it again, so no sentence may promise it.
test("core module: no sentence says removing a label hides a tab", () => {
	// An empty herdr.space value, or a bare mention of removing it, counts as
	// removing the label.
	// After the split a sentence holds no sentence end, so `.*` stays inside it.
	const removals = [
		/\b(remov|delet|drop|clear|unset|strip)\w*.*\blabel/i,
		/\blabel\w*.*\b(remov|delet|drop|clear|unset|strip)/i,
		/herdr\.space=(["'`\s)\]},;:.!?]|$)/,
		/\b(remov|delet|drop|clear|unset|strip)\w*.*herdr\.space/i,
		/herdr\.space.*\b(remov|delet|drop|clear|unset|strip)/i,
	];
	const hiding =
		/\b(hide|hides|hiding|hidden|no longer show|out of the window|leaves? the window|(close|closes|remove|removes) (the|a|its|that) tab|tab closes)/i;
	const sentences = body()
		.split(/(?<=[.!?])\s+|\n/)
		.filter(
			(sentence) =>
				removals.some((removal) => removal.test(sentence)) &&
				hiding.test(sentence),
		);
	expect(sentences).toEqual([]);
});

test("core module: a resume names no resume command", () => {
	expect(body()).toContain("only once its harness is known to have ended");
	expect(body()).not.toContain("resume command");
});
