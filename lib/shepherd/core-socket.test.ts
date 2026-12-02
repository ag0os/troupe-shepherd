import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { CORE_TIMEOUT_MS, coreRequest } from "./core-socket";

// A scratch Unix socket under /tmp: a macOS socket path holds at most 104 bytes,
// and the per user temporary directory there is long. No test reaches a real core.
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
});

function scratch(): string {
	const dir = mkdtempSync(join("/tmp", "hcs-"));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

/** Serves a scratch socket; `onLine` gets each request line and the connection. */
async function serve(
	onLine: (line: string, connection: Socket) => void,
): Promise<{ path: string; lines: string[] }> {
	const path = join(scratch(), "c.sock");
	const lines: string[] = [];
	const connections = new Set<Socket>();
	const server: Server = createServer((connection) => {
		connections.add(connection);
		connection.setEncoding("utf8");
		let buffer = "";
		connection.on("error", () => {});
		connection.on("data", (chunk: string) => {
			buffer += chunk;
			let end = buffer.indexOf("\n");
			while (end >= 0) {
				const line = buffer.slice(0, end);
				buffer = buffer.slice(end + 1);
				lines.push(line);
				onLine(line, connection);
				end = buffer.indexOf("\n");
			}
		});
	});
	await new Promise<void>((resolve) => server.listen(path, resolve));
	cleanups.push(
		() =>
			new Promise<void>((resolve) => {
				for (const connection of connections) connection.destroy();
				server.close(() => resolve());
			}),
	);
	return { path, lines };
}

function reply(id: unknown, body: Record<string, unknown>) {
	return `${JSON.stringify({ jsonrpc: "2.0", id, ...body })}\n`;
}

describe("one request and one reply over a Unix socket", () => {
	test("sends JSON-RPC 2.0 with parameters by name as one line and returns the result", async () => {
		const core = await serve((line, connection) => {
			const request = JSON.parse(line);
			connection.write(
				reply(request.id, { result: { address: "t1k", state: "live" } }),
			);
		});
		const answer = await coreRequest(core.path, "terminal.get", {
			terminal: "t1k",
		});
		expect(answer).toEqual({
			jsonrpc: "2.0",
			id: 1,
			result: { address: "t1k", state: "live" },
		});
		expect(core.lines.map((line) => JSON.parse(line))).toEqual([
			{
				jsonrpc: "2.0",
				id: 1,
				method: "terminal.get",
				params: { terminal: "t1k" },
			},
		]);
	});

	test("an error reply is an answer, returned as it came", async () => {
		const core = await serve((_line, connection) =>
			connection.write(reply(1, { error: { code: -32602, message: "no" } })),
		);
		expect(
			await coreRequest(core.path, "terminal.get", { terminal: "t9" }),
		).toEqual({
			jsonrpc: "2.0",
			id: 1,
			error: { code: -32602, message: "no" },
		});
	});

	test("a reply that arrives in pieces, or closes without a final newline, is read whole", async () => {
		const pieces = await serve((_line, connection) => {
			const text = reply(1, { result: { state: "live" } });
			connection.write(text.slice(0, 7));
			setTimeout(() => connection.write(text.slice(7)), 20);
		});
		expect(await coreRequest(pieces.path, "terminal.get", {})).toMatchObject({
			result: { state: "live" },
		});
		const unterminated = await serve((_line, connection) =>
			connection.end(reply(1, { result: null }).trimEnd()),
		);
		expect(
			await coreRequest(unterminated.path, "terminal.get", {}),
		).toMatchObject({ result: null });
	});
});

describe("a socket that does not answer rejects, so the caller can try the next", () => {
	test("an absent socket rejects", async () => {
		const path = join(scratch(), "absent.sock");
		await expect(coreRequest(path, "terminal.get", {})).rejects.toThrow(path);
	});

	test("a path that is not a listening socket rejects", async () => {
		const path = join(scratch(), "plain.sock");
		writeFileSync(path, "");
		await expect(coreRequest(path, "terminal.get", {})).rejects.toThrow(path);
	});

	test("a socket that accepts and never replies rejects after one second", async () => {
		expect(CORE_TIMEOUT_MS).toBe(1000);
		const core = await serve(() => {});
		const started = performance.now();
		await expect(coreRequest(core.path, "terminal.get", {})).rejects.toThrow(
			"no reply in time",
		);
		const elapsed = performance.now() - started;
		expect(elapsed).toBeGreaterThanOrEqual(950);
		expect(elapsed).toBeLessThan(3000);
		expect(core.lines).toHaveLength(1);
	});

	test("a socket that closes without a reply rejects", async () => {
		const core = await serve((_line, connection) => connection.end());
		await expect(coreRequest(core.path, "terminal.get", {})).rejects.toThrow(
			"closed without a reply",
		);
	});

	test("a reply that is not a JSON-RPC 2.0 answer to this request rejects", async () => {
		const others = [
			"hello\n",
			"[1]\n",
			`${JSON.stringify({ jsonrpc: "1.0", id: 1, result: {} })}\n`,
			reply(2, { result: {} }),
			reply(1, {}),
			reply(1, { result: {}, error: {} }),
			`${JSON.stringify({ jsonrpc: "2.0", method: "event", params: {} })}\n`,
		];
		for (const text of others) {
			const core = await serve((_line, connection) => connection.write(text));
			await expect(coreRequest(core.path, "terminal.get", {})).rejects.toThrow(
				core.path,
			);
		}
	});
});
