import { type Caller, isLastWriter, shownConversation } from "./caller";
import { type Checkpoint, isConversationId } from "./checkpoint";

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
	const { agyConversation } = last;
	const agy = caller.harness === "antigravity";
	if (agyConversation === undefined && !agy) return undefined;
	const holds = `revision ${last.revision} holds the name ${name} ${agyConversation === undefined ? "with no agy conversation stored" : `for agy conversation ${shownConversation(agyConversation, 8)}`}`;
	// Its own checkpoints store no id either, so a claim does not end this.
	if (agy && !isConversationId(caller.id))
		return `${holds}, and this session's conversation id cannot be read: this refusal repeats at every checkpoint until it can`;
	return agyConversation === undefined
		? `${holds}, so nothing shows that this conversation is that session`
		: `${holds}, and this session is not that conversation`;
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
		: `${held}. Nothing was written. A session's name is the one in its header, never one from the record. Read your header again: if it gives another name, certify with that one. If it gives ${stated.trim()}, stop and ask the user whether this session may take the name. Only the user's yes allows --claim-name: journal that yes, run the dry run again and then the apply, both with the flag and with any --session you gave. If you cannot ask, report this refusal and do not certify.`;
}
