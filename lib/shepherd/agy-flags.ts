/**
 * The flags of `agy --help` (1.6.4) that take a value. A flag missing here
 * reads as a boolean one, so its separate value is scanned as a flag.
 */
const VALUE_FLAGS = new Set([
	"add-dir",
	"agent",
	"conversation",
	"effort",
	"hub-port",
	"i",
	"input-format",
	"json-schema",
	"log-file",
	"mode",
	"model",
	"output-format",
	"p",
	"print",
	"print-timeout",
	"project",
	"prompt",
	"prompt-interactive",
	"r",
	"resume",
	"settings",
]);

export type AgyFlag = {
	/** Without its dashes. */
	name: string;
	/** As typed, without a separate value. */
	token: string;
	value?: string;
};

/**
 * The flags agy reads in a passthrough, up to its own `--`. agy parses as Go
 * does: one dash or two, and `=value` or the next token, whatever that is.
 */
export function agyFlags(passthrough: readonly string[]): AgyFlag[] {
	const flags: AgyFlag[] = [];
	for (let index = 0; index < passthrough.length; index++) {
		const token = passthrough[index] ?? "";
		if (token === "--") break;
		const match = /^--?([^-=][^=]*)(?:=(.*))?$/s.exec(token);
		if (!match) continue;
		const name = match[1] ?? "";
		const value =
			match[2] ?? (VALUE_FLAGS.has(name) ? passthrough[++index] : undefined);
		flags.push({ name, token, ...(value === undefined ? {} : { value }) });
	}
	return flags;
}
