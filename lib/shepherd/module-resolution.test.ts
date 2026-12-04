import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { moduleCatalog, resolveModules } from "./module-resolution";
import { packageAccess } from "./package-access";
import type { PackageLocation } from "./package-resolution";
import { makeTree, packageText } from "./test-support";

const cleanups: Array<() => void> = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});
export function moduleText(name: string, extra = "", body = `${name} body\n`) {
	return `---\nname: ${name}\ntype: domain\ndescription: ${name} rules\nbudget: 10\n${extra}---\n${body}`;
}
function launch(
	files: Record<string, string>,
	tokens: string,
	symlinks: Record<string, string> = {},
) {
	const tree = makeTree(
		{
			"parent/.shepherd/charter.md": "",
			"parent/child/.shepherd/charter.md": `Modules: ${tokens}\n`,
			...files,
		},
		{ symlinks },
	);
	cleanups.push(tree.cleanup);
	const catalog = moduleCatalog(join(tree.root, "parent/child"));
	return { catalog, ...resolveModules(catalog) };
}
const provider = (name: string, extra = "") =>
	moduleText(name, `provides: craft\n${extra}`);
test("defaults, explicit alternatives and slot-plus-name preserve layer order", () => {
	for (const [token, expected] of [
		["craft", "base.md"],
		["alt", "alt.md"],
		["craft, alt", "alt.md"],
	]) {
		const r = launch(
			{
				"parent/.shepherd/integrations/base.md": provider(
					"base",
					"default: true\n",
				),
				"parent/child/.shepherd/integrations/alt.md": provider("alt"),
			},
			token ?? "",
		);
		expect(r.problems).toEqual([]);
		expect(r.selected.map((m) => m.name)).toEqual([
			"inter-agent.md",
			"nested.md",
			expected ?? "",
		]);
	}
});
test("conflicts suppress only affected slot; unknown tokens keep software", () => {
	for (const token of ["craft", "base, alt"]) {
		const r = launch(
			{
				"parent/.shepherd/integrations/base.md": provider(
					"base",
					"default: true\n",
				),
				"parent/child/.shepherd/integrations/alt.md": provider(
					"alt",
					"default: true\n",
				),
			},
			`${token}, software, docs`,
		);
		expect(r.problems.map((p) => p.code)).toEqual([
			"module-slot-conflict",
			"module-token-unknown",
		]);
		expect(r.selected.map((m) => m.package?.name)).toContain("software");
		expect(r.selected.some((m) => m.metadata?.provides === "craft")).toBe(
			false,
		);
	}
});
test("ineligible explicit providers and missing defaults are unresolved", () => {
	for (const token of ["craft", "alt"]) {
		const r = launch(
			{
				"parent/child/.shepherd/integrations/alt.md": provider(
					"alt",
					"applies-when:\n  has-children: true\n",
				),
			},
			token,
		);
		expect(r.problems[0]?.code).toBe("module-slot-unresolved");
		expect(r.selected.some((m) => m.name === "alt.md")).toBe(false);
	}
});
test("publication precedes filtering and providers satisfy charter predicate", () => {
	const r = launch(
		{
			"parent/.shepherd/integrations/inactive.md": moduleText(
				"inactive",
				"applies-when:\n  has-children: true\n",
			),
			"parent/child/.shepherd/integrations/alt.md": moduleText(
				"alt",
				"provides: software\napplies-when:\n  charter-declares: software\n",
			),
		},
		"alt",
	);
	expect(r.selected.map((m) => m.name)).toEqual([
		"inter-agent.md",
		"nested.md",
		"alt.md",
	]);
});
test("duplicate nonproviders load; ambiguous explicit providers fail; realpath dedupe first", () => {
	const files = {
		"parent/.shepherd/integrations/base.md": moduleText("base"),
		"parent/child/.shepherd/integrations/base.md": moduleText("base"),
	};
	expect(
		launch(files, "base").selected.filter((m) => m.name === "base.md"),
	).toHaveLength(2);
	const providers = Object.fromEntries(
		Object.keys(files).map((path) => [
			path,
			provider("base", "default: true\n"),
		]),
	);
	expect(launch(providers, "base").problems[0]?.code).toBe(
		"module-slot-conflict",
	);
	delete providers["parent/child/.shepherd/integrations/base.md"];
	const r = launch(providers, "craft", {
		"parent/child/.shepherd/integrations/base.md":
			"parent/.shepherd/integrations/base.md",
	});
	expect(r.problems).toEqual([]);
	expect(r.selected.filter((m) => m.name === "base.md")).toHaveLength(1);
});
test("slot name wins over same-name provider and unrequested providers remain out", () => {
	const files = {
		"parent/child/.shepherd/integrations/craft.md": provider("craft"),
		"parent/child/.shepherd/integrations/alt.md": provider(
			"alt",
			"default: true\n",
		),
	};
	expect(launch(files, "craft").selected.at(-1)?.name).toBe("alt.md");
	expect(launch(files, "").selected.some((m) => m.metadata?.provides)).toBe(
		false,
	);
});

test("deduped local copies do not duplicate inherited degradation problems", async () => {
	const r = launch(
		{
			"parent/.shepherd/integrations/bad.md": moduleText("bad").replace(
				"budget: 10",
				"budget: x",
			),
		},
		"",
		{
			"parent/child/.shepherd/integrations/bad.md":
				"parent/.shepherd/integrations/bad.md",
		},
	);
	expect(r.problems).toHaveLength(1);
	expect(r.problems[0]?.file).toBe(
		r.catalog.candidates.find((m) => m.layer === "inherited")?.source ?? "",
	);
	expect(r.problems[0]?.message).toContain("stripped body loaded ungated");
	expect(r.selected.filter((m) => m.name === "bad.md")).toHaveLength(1);
	const { moduleFindings } = await import("./check-modules");
	expect(
		moduleFindings(
			r.catalog,
			join(r.catalog.enclosing ?? "", "child/.shepherd"),
		),
	).toContainEqual(
		expect.objectContaining({
			code: "module-duplicate",
			message:
				"local bad.md is the same file as the inherited module; it is skipped at launch",
		}),
	);
});

test("ambiguous provider name lists the same-named nonprovider too", () => {
	const r = launch(
		{
			"parent/.shepherd/integrations/alt.md": moduleText("alt"),
			"parent/child/.shepherd/integrations/alt.md": provider("alt"),
		},
		"alt",
	);
	const conflict = r.problems.find((p) => p.code === "module-slot-conflict");
	expect(conflict?.message).toContain("explicit provider name is ambiguous");
	for (const m of r.catalog.candidates.filter((m) => m.name === "alt.md"))
		expect(conflict?.message).toContain(m.source);
	expect(r.selected.some((m) => m.metadata?.provides === "craft")).toBe(false);
});

// `applies-when.host` holds in a workspace's and an enclosing workspace's
// integration module: it loads only on the host it names, and outside both
// hosts neither loads.
test("a host predicate loads a local or inherited module only on its host", () => {
	const tree = makeTree({
		"parent/.shepherd/charter.md": "",
		"parent/.shepherd/integrations/shared-core.md": moduleText(
			"shared-core",
			"applies-when:\n  host: core\n",
		),
		"parent/child/.shepherd/charter.md": "",
		"parent/child/.shepherd/integrations/local-core.md": moduleText(
			"local-core",
			"applies-when:\n  host: core\n",
		),
		"parent/child/.shepherd/integrations/local-tui.md": moduleText(
			"local-tui",
			"applies-when:\n  host: tui\n",
		),
	});
	cleanups.push(tree.cleanup);
	const cwd = join(tree.root, "parent/child");
	const loaded = (host?: "tui" | "core" | "none") => {
		const catalog = moduleCatalog(cwd, undefined, false, undefined, host);
		expect(catalog.host).toBe(host ?? "none");
		const { selected, problems } = resolveModules(catalog);
		expect(problems).toEqual([]);
		return selected.filter((m) => m.layer !== "builtin").map((m) => m.name);
	};
	expect(loaded("core")).toEqual(["shared-core.md", "local-core.md"]);
	expect(loaded("tui")).toEqual(["local-tui.md"]);
	expect(loaded("none")).toEqual([]);
	expect(loaded()).toEqual([]);
});

// Package selection is the same on every host: the name of a built-in that
// carries `applies-when.host` (`herdr`) is reserved as a slot on every host,
// loaded there or not, so a launch's resolution and package selection, which
// passes no host, refuse the slot alike.
test("a host module's name is a reserved slot on every host, and package selection agrees", () => {
	const tree = makeTree({
		"base/squat/MODULE.md": packageText(
			"squat",
			"provides: herdr\ndefault: true\n",
			"SQUAT BODY\n",
		).replace("charter-declares: squat", "charter-declares: herdr"),
		"base/mail/MODULE.md": packageText("mail", "", "MAIL BODY\n"),
		"ws/.shepherd/charter.md": "Modules: herdr\n",
		"plain/.shepherd/charter.md": "Modules: mail\n",
	});
	cleanups.push(tree.cleanup);
	const locations: PackageLocation[] = [
		{ dir: join(tree.root, "base"), layer: "builtin" },
	];
	const squat = join(tree.root, "base/squat/MODULE.md");
	for (const host of ["tui", "core", "none"] as const) {
		const reserved = resolveModules(
			moduleCatalog(join(tree.root, "ws"), undefined, false, locations, host),
		);
		expect(
			reserved.problems.map((p) => `${p.file}: ${p.code}: ${p.message}`),
		).toEqual([
			`charter.md: module-slot-conflict: slot "herdr": takes the name of module herdr; candidates: ${squat}; no provider loaded`,
		]);
		expect(reserved.selected.some((m) => m.package)).toBe(false);
		expect(reserved.selected.some((m) => m.name === "herdr.md")).toBe(
			host === "tui",
		);
		const plain = resolveModules(
			moduleCatalog(
				join(tree.root, "plain"),
				undefined,
				false,
				locations,
				host,
			),
		);
		expect(plain.problems).toEqual([]);
		expect(plain.selected.map((m) => m.package?.name ?? m.name)).toContain(
			"mail",
		);
	}
	const access = (name: string, ws: string) =>
		packageAccess(name, join(tree.root, ws), "tools", ws, () => locations).kind;
	expect(access("squat", "ws")).toBe("refused");
	expect(access("mail", "plain")).toBe("selected");
});

// The core module's name is reserved as a slot the same way: a charter that
// requests slot `herdr-core` gets a slot conflict on every host, and package
// selection refuses the provider alike.
test("the core module's name is a reserved slot on every host, and package selection agrees", () => {
	const tree = makeTree({
		"base/squat/MODULE.md": packageText(
			"squat",
			"provides: herdr-core\ndefault: true\n",
			"SQUAT BODY\n",
		).replace("charter-declares: squat", "charter-declares: herdr-core"),
		"ws/.shepherd/charter.md": "Modules: herdr-core\n",
	});
	cleanups.push(tree.cleanup);
	const locations: PackageLocation[] = [
		{ dir: join(tree.root, "base"), layer: "builtin" },
	];
	const squat = join(tree.root, "base/squat/MODULE.md");
	for (const host of ["tui", "core", "none"] as const) {
		const reserved = resolveModules(
			moduleCatalog(join(tree.root, "ws"), undefined, false, locations, host),
		);
		expect(
			reserved.problems.map((p) => `${p.file}: ${p.code}: ${p.message}`),
		).toEqual([
			`charter.md: module-slot-conflict: slot "herdr-core": takes the name of module herdr-core; candidates: ${squat}; no provider loaded`,
		]);
		expect(reserved.selected.some((m) => m.package)).toBe(false);
		expect(reserved.selected.some((m) => m.name === "herdr-core.md")).toBe(
			host === "core",
		);
	}
	expect(
		packageAccess(
			"squat",
			join(tree.root, "ws"),
			"tools",
			"ws",
			() => locations,
		).kind,
	).toBe("refused");
});

// The reserve holds on every layer: a workspace's or an enclosing
// workspace's module that carries `applies-when.host` reserves its name as a
// slot on every host, loaded there or not, and package selection agrees.
test("a local host module's name is a reserved slot on every host, and package selection agrees", () => {
	for (const [ws, enclosing, integrations] of [
		["ws", undefined, "ws"],
		["parent/ws", "parent", "parent"],
	] as const) {
		const tree = makeTree({
			"base/post/MODULE.md": packageText(
				"post",
				"provides: mail\ndefault: true\n",
				"POST BODY\n",
			).replace("charter-declares: post", "charter-declares: mail"),
			[`${ws}/.shepherd/charter.md`]: "Modules: mail\n",
			[`${integrations}/.shepherd/integrations/mail.md`]: moduleText(
				"mail",
				"applies-when:\n  host: tui\n",
			),
		});
		cleanups.push(tree.cleanup);
		const locations: PackageLocation[] = [
			{ dir: join(tree.root, "base"), layer: "builtin" },
		];
		const post = join(tree.root, "base/post/MODULE.md");
		for (const host of ["tui", "core", "none"] as const) {
			const r = resolveModules(
				moduleCatalog(
					join(tree.root, ws),
					enclosing && join(tree.root, enclosing),
					false,
					locations,
					host,
				),
			);
			expect(
				r.problems.map((p) => `${p.file}: ${p.code}: ${p.message}`),
			).toEqual([
				`charter.md: module-slot-conflict: slot "mail": takes the name of module mail; candidates: ${post}; no provider loaded`,
			]);
			expect(r.selected.some((m) => m.package)).toBe(false);
			expect(r.selected.some((m) => m.name === "mail.md")).toBe(host === "tui");
		}
		expect(
			packageAccess("post", join(tree.root, ws), "tools", ws, () => locations)
				.kind,
		).toBe("refused");
	}
});

// No host module takes part in a slot: a local provider that carries
// `applies-when.host` is a schema problem, so the slot's default is the same
// on every host and package selection agrees.
test("a host predicate beside provides fills a slot the same way on every host", () => {
	const tree = makeTree({
		"base/pkgterm/MODULE.md": packageText(
			"pkgterm",
			"provides: term\ndefault: true\n",
			"PKGTERM BODY\n",
		).replace("charter-declares: pkgterm", "charter-declares: term"),
		"ws/.shepherd/charter.md": "Modules: term\n",
		"ws/.shepherd/integrations/tuiterm.md": moduleText(
			"tuiterm",
			"provides: term\ndefault: true\napplies-when:\n  host: tui\n",
		),
	});
	cleanups.push(tree.cleanup);
	const locations: PackageLocation[] = [
		{ dir: join(tree.root, "base"), layer: "builtin" },
	];
	for (const host of ["tui", "core", "none"] as const) {
		const r = resolveModules(
			moduleCatalog(join(tree.root, "ws"), undefined, false, locations, host),
		);
		expect(r.problems.map((p) => `${p.code}: ${p.message}`)).toEqual([
			"module-schema: applies-when.host: not allowed beside provides: a slot is filled the same way on every terminal host; stripped body loaded ungated",
		]);
		expect(r.selected.map((m) => m.package?.name)).toContain("pkgterm");
	}
	expect(
		packageAccess(
			"pkgterm",
			join(tree.root, "ws"),
			"tools",
			"ws",
			() => locations,
		).kind,
	).toBe("selected");
});
