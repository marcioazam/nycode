// A minimal Debug Adapter Protocol server for the dap extension tests: stops at the first
// breakpoint, steps one line per `next`, prints and terminates on `continue`.
let seq = 1;
let line = 0;
let buffer = Buffer.alloc(0);
let breakpoints = [];

const send = (message) => {
	const body = Buffer.from(JSON.stringify({ seq: seq++, ...message }));
	process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
	process.stdout.write(body);
};
const respond = (request, body = {}) =>
	send({ type: "response", request_seq: request.seq, success: true, command: request.command, body });
const event = (name, body = {}) => send({ type: "event", event: name, body });

function handle(request) {
	switch (request.command) {
		case "initialize":
			respond(request, { supportsConfigurationDoneRequest: true });
			event("initialized");
			break;
		case "setBreakpoints":
			breakpoints = request.arguments.breakpoints.map((b) => b.line);
			respond(request, { breakpoints: breakpoints.map((l) => ({ verified: true, line: l })) });
			break;
		case "configurationDone":
			respond(request);
			line = breakpoints[0] ?? 1;
			event("stopped", { reason: "breakpoint", threadId: 7 });
			break;
		case "launch":
			// A malformed frame and a reverse request the client must answer and survive.
			process.stdout.write("Content-Length: 5\r\n\r\n{bad}");
			send({ type: "request", command: "runInTerminal", arguments: { args: ["x"] } });
			respond(request);
			break;
		case "threads":
			respond(request, { threads: [{ id: 7, name: "main" }] });
			break;
		case "stackTrace":
			respond(request, { stackFrames: [{ id: 100, name: "main", line, source: { path: "/w/app.py" } }] });
			break;
		case "scopes":
			respond(request, { scopes: [{ name: "Locals", variablesReference: 5 }] });
			break;
		case "variables":
			respond(request, { variables: [{ name: "total", value: String(line * 10), type: "int" }] });
			break;
		case "evaluate":
			if (request.arguments.expression === "crash") process.exit(3);
			if (request.arguments.expression === "fail") {
				send({ type: "response", request_seq: request.seq, success: false, command: "evaluate", message: "name error" });
				break;
			}
			respond(request, { result: `eval(${request.arguments.expression})@${line}`, type: "str" });
			break;
		case "next":
			respond(request);
			line++;
			event("stopped", { reason: "step", threadId: 7 });
			break;
		case "continue":
			respond(request);
			event("output", { output: "done\n" });
			event("terminated");
			break;
		case "disconnect":
			respond(request);
			process.exit(0);
			break;
		default:
			send({ type: "response", request_seq: request.seq, success: false, command: request.command, message: "unknown" });
	}
}

process.stdin.on("data", (chunk) => {
	buffer = Buffer.concat([buffer, chunk]);
	for (;;) {
		const end = buffer.indexOf("\r\n\r\n");
		if (end < 0) return;
		const length = Number(/Content-Length: (\d+)/.exec(buffer.subarray(0, end).toString())[1]);
		if (buffer.length < end + 4 + length) return;
		const message = JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString());
		buffer = buffer.subarray(end + 4 + length);
		handle(message);
	}
});
