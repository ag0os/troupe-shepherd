/**
 * SHEPHERD: coordinates the work of one workspace and brings the user what
 * they must know or decide.
 *
 * Runs in any directory and keeps its own state there (.shepherd/): memories,
 * an append-only journal, and living docs that make it better at that
 * workspace over time.
 *
 * The session prompt is composed from layers:
 *   1. core.md                - identity, workspace protocol, init, self-evolution
 *   2. integrations/*.md      - built-in modules. Inter-agent messaging always
 *                               loads and checks its own availability. The
 *                               launcher adds the rest only when they apply: Herdr
 *                               in a Herdr TUI pane, herdr-core in a core
 *                               terminal, nested under an enclosing
 *                               workspace that publishes modules, root above child
 *                               workspaces. Software is a base package, loaded
 *                               when the charter declares it
 *   3. inherited modules      - the integrations/*.md of the nearest enclosing
 *                               workspace (a parent directory with its own
 *                               .shepherd/), shared by every workspace beneath it
 *      packages              - a package's MODULE.md, from packages/ in the
 *                               checkout (after the built-ins) or the enclosing
 *                               workspace's .shepherd/packages/ (with layer 3),
 *                               loaded only where the charter names it; its
 *                               tools run as `shepherd tool <package> <tool>`
 *                               through `dispatch` (docs/PACKAGES.md)
 *   4. .shepherd/integrations/*.md - workspace-local modules appended at launch,
 *                               so a directory can extend Shepherd without a recompile
 *   5. .shepherd/charter.md   - the workspace's agreed mission and way of working,
 *                               written during the init conversation. It comes last
 *                               because it wins over every module on how the
 *                               workspace works
 *
 * The declaration is `shepherd.md`; this extension's `prepare` does the
 * composition at launch (D-016). The header names the terminal host the
 * launch runs in (`- Terminal host:`), and only that host's module loads. The
 * host comes from the variables alone, synchronously, unless `HC_TERMINAL_ID`
 * asks for the core proof, which `prepare` then awaits. A resume or fork
 * inside a host prints one line saying the conversation keeps its first
 * prompt (docs/SHEPHERD.md, "Terminal host"), and an interactive Codex launch in
 * a core terminal prints one line saying that combination is not supported.
 * The built-in layers are text imports rather
 * than declared includes so the prompt stays byte-identical to the legacy
 * launcher's: includes are trimmed before joining, these are not. The launch
 * directory is the framework's working directory, so `--cwd`, `--show-prompt`,
 * `--print`, `--model` and `--backend` are framework flags, and backend flags
 * such as `--resume` follow `--` (D-028). Capability modules degrade
 * gracefully on harnesses that lack a feature.
 *
 * Usage:
 *   shepherd                          # interactive session here
 *   shepherd "triage my morning"      # with an initial message
 *   shepherd --cwd ~/work             # run against another root
 *   shepherd --backend codex          # different harness (or antigravity)
 *   shepherd --print "status report"  # one-shot, non-interactive
 *   shepherd --show-prompt            # print composed prompt, don't spawn
 *   shepherd -- --resume <id>         # backend flags follow `--`
 */

import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type {
	Backend,
	DispatchContext,
	DispatchResult,
	PrepareContext,
	PrepareResult,
} from "troupe";
import { blankedVariables } from "../lib/shepherd/caller";
import {
	codexDefaults,
	passthroughModelToken,
	passthroughModelValue,
} from "../lib/shepherd/codex-defaults";
import {
	composeSession,
	modelHeaderLine,
	terminalHostLine,
	terminalHostText,
} from "../lib/shepherd/compose";
import {
	type ConfigProblem,
	loadConfig,
	splitConfigProblems,
} from "../lib/shepherd/config";
import {
	contextOverrideLines,
	contextSettings,
	hasContextNotices,
	replacesSettings,
} from "../lib/shepherd/context-limits";
import { dispatchPackageTool } from "../lib/shepherd/dispatch";
import { detectHost, type Host, hostFromEnv } from "../lib/shepherd/host";
import type { PackageRecord } from "../lib/shepherd/package-resolution";
import {
	recordedNames,
	sessionNameFor,
	smallFile,
} from "../lib/shepherd/session-name";
import {
	claudeSessions,
	codexThreadNames,
	type ToolEnv,
} from "../lib/shepherd/sessions";
import { isToolCommand, runTool } from "../lib/shepherd/tool";
import {
	findChildWorkspaces,
	findEnclosingWorkspace,
	STATE_DIR,
} from "../lib/shepherd/workspace";

/**
 * The header's backend names: Claude's and Codex's as the legacy launcher
 * printed them, so an existing workspace's prompt does not change with the
 * migration, and Antigravity's in the same shape.
 */
const BACKEND_LABELS: Record<Backend, string> = {
	claude: "claude-cli",
	codex: "codex-cli",
	antigravity: "antigravity-cli",
};

function configProblemLine(problem: ConfigProblem): string {
	return `shepherd: ${problem.file}: ${problem.key}: ${problem.problem}`;
}

/**
 * The line a resume or fork inside a host prints before the harness starts:
 * the conversation keeps the prompt of its first launch, whose host the
 * launcher does not know.
 */
function resumeNotice(host: Host): string {
	return `shepherd: terminal host: ${terminalHostText(host)}; a resumed or forked conversation keeps the system prompt of its first launch, so if that launch was in another host, start a fresh conversation here`;
}

/**
 * The line an interactive Codex launch in a core terminal prints before the
 * harness starts: Codex's sandbox refuses the `ps` the core proof walks with,
 * so the tools a Codex Shepherd runs from its shell find no host. It does not
 * block the launch.
 */
const CODEX_ON_CORE =
	"shepherd: a Codex Shepherd on herdr-core is not supported in this version: shepherd tool will report no terminal host from its shell";

/** The rule that lets a Claude session in a core terminal run `hc`. */
const CORE_RULE = "Bash(hc:*)";

/**
 * An enclosing workspace's state dir is added as a readable directory, since
 * its modules point at files there. Claude Code checks permissions against
 * resolved paths, so this can't ride on the relative `.shepherd/**` rules in
 * the declaration, and the path is the enclosing workspace's realpath. The
 * rule's leading `/` before an absolute path is Claude's syntax for one: it
 * renders as `Read(//abs/...)`. Claude rules only: Codex does not emulate
 * them, so none are returned there.
 */
function enclosingAccess(enclosing: string): {
	rules: string[];
	additionalDirectories: string[];
} {
	const shared = join(realpathSync(enclosing), STATE_DIR);
	return { rules: [`Read(/${shared}/**)`], additionalDirectories: [shared] };
}

/**
 * One Claude Bash rule per read tool of a selected package (R3 a): a read
 * tool promises to change nothing for any argument, so its rule approves
 * every argv. Write tools get none and prompt like any command.
 */
function packageToolRules(packages: readonly PackageRecord[]): string[] {
	return packages.flatMap((p) =>
		Object.entries(p.tools)
			.filter(([, tool]) => tool.access === "read")
			.map(([tool]) => `Bash(shepherd tool ${p.name} ${tool} *)`),
	);
}

/**
 * One Claude Bash rule for `shepherd tool guide` once a selected package
 * declares a guide (D5): a guide read prints a compiled-in or declared file
 * and writes nothing, the promise `access: read` makes. Sessions whose
 * packages declare no guide keep their rules unchanged.
 */
function guideRule(packages: readonly PackageRecord[]): string[] {
	return packages.some((p) => Object.keys(p.guides).length > 0)
		? ["Bash(shepherd tool guide *)"]
		: [];
}

/** `shepherd tool <package> <tool> [args...]`, before the CLI parser (D1). */
export function dispatch(
	argv: readonly string[],
	ctx: DispatchContext,
): DispatchResult | undefined {
	return dispatchPackageTool(argv, { cwd: ctx.cwd, env: ctx.env });
}

function workspaceChain(cwd: string): string[] {
	const chain: string[] = [];
	for (let dir = cwd; ; dir = dirname(dir)) {
		if (existsSync(join(dir, STATE_DIR))) chain.push(dir);
		if (dir === dirname(dir)) break;
	}
	return chain.reverse();
}

function processToolEnv(ctx: PrepareContext): ToolEnv {
	return {
		cwd: ctx.cwd,
		home: homedir(),
		env: process.env,
		execPath: process.execPath,
		now: new Date(),
		clock: () => new Date(),
		runCommand: ctx.runCommand,
		pidAlive: (pid) => {
			try {
				process.kill(pid, 0);
				return true;
			} catch {
				return false;
			}
		},
	};
}

export function prepare(
	ctx: PrepareContext,
	toolEnv: ToolEnv = processToolEnv(ctx),
): PrepareResult | Promise<PrepareResult> {
	if (ctx.args[0] === "tool") {
		const command = ctx.args[1];
		if (!isToolCommand(command)) {
			return runTool(ctx.args.slice(1), ctx.flags, toolEnv).then(
				({ text, code, stream, notice }) => {
					if (notice !== undefined) process.stderr.write(`${notice}\n`);
					return { exit: { message: text, code, stream } };
				},
			);
		}
		if (ctx.preview) {
			return {
				exit: {
					message: `shepherd tool ${command} does not launch a session; drop --show-prompt\n`,
					code: 1,
					stream: "stderr",
				},
			};
		}
		if (ctx.modelFromFlag) {
			return {
				exit: {
					message: "shepherd: --model applies only to launches\n",
					code: 2,
					stream: "stderr",
				},
			};
		}
		return runTool(ctx.args.slice(1), ctx.flags, toolEnv).then(
			({ text, code, stream, notice }) => {
				if (notice !== undefined) process.stderr.write(`${notice}\n`);
				return { exit: { message: text, code, stream } };
			},
		);
	}
	for (const name of [
		"all",
		"status",
		"context",
		"json",
		"today",
		"apply",
		"recursive",
		"master",
		"budget",
		"stdin",
		"token",
		"session",
		"accept-dropped",
		"claim-name",
		"since",
		"max",
	]) {
		const value = ctx.flags[name];
		if (value !== undefined && value !== false) {
			const owner =
				name === "budget"
					? "tool start"
					: name === "stdin"
						? "tool journal"
						: ["token", "session", "accept-dropped", "claim-name"].includes(
									name,
								)
							? "tool checkpoint"
							: name === "master"
								? "tool init"
								: name === "json"
									? "tool check, tool archive, tool init, tool doctor, tool start, tool journal, tool checkpoint, tool unlock and tool query"
									: name === "today"
										? "tool check and tool archive"
										: name === "apply"
											? "tool archive and tool checkpoint"
											: name === "recursive"
												? "tool archive"
												: name === "since" || name === "max"
													? "tool query journal"
													: name === "all"
														? "tool check and tool query"
														: "tool check";
			return {
				exit: {
					message: `shepherd: --${name} applies only to ${owner}\n`,
					code: 2,
					stream: "stderr",
				},
			};
		}
	}
	const prompt = ctx.args.join(" ").trim();
	const enclosing = findEnclosingWorkspace(ctx.cwd);
	const config = loadConfig({
		home: toolEnv.home,
		env: toolEnv.env,
		workspaceChain: workspaceChain(ctx.cwd),
	});
	const configProblems = splitConfigProblems(config.problems, {
		home: toolEnv.home,
		env: toolEnv.env,
	});
	if (configProblems.user.length > 0) {
		return {
			exit: {
				message: `${configProblems.user.map(configProblemLine).join("\n")}\n`,
				code: 2,
				stream: "stderr",
			},
		};
	}

	// Preview only prints what would launch, so it keeps the legacy
	// `--show-prompt --print` behavior of showing the prompt.
	if (ctx.mode === "print" && !prompt && !ctx.preview) {
		return {
			exit: {
				message: 'Print mode requires a prompt: shepherd --print "..."\n',
				code: 1,
				stream: "stderr",
			},
		};
	}
	const { backend } = ctx;
	const claudeNames = (read?: typeof smallFile) => {
		const claude = claudeSessions(toolEnv, read);
		return new Set(
			claude.available ? claude.sessions.map(({ name }) => name) : [],
		);
	};
	const takenNames =
		backend === "claude"
			? claudeNames()
			: backend === "codex"
				? new Set(codexThreadNames(toolEnv, config).values())
				: new Set<string>();
	const naming = sessionNameFor({
		backend: ctx.backend,
		passthrough: ctx.passthrough,
		mode: ctx.mode,
		cwd: ctx.cwd,
		requestedName:
			typeof ctx.flags.name === "string" ? ctx.flags.name : undefined,
		sessionPrefix: config.sessionPrefix,
		now: toolEnv.now,
		hasChildren: findChildWorkspaces(ctx.cwd).length > 0,
		takenNames,
		runningNames: () => claudeNames(smallFile),
		recordedNames: () => recordedNames(join(ctx.cwd, STATE_DIR)),
	});
	if (naming.error) {
		return {
			exit: { message: `${naming.error}\n`, code: 2, stream: "stderr" },
		};
	}
	const passthrough = ctx.passthrough;
	const passthroughModel = passthroughModelToken(passthrough, backend);
	if (ctx.modelFromFlag && passthroughModel) {
		return {
			exit: {
				message: `model given twice: --model and ${passthroughModel} after --\n`,
				code: 2,
				stream: "stderr",
			},
		};
	}
	const defaults =
		ctx.backend === "codex" && ctx.mode === "interactive"
			? codexDefaults(
					config,
					toolEnv,
					passthrough,
					naming.kind,
					ctx.modelFromFlag,
				)
			: undefined;
	if (defaults?.error) {
		return {
			exit: { message: `${defaults.error}\n`, code: 2, stream: "stderr" },
		};
	}
	const tailModel = passthroughModelValue(passthrough, backend);
	const model = ctx.modelFromFlag
		? ctx.model
		: (tailModel ?? defaults?.model ?? ctx.model);
	const notices = hasContextNotices(backend, ctx.mode, passthrough);
	const launch = (host: Host): PrepareResult => {
		const { fragments: systemPromptFragments, packages } = composeSession(
			ctx.cwd,
			BACKEND_LABELS[backend],
			enclosing,
			[
				modelHeaderLine(
					config,
					backend,
					model,
					naming.kind !== "new",
					notices && !replacesSettings(passthrough),
				),
				...naming.headerLines,
				...(defaults?.headerLine ? [defaults.headerLine] : []),
				terminalHostLine(host),
			],
			toolEnv.now,
			(details) => {
				process.stderr.write(`shepherd: ${details}\n`);
			},
			undefined,
			host.kind,
		);
		// The notice is for a launch that resumes a conversation inside a
		// host. A preview resumes nothing; print mode keeps stdout for the
		// answer, so the line goes to stderr there.
		const notice =
			naming.kind === "resume" && host.kind !== "none" && !ctx.preview
				? resumeNotice(host)
				: undefined;
		if (notice !== undefined && ctx.mode === "print")
			process.stderr.write(`${notice}\n`);
		// Interactive launches only, after config warnings and the notice: a
		// preview starts nothing, and print mode has no such line.
		const codexOnCore =
			ctx.backend === "codex" && host.kind === "core" && !ctx.preview;
		const beforeRunMessages =
			ctx.mode === "interactive"
				? [
						...configProblems.workspace.map(configProblemLine),
						...(notice === undefined ? [] : [notice]),
						...(codexOnCore ? [CODEX_ON_CORE] : []),
						...(notices && !ctx.preview
							? contextOverrideLines(passthrough, toolEnv.env)
							: []),
					]
				: [];

		// Rules are Claude's alone: Codex takes no per-session rules, and an
		// exec-policy allow would run a tool outside its sandbox (D4); on
		// Antigravity the owner picks the permissions at launch. In a
		// core terminal `hc` runs without a prompt, as the core module has it
		// run; nowhere else does a session get that rule.
		const shared =
			ctx.backend === "claude" && enclosing
				? enclosingAccess(enclosing)
				: undefined;
		const rules = [
			...(shared?.rules ?? []),
			...(ctx.backend === "claude"
				? [
						...(host.kind === "core" ? [CORE_RULE] : []),
						...packageToolRules(packages),
						...guideRule(packages),
					]
				: []),
		];
		return {
			systemPromptFragments,
			initialPrompt: prompt,
			...(naming.sessionName ? { sessionName: naming.sessionName } : {}),
			...(rules.length > 0
				? {
						extraAllowRules: {
							rules,
							...(shared
								? { additionalDirectories: shared.additionalDirectories }
								: {}),
						},
					}
				: {}),
			...(notices
				? {
						claudeSettings: contextSettings(
							toolEnv.execPath ?? process.execPath,
						),
					}
				: {}),
			...(defaults?.codexHome ? { codexHome: defaults.codexHome } : {}),
			...(defaults?.model !== undefined ? { model: defaults.model } : {}),
			...(defaults?.effort !== undefined ? { effort: defaults.effort } : {}),
			// Which workspace authorizes a package run started from this session
			// (D11). It authorizes only: every child process inherits it.
			env: {
				SHEPHERD_WORKSPACE: ctx.cwd,
				...blankedVariables(backend, toolEnv.env),
			},
			...(beforeRunMessages.length > 0 ? { beforeRunMessages } : {}),
		};
	};
	// With HC_TERMINAL_ID unset the variables answer, and the launch stays
	// synchronous: no socket, no command. Detection never throws.
	const fromEnv = hostFromEnv(toolEnv.env);
	return fromEnv.kind === "needs-proof"
		? detectHost(toolEnv).then(launch)
		: launch(fromEnv);
}
