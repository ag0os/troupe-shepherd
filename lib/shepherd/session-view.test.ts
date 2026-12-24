import { describe, expect, test } from "bun:test";
import { sessionView } from "./session-view";
import type { Running } from "./sessions";
import type { ListedSession } from "./status-parse";

const DIR = "/w/forge";
const listed = (
	name: string,
	extra: Partial<ListedSession> = {},
): ListedSession => ({
	name,
	line: 9,
	retired: false,
	subagent: false,
	codex: false,
	...extra,
});
const running = (name: string, cwd = DIR): Running => ({
	name,
	cwd,
	status: "idle",
	harness: "claude",
});
const view = (input: Partial<Parameters<typeof sessionView>[0]>) =>
	sessionView({
		listed: [],
		running: [],
		sources: { claude: { available: true } },
		workspace: { dir: DIR, hasChildren: false, prefix: "forge" },
		writer: null,
		updatedName: null,
		...input,
	});

describe("sessionView", () => {
	test("a predecessor listed and another Shepherd running drift both ways, naming both", () => {
		const { drift } = view({
			listed: [listed("forge-1014")],
			running: [running("forge-1015")],
			writer: "forge-1014",
			updatedName: "forge-1014",
		});
		expect(drift).toEqual([
			{
				code: "session-unrecorded",
				name: "forge-1015",
				message:
					"forge-1015 is running here but the record names forge-1014 (checkpoint), forge-1014 (Updated:) and lists forge-1014 (Live sessions)",
			},
			{
				code: "session-gone",
				name: "forge-1014",
				line: 9,
				message:
					"forge-1014 is listed live (CURRENT.md:9) but not running; running Shepherd: forge-1015",
			},
		]);
	});

	test("the successor listed, writing and running gives no drift", () => {
		expect(
			view({
				listed: [listed("forge-1015")],
				running: [running("forge-1015")],
				writer: "forge-1015",
				updatedName: "forge-1015",
			}).drift,
		).toEqual([]);
	});

	test("a session with a name Claude derived is not a running Shepherd", () => {
		const result = view({
			listed: [listed("forge-1015")],
			running: [
				running("forge-1015"),
				{ ...running("forge-84"), derived: true },
			],
			writer: "forge-1015",
		});
		expect(result.drift).toEqual([]);
		expect(result.shepherds.map(({ name }) => name)).toEqual(["forge-1015"]);
		expect(
			view({
				listed: [listed("forge-1014")],
				running: [{ ...running("forge-84"), derived: true }],
				writer: "forge-1014",
			}).drift,
		).toEqual([
			{
				code: "session-gone",
				name: "forge-1014",
				line: 9,
				message:
					"forge-1014 is listed live (CURRENT.md:9) but not running; running Shepherd: none",
			},
		]);
	});

	test("a retired predecessor still running is retired, not unrecorded", () => {
		const result = view({
			listed: [
				listed("forge-1015"),
				listed("forge-1014", { line: 10, retired: true }),
			],
			running: [running("forge-1015"), running("forge-1014")],
			writer: "forge-1015",
			updatedName: "forge-1015",
		});
		expect(result.drift).toEqual([]);
		expect(result.retiredButRunning.map(({ name }) => name)).toEqual([
			"forge-1014",
		]);
	});

	test("a running delegate without the prefix is unlisted, not drift", () => {
		const result = view({
			listed: [listed("forge-1015")],
			running: [running("forge-1015"), running("si-x")],
			writer: "forge-1015",
		});
		expect(result.unlisted.map(({ name }) => name)).toEqual(["si-x"]);
		expect(result.drift).toEqual([]);
	});

	test("a Codex name with no Codex source is unchecked, not gone", () => {
		const result = view({
			listed: [listed("forge-1013", { codex: true })],
			writer: "forge-1013",
		});
		expect(result.unchecked.map(({ name }) => name)).toEqual(["forge-1013"]);
		expect(result.gone).toEqual([]);
		expect(result.drift).toEqual([]);
	});

	test("a listed name whose terminal reports no status is unchecked, never gone", () => {
		const silentTerminals = new Map([
			["forge-build-1", "t9"],
			["cdx-1", "t1b"],
		]);
		const result = view({
			listed: [listed("forge-build-1"), listed("cdx-1", { codex: true })],
			sources: {
				claude: { available: true },
				codex: { available: true },
			},
			silentTerminals,
		});
		expect(result.gone).toEqual([]);
		expect(result.ok).toEqual([]);
		expect(result.drift).toEqual([]);
		expect(result.unchecked.map(({ name, reason }) => [name, reason])).toEqual([
			["forge-build-1", "its terminal t9 reports no status"],
			["cdx-1", "its terminal t1b reports no status"],
		]);
	});

	test("a Claude session the registry shows live stays live whatever its terminal reports", () => {
		const result = view({
			listed: [listed("forge-build-1")],
			running: [running("forge-build-1")],
			silentTerminals: new Map([["forge-build-1", "t9"]]),
		});
		expect(result.ok).toEqual(["forge-build-1"]);
		expect(result.unchecked).toEqual([]);
	});

	test("an unavailable source keeps its own reason over the terminal's", () => {
		const result = view({
			listed: [listed("cdx-1", { codex: true })],
			sources: {
				claude: { available: true },
				codex: { available: false, reason: "not inside Herdr" },
			},
			silentTerminals: new Map([["cdx-1", "t1b"]]),
		});
		expect(result.unchecked.map(({ reason }) => reason)).toEqual([
			"not inside Herdr",
		]);
	});

	test("with core's evidence a Codex name not running is gone only when it is ended", () => {
		const result = view({
			listed: [
				listed("forge-cdx-1", { codex: true }),
				listed("forge-cdx-2", { codex: true }),
				listed("forge-cdx-3", { codex: true }),
				listed("forge-build-1"),
			],
			running: [{ ...running("forge-cdx-3"), harness: "codex" }],
			sources: { claude: { available: true }, codex: { available: true } },
			core: { available: true, ended: new Set(["forge-cdx-2"]) },
		});
		expect(result.ok).toEqual(["forge-cdx-3"]);
		expect(result.gone.map(({ name }) => name)).toEqual([
			"forge-cdx-2",
			"forge-build-1",
		]);
		expect(result.unchecked.map(({ name, reason }) => [name, reason])).toEqual([
			["forge-cdx-1", "no terminal of this core shows it running"],
		]);
		expect(result.drift.map(({ code, name }) => [code, name])).toEqual([
			["session-gone", "forge-cdx-2"],
			["session-gone", "forge-build-1"],
		]);
	});

	// AG4: an agy name is gone only on proof of its end, never on absence.
	test("with core's evidence an agy name not running is gone only when it is ended", () => {
		const agy = { antigravity: true } as const;
		const result = view({
			listed: [
				listed("forge-agy-1", agy),
				listed("forge-agy-2", agy),
				listed("forge-agy-3", agy),
				listed("forge-agy-4", agy),
			],
			running: [{ ...running("forge-agy-3"), harness: "antigravity" }],
			sources: {
				claude: { available: true },
				antigravity: { available: true },
			},
			silentTerminals: new Map([["forge-agy-4", "t9"]]),
			core: { available: true, ended: new Set(["forge-agy-2"]) },
		});
		expect(result.ok).toEqual(["forge-agy-3"]);
		expect(result.gone.map(({ name }) => name)).toEqual(["forge-agy-2"]);
		expect(result.unchecked.map(({ name, reason }) => [name, reason])).toEqual([
			["forge-agy-1", "no terminal of this core shows it running"],
			["forge-agy-4", "its terminal t9 reports no status"],
		]);
		expect(result.drift.map(({ code, name }) => [code, name])).toEqual([
			["session-gone", "forge-agy-2"],
		]);
	});

	// AG5: where nothing reads Antigravity, an agy name is unchecked.
	test("an agy name with no Antigravity source is unchecked, not gone", () => {
		const result = view({
			listed: [listed("forge-agy-1", { antigravity: true })],
		});
		expect(result.gone).toEqual([]);
		expect(result.drift).toEqual([]);
		expect(result.unchecked.map(({ name, reason }) => [name, reason])).toEqual([
			["forge-agy-1", "source not read here"],
		]);
	});

	// AG8: a Claude line that says agy and never Claude reads as an agy line;
	// what a source shows running stays live all the same.
	test("a running name on an agy line is live though Antigravity is not read", () => {
		const result = view({
			listed: [listed("forge-1", { antigravity: true })],
			running: [running("forge-1")],
		});
		expect(result.ok).toEqual(["forge-1"]);
		expect(result.unchecked).toEqual([]);
	});

	test("with core unavailable a Claude name not running takes core's reason", () => {
		const reason = "terminal.list failed: a record has no address";
		const result = view({
			listed: [listed("forge-build-1"), listed("forge-build-2")],
			running: [running("forge-build-2")],
			core: { available: false, reason },
		});
		expect(result.ok).toEqual(["forge-build-2"]);
		expect(result.gone).toEqual([]);
		expect(result.drift).toEqual([]);
		expect(result.unchecked.map(({ name, reason }) => [name, reason])).toEqual([
			["forge-build-1", reason],
		]);
	});
});
