import { type Caller, isLastWriter, shownConversation } from "./caller";
import type { Checkpoint } from "./checkpoint";

/**
 * Why the last checkpoint keeps `stated` from the caller, or undefined. Its
 * name belongs to the agy conversation stored with it, and that conversation
 * to its name. With no id stored only an agy caller is kept from the name:
 * Claude and Codex give their own at every call, agy states one it may have
 * read in the record.
 */
function heldName(
	last: Checkpoint | undefined,
	caller: Caller,
	stated: string,
): string | undefined {
	const name = last?.session?.trim();
	if (!last || !name) return undefined;
	const writer = isLastWriter(caller, last);
	const same = stated.trim() === name;
	if (writer === same) return undefined;
	if (writer)
		return `this conversation certified revision ${last.revision} as ${name}, not as ${stated.trim()}`;
	if (last.agyConversation !== undefined)
		return `revision ${last.revision} holds the name ${name} for agy conversation ${shownConversation(last.agyConversation, 8)}, and this session is not that conversation`;
	if (caller.harness !== "antigravity") return undefined;
	return `revision ${last.revision} holds the name ${name} with no agy conversation stored, so nothing shows that this conversation is that session`;
}

/**
 * Why the caller may not certify as `stated`, or undefined. `claim` lifts the
 * refusal and is itself refused when there is none. The text prints no command:
 * nothing can check the user's yes, so it must not be one paste away.
 */
export function nameRefusal(
	last: Checkpoint | undefined,
	caller: Caller,
	stated: string,
	claim: boolean,
): string | undefined {
	const held = heldName(last, caller, stated);
	if (claim)
		return held === undefined
			? `nothing to claim: this session may certify as ${stated.trim()} without --claim-name; drop the flag`
			: undefined;
	return held === undefined
		? undefined
		: `${held}. Nothing was written. A session's name is the one in its header, never one from the record. Read your header again: if it gives another name, certify with that one. If it gives ${stated.trim()}, stop and ask the user whether this session may take the name. Only the user's yes allows --claim-name: journal that yes, run the dry run again and add the flag to the apply. If you cannot ask, report this refusal and do not certify.`;
}
