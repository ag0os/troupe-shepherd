import { createConnection } from "node:net";

/** A JSON-RPC 2.0 reply from the core: a result or an error, never both. */
export type CoreReply =
	| { jsonrpc: "2.0"; id: number; result: unknown }
	| { jsonrpc: "2.0"; id: number; error: unknown };

/** How long a connect may take, and then how long the reply may take. */
export const CORE_TIMEOUT_MS = 1000;

const REQUEST_ID = 1;
const MAX_REPLY_BYTES = 1 << 20;

function asReply(line: string): CoreReply {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		throw new Error("the reply is not JSON");
	}
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw new Error("the reply is not a JSON-RPC object");
	const reply = value as Record<string, unknown>;
	if (reply.jsonrpc !== "2.0") throw new Error("the reply is not JSON-RPC 2.0");
	if (reply.id !== REQUEST_ID)
		throw new Error("the reply does not answer the request");
	if ("result" in reply === "error" in reply)
		throw new Error("the reply has neither a result nor an error alone");
	return reply as CoreReply;
}

/**
 * Sends one JSON-RPC 2.0 request with parameters by name to a Unix socket,
 * one message per line, and reads one reply line. Rejects when the socket is
 * absent, refuses, times out or answers anything but a reply to this request.
 */
export function coreRequest(
	socket: string,
	method: string,
	params: Record<string, unknown>,
	timeoutMs: number = CORE_TIMEOUT_MS,
): Promise<CoreReply> {
	return new Promise((resolve, reject) => {
		const connection = createConnection({ path: socket });
		let buffer = "";
		let settled = false;
		const settle = (outcome: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			connection.destroy();
			outcome();
		};
		const fail = (message: string) =>
			settle(() => reject(new Error(`${socket}: ${message}`)));
		const answer = (line: string) => {
			try {
				const reply = asReply(line);
				settle(() => resolve(reply));
			} catch (error) {
				fail((error as Error).message);
			}
		};
		let timer = setTimeout(() => fail("no connection in time"), timeoutMs);
		connection.setEncoding("utf8");
		connection.on("connect", () => {
			clearTimeout(timer);
			timer = setTimeout(() => fail("no reply in time"), timeoutMs);
			connection.write(
				`${JSON.stringify({ jsonrpc: "2.0", id: REQUEST_ID, method, params })}\n`,
			);
		});
		connection.on("data", (chunk: string) => {
			buffer += chunk;
			const end = buffer.indexOf("\n");
			if (end >= 0) answer(buffer.slice(0, end));
			else if (buffer.length > MAX_REPLY_BYTES) fail("the reply is too long");
		});
		connection.on("error", (error) => fail(error.message));
		connection.on("close", () => {
			if (buffer.trim() === "") fail("closed without a reply");
			else answer(buffer);
		});
	});
}
