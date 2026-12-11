/**
 * The Herdr reporter must not announce a completion while a background
 * subagent still runs: Pi settles between the launch and the result, and Herdr
 * turns `working -> idle|done` into a "finished" push.
 */

import assert from "node:assert/strict";
import net from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const socketPath = join(mkdtempSync(join(tmpdir(), "herdr-state-")), "herdr.sock");
process.env.HERDR_ENV = "1";
process.env.HERDR_PANE_ID = "w1:p1";
process.env.HERDR_SOCKET_PATH = socketPath;

const extensionUrl = new URL("../agent/extensions/herdr-agent-state.ts", import.meta.url);

/** Every `pane.report_agent` state the extension sent, in order. */
const reported = [];

const server = net.createServer((socket) => {
  let buffer = "";
  socket.on("data", (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const request = JSON.parse(line);
      if (request.method === "pane.report_agent") reported.push(request.params.state);
    }
    socket.write("{}\n");
  });
});
await new Promise((resolve) => server.listen(socketPath, resolve));

function fakePi() {
  const handlers = new Map();
  const listeners = new Map();
  return {
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(handler);
    },
    events: {
      on(channel, handler) {
        if (!listeners.has(channel)) listeners.set(channel, []);
        listeners.get(channel).push(handler);
        return () => {};
      },
    },
    emit(event, payload, ctx) {
      for (const handler of handlers.get(event) ?? []) handler(payload, ctx);
    },
    emitBus(channel, payload) {
      for (const listener of listeners.get(channel) ?? []) listener(payload);
    },
  };
}

const tuiContext = { mode: "tui", isIdle: () => true };

async function settle(ms = 60) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function register() {
  const { default: registerAgentState } = await import(extensionUrl);
  const pi = fakePi();
  registerAgentState(pi);
  pi.emit("session_start", { reason: "new" }, tuiContext);
  await settle();
  reported.length = 0; // the session's opening report is not under test
  return pi;
}

test("a live background subagent keeps the pane working after the parent settles", async () => {
  const pi = await register();
  pi.emitBus("subagent:async-started", { id: "run-1" });
  pi.emit("agent_start", {}, tuiContext);
  pi.emit("agent_settled", { aborted: false }, tuiContext);
  await settle();

  assert.equal(reported.at(-1), "working", "the subagent result has not arrived yet");
  assert.equal(reported.includes("idle"), false);
});

test("the drained run reports idle once nothing else is running", async () => {
  const pi = await register();
  pi.emitBus("subagent:async-started", { id: "run-1" });
  pi.emit("agent_start", {}, tuiContext);
  pi.emit("agent_settled", { aborted: false }, tuiContext);
  pi.emitBus("subagent:async-complete", { runId: "run-1" });
  await settle(400);

  assert.equal(reported.at(-1), "idle");
});

test("a completion that wakes a turn does not report idle in between", async () => {
  const pi = await register();
  pi.emitBus("subagent:async-started", { id: "run-1" });
  pi.emit("agent_start", {}, tuiContext);
  pi.emit("agent_settled", { aborted: false }, tuiContext);
  pi.emit("agent_start", {}, tuiContext);
  pi.emitBus("subagent:async-complete", { runId: "run-1" });
  await settle(400);

  assert.equal(reported.includes("idle"), false, "the wake turn owns the next report");

  pi.emit("agent_settled", { aborted: false }, tuiContext);
  await settle();
  assert.equal(reported.at(-1), "idle");
});

test("a wake turn that has queued its message is not announced as idle", async () => {
  const pi = await register();
  let pending = false;
  const ctx = { mode: "tui", isIdle: () => true, hasPendingMessages: () => pending };

  pi.emitBus("subagent:async-started", { id: "run-1" });
  pi.emit("agent_start", {}, ctx);
  pi.emit("agent_settled", { aborted: false }, ctx);

  // The result lands and queues the wake turn before that turn's run starts.
  pending = true;
  pi.emitBus("subagent:async-complete", { runId: "run-1" });
  await settle(400);

  assert.equal(reported.includes("idle"), false, "the queued wake turn owns the report");

  pending = false;
  pi.emit("agent_start", {}, ctx);
  pi.emit("agent_settled", { aborted: false }, ctx);
  await settle(400);
  assert.equal(reported.at(-1), "idle");
});

test("only the last drained run releases the pane", async () => {
  const pi = await register();
  pi.emitBus("subagent:async-started", { id: "run-1" });
  pi.emitBus("subagent:async-started", { id: "run-2" });
  pi.emit("agent_start", {}, tuiContext);
  pi.emit("agent_settled", { aborted: false }, tuiContext);
  pi.emitBus("subagent:async-complete", { id: "run-1" });
  await settle(400);

  assert.equal(reported.at(-1), "working", "one run is still live");

  pi.emitBus("subagent:async-complete", { id: "run-2" });
  await settle(400);
  assert.equal(reported.at(-1), "idle");
});

after(() => {
  server.close();
});
