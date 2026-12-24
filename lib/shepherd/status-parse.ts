import { proseLines } from "./text";

export const STATUS_WORDS = [
	"NEXT",
	"ASK",
	"WAITING",
	"SCHEDULED",
	"CANDIDATE",
] as const;

const SESSION_NAME =
	/(?<![\w/.~:-])[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+(?![\w/.-])/g;

/**
 * A word that names a harness, not a part of a longer hyphenated word, a file
 * name or a path. `claude/...` and `codex/...` may be branches, and so may
 * `claude-code/...` where a field begins with it.
 */
const HARNESS_WORD =
	/(?<![\w/.-])(?!(?:claude|codex)\/|^(?:claude|codex)-(?:code|cli)\/)(claude|codex|agy|antigravity)(?:-(?:code|cli))?(?![\w-]|\.\w)/gi;

/**
 * `Claude` before anything but `Code`, `cli` or what closes it (a quote, a
 * bracket, a full stop): it may be a model's name, and agy runs Claude models.
 */
const CLAUDE_AND_MORE =
	/^claude(?!(?:-|\s+)(?:code|cli)\b|[\s"'.\p{Pe}\p{Pf}]*$)/iu;

/** A parenthetical between a name and a colon, with no semicolon in it. */
const ASIDE = /^\s*\(([^();]*)\)\s*(?=:)/;

/**
 * What may stand between a name and its first field: spaces, quotes and at most
 * one separator, then an opening bracket. A semicolon is not among them: it
 * ends the name's clause.
 */
const FIELD_START =
	/^[\s"'\p{Pi}\p{Pf}]*(?:(?:[-=]>|[\p{Pd}:,=|>→⇒])[\s"'\p{Pi}\p{Pf}]*)?(?:[([][\s"'\p{Pi}\p{Pf}]*)?/u;

/**
 * The harness a line names, from the text after the active session's name: the
 * word its first field begins with, the field ending at the first comma or
 * semicolon. Null when the field is empty, begins with no harness word, also
 * names a different harness, or begins with `Claude` and what may be a model.
 */
function harnessAfterName(
	text: string,
): "claude" | "codex" | "antigravity" | null {
	const plain = text.replace(/[*_~]/g, "");
	const aside = plain.match(ASIDE);
	const skipped = aside?.[1]?.search(HARNESS_WORD) === -1 ? aside[0].length : 0;
	const [field = ""] = plain
		.slice(skipped)
		.replace(FIELD_START, "")
		.split(/[,;]/);
	if (field.search(HARNESS_WORD) !== 0 || CLAUDE_AND_MORE.test(field))
		return null;
	const [harness, other] = new Set(
		[...field.matchAll(HARNESS_WORD)].map(([, word]) => {
			const name = word?.toLowerCase();
			return name === "claude" || name === "codex" ? name : "antigravity";
		}),
	);
	return harness && !other ? harness : null;
}

export type StatusItem = {
	word: string;
	known: boolean;
	text: string;
	line: number;
};

export type ListedSession = {
	name: string;
	line: number;
	retired: boolean;
	subagent: boolean;
	codex: boolean;
	/** Its line names agy or Antigravity as the harness. */
	antigravity?: true;
	/** Active, not a subagent, and its line names no harness that can be read. */
	noHarness?: true;
};

export type UncheckedSession = ListedSession & { reason: string };

/** Whether a text is a session name and nothing more. */
export function isSessionName(text: string): boolean {
	return text.match(SESSION_NAME)?.[0] === text;
}

/** Whether a listed session's line says agy, or says nothing that rules it out. */
export function mayBeAgy(session: ListedSession): boolean {
	return session.antigravity === true || session.noHarness === true;
}

/** The names a conversation title may stand for: those of active lines agy may be on. */
export function titleNames(listed: readonly ListedSession[]): Set<string> {
	return new Set(listed.filter(mayBeAgy).map(({ name }) => name));
}

/** Whether CURRENT explicitly says that no NEXT item is set. */
export function noNext(text: string): boolean {
	return /No NEXT is set/i.test(text);
}

/** Session names declared in CURRENT's Live sessions section. */
export function listedSessions(text: string): ListedSession[] {
	const sessions: ListedSession[] = [];
	let inSection = false;
	let retiredTail = false;
	for (const { n, line } of proseLines(text)) {
		if (/^#{1,6}\s/.test(line)) {
			inSection = /^#{1,6}\s*Live sessions/i.test(line);
			continue;
		}
		if (!inSection) continue;
		const bullet = /^\s*[-*]\s+/.test(line);
		const body = line.replace(/^\s*[-*]\s+/, "").replace(/`/g, "");
		if (!bullet) {
			if (retiredTail && /^\s+\S/.test(line)) {
				for (const name of body.match(SESSION_NAME) ?? []) {
					sessions.push({
						name,
						line: n,
						retired: true,
						subagent: false,
						codex: false,
					});
				}
			}
			continue;
		}
		let offset = 0;
		const clauses = body.split(/;|\.(?=\s|$)/).map((clause) => {
			const start = offset;
			offset += clause.length + 1;
			return {
				start,
				retired: /\b(?:retired|ended)\b/i.test(clause),
				names: [...clause.matchAll(SESSION_NAME)],
			};
		});
		retiredTail =
			clauses.findLast((clause) => clause.names.length > 0 || clause.retired)
				?.retired ?? false;
		const active = clauses.find(
			(clause) => !clause.retired && clause.names.length > 0,
		);
		const match = active?.names[0];
		if (active && match) {
			const [name] = match;
			const subagent = /\bsubagent\b/i.test(body);
			const harness = harnessAfterName(
				body.slice(active.start + match.index + name.length),
			);
			sessions.push({
				name,
				line: n,
				retired: false,
				subagent,
				codex: harness === "codex",
				...(harness === "antigravity" ? { antigravity: true } : {}),
				...(harness === null && !subagent ? { noHarness: true } : {}),
			});
		}
		for (const clause of clauses.filter((entry) => entry.retired)) {
			for (const [name] of clause.names) {
				sessions.push({
					name,
					line: n,
					retired: true,
					subagent: false,
					codex: false,
				});
			}
		}
	}
	return sessions;
}
