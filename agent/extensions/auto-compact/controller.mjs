
import { statSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";

export const DEFAULT_THRESHOLD_PERCENT = 40;
// Models whose cost carries request-wide input pricing tiers (e.g. gpt-6.1-sol doubles
// every rate above 272k input tokens) get their check threshold capped to the tier
// boundary, minus this margin, so the check starts before the price step instead of after.
export const COST_TIER_SAFETY_TOKENS = 16_384;
// The check is injected transiently into a model request that was going to happen
// anyway; Pi restores the transcript afterwards, so the model only sees it on the
// turns it is injected. Re-injecting on every turn (still at most once per turn)
// keeps it present at whichever turn turns out to be the natural checkpoint.
// Set to 3 to emit it only every third turn (cheaper, but leaves blind windows).
const HINT_INTERVAL_TURNS = 1;
const STATUS_KEY = "auto-compact";
const COMPACTION_CALLBACK_TIMEOUT_MS = 120_000;
const SUBAGENT_STATUS_TIMEOUT_MS = 10_000;
let subagentStatusRequestId = 0;

// Every model-facing wording lives here: the mid-turn hint, the pre-turn judgment and the
// tool's own description/guidelines must agree, so they are edited in one place.
const MODEL_TEXT = {
  midTurnCheck: (percent) => `[Pi auto-compact check] Context usage is ${percent.toFixed(1)}% of the model window. Compact only at a natural checkpoint: a coherent unit of work is done, nothing is pending (no running tool, delegated work, queued message, or decision awaiting the user), the goal, key decisions, constraints, and next action would survive summarization, and the overall task still has remaining work. An explicit approval of a settled plan can itself be a safe checkpoint; a request whose authorization is still pending or ambiguous is not. If all of that holds, call request_compaction once before you stop; compaction runs when this run settles and the task then continues automatically. Otherwise keep working, or stop normally if the task is finished.`,
  preTurnCheck: (percent, input) => `[Pi pre-turn compact check] Context usage (${percent.toFixed(1)}% of the model window) is above the active auto-compact threshold. A user request is held and is delivered after this decision — do not perform it here. It is:\n\n${input}\n\nPi has already checked the threshold. Decide whether a summary can preserve what the held request needs, not whether compaction is worth it. The held request is the next work, even when the prior task is finished. Call request_compaction exactly once as your sole output if the held request is independent or can proceed from a summary without losing needed context or repeating work. Reply only SKIP-COMPACTION if the request answers an ongoing interview, a relevant choice or authorization is unresolved, work or a decision is pending, or safe continuation is uncertain. Explicit approval of a settled plan can be a safe boundary. Pi rechecks safety before committing.`,
  toolDescription: `Queue context compaction for Pi's final pre-settlement boundary. Call once as the only tool in the batch when context usage is strictly above the active auto-compact threshold, the active check identifies a safe boundary and nothing is pending. Pi commits the compaction and continuation drafts before continuing. Do not call it to wrap up a finished task, at the threshold or below, when auto-compact is off, or with unknown usage.`,
  toolGuidelines: [
    "Call request_compaction at most once per run, as the only tool in its batch, and only when the injected Pi runtime check reports context usage strictly above the active auto-compact threshold and the active check identifies a safe checkpoint. In mid-turn checks a coherent unit must be complete and substantial work must remain; in pre-turn checks the held request is the next work. The tool ends the current run so the extension can prepare a compaction draft at Pi's final pre-settlement boundary; Pi commits it before continuing.",
    "Do not call it to wrap up a finished task: compaction is followed by an automatic continue, which is only useful when more work remains. A held pre-turn request is work that remains.",
    "Call it alone, not alongside other tools; Pi only ends the run when every tool in the batch opts into termination.",
    "Before calling, confirm no tool is running, no delegated work or supervisor decision is pending, and no queued message exists. An explicit approval of a settled plan may be a safe checkpoint; pending or ambiguous authorization is not. Ensure the goal, key decisions, constraints, and next action can survive summarization.",
    "At or below the active threshold, when auto-compact is off, with unknown usage, or if the tool declines, keep working.",
  ],
};

function askMessage(percent) {
  return {
    role: "user",
    content: [{ type: "text", text: MODEL_TEXT.midTurnCheck(percent) }],
    timestamp: Date.now(),
  };
}

// The held user request starts its own run, so nothing competes with this decision:
// the request is data here, not a pending commitment to serve.
export function judgmentMessage(percent, input) {
  return MODEL_TEXT.preTurnCheck(percent, input);
}

// Percent of the window at which a model's cheapest pricing tier stops applying.
function tierThresholdPercent(model, contextWindow) {
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return undefined;
  const tiers = model?.cost?.tiers;
  if (!Array.isArray(tiers)) return undefined;
  const boundaries = tiers
    .map((tier) => tier?.inputTokensAbove)
    .filter((tokens) => Number.isFinite(tokens) && tokens > 0);
  if (boundaries.length === 0) return undefined;
  return ((Math.min(...boundaries) - COST_TIER_SAFETY_TOKENS) / contextWindow) * 100;
}

export function createAutoCompactController({
  thresholdPercent: configuredThresholdPercent = DEFAULT_THRESHOLD_PERCENT,
  costTiersOverride = true,
} = {}) {
  let thresholdPercent = configuredThresholdPercent;
  let enabled = true;
  let pending = false;
  let lastAskTurn = -Infinity;
  let turnIndex = 0;
  let judging = false;

  // The configured threshold, capped by the model's cost-tier boundary when that cap
  // applies. The cap can only make the check earlier, never later.
  const thresholdState = (ctx, usage = ctx.getContextUsage()) => {
    const tierCap = costTiersOverride
      ? tierThresholdPercent(ctx.model, usage?.contextWindow ?? ctx.model?.contextWindow)
      : undefined;
    const capped = tierCap !== undefined && tierCap < thresholdPercent ? tierCap : undefined;
    return { threshold: capped ?? thresholdPercent, tierCap: capped };
  };

  const contextPercent = (ctx) => {
    if (!enabled) return undefined;
    const usage = ctx.getContextUsage();
    const percent = usage?.percent;
    if (!Number.isFinite(percent)) return undefined;
    return percent > thresholdState(ctx, usage).threshold ? percent : undefined;
  };

  return {
    configure(value, { costTiersOverride: nextCostTiersOverride } = {}) {
      if (nextCostTiersOverride !== undefined) costTiersOverride = nextCostTiersOverride;
      if (value === "off") {
        enabled = false;
        return { enabled, thresholdPercent };
      }
      thresholdPercent = value;
      enabled = true;
      return { enabled, thresholdPercent };
    },

    getConfiguration() {
      return { enabled, thresholdPercent, costTiersOverride };
    },

    describeThreshold(ctx) {
      return thresholdState(ctx);
    },

    onTurnStart(index) {
      if (Number.isFinite(index)) turnIndex = index;
    },

    onAgentStart() {
      lastAskTurn = -Infinity;
    },

    // Usage above the threshold, or undefined when auto-compact does not apply.
    percent(ctx) {
      return contextPercent(ctx);
    },

    setJudging(value) {
      judging = value;
    },

    // Transient hint appended to the next model request, never persisted.
    ask(ctx) {
      if (pending || judging) return undefined;
      const percent = contextPercent(ctx);
      if (percent === undefined) return undefined;
      if (turnIndex - lastAskTurn < HINT_INTERVAL_TURNS) return undefined;
      lastAskTurn = turnIndex;
      return askMessage(percent);
    },

    request(ctx) {
      if (ctx.hasPendingMessages()) return "unsafe_state";
      if (contextPercent(ctx) === undefined) return "below_threshold";
      pending = true;
      return "queued";
    },

    consumeRequest() {
      const requested = pending;
      pending = false;
      return requested;
    },

    isAboveThreshold(ctx) {
      return contextPercent(ctx) !== undefined;
    },

    isEnabled() {
      return enabled;
    },

    clearRequest() {
      pending = false;
    },
  };
}

function hasOnlyCompactionToolCall(event) {
  const messages = event.context.contextMessages;
  if (!Array.isArray(messages)) return false;
  const assistant = messages.findLast((message) => message.role === "assistant");
  if (!assistant?.content?.some((part) => part.type === "toolCall")) return false;
  const calls = assistant.content.filter((part) => part.type === "toolCall");
  return calls.length === 1 && calls[0].name === "request_compaction";
}

// pi-subagents (0.90.0, read-only reference: src/intercom/native-supervisor-channel.js and
// src/shared/types.js) writes a request to
//   <temp root>/supervisor-channels/<runId>-<agent>-<childIndex>/requests/<requestId>.json
// and its answer to replies/<requestId>.json, both through the same segment sanitizer. The
// child removes the request file when it stops waiting (reply, ask timeout, run stop); the
// parent removes it once the request is resolved, expired or its run ended. The request file
// is therefore the live-request evidence: present means still answerable, absent means
// withdrawn. Transcript age is not evidence either way.
const SUPERVISOR_CHANNELS_DIR = "supervisor-channels";

function safeSegment(value) {
  return value.trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "unknown";
}

function tempScopeId(env) {
  if (typeof process.getuid === "function") return `uid-${process.getuid()}`;
  for (const key of ["USERNAME", "USER", "LOGNAME"]) {
    if (env[key]) return `user-${safeSegment(env[key])}`;
  }
  try {
    const { username } = userInfo();
    if (username) return `user-${safeSegment(username)}`;
  } catch { /* Fall through to the home-directory scope. */ }
  const home = env.USERPROFILE ?? env.HOME;
  return home ? `home-${safeSegment(home)}` : undefined;
}

// A segment that the package sanitizer would rewrite is not the segment the child used, so
// two identifiers could share one path. Only a lossless segment identifies a channel.
function channelSegment(value) {
  if (typeof value !== "string" || value.length === 0) return undefined;
  const segment = safeSegment(value);
  return segment === value && segment !== "unknown" ? segment : undefined;
}

// Undefined means the channel location cannot be resolved; the caller then fails closed.
function supervisorChannelDir(env, { runId, agent, childIndex }) {
  const runSegment = channelSegment(runId);
  const agentSegment = channelSegment(agent);
  if (runSegment === undefined || agentSegment === undefined ||
    !Number.isSafeInteger(childIndex) || childIndex < 0) return undefined;
  const configured = env.PI_SUBAGENTS_TEMP_ROOT?.trim();
  let tempRoot;
  if (configured) {
    tempRoot = resolve(configured);
  } else {
    const scope = tempScopeId(env);
    if (scope === undefined) return undefined;
    tempRoot = join(tmpdir(), `pi-subagents-${scope}`);
  }
  return join(tempRoot, SUPERVISOR_CHANNELS_DIR, `${runSegment}-${agentSegment}-${childIndex}`);
}

// "absent" is the only answer that may clear a request. Only a regular file counts as
// evidence: a directory or special file at the expected path is a broken channel, and
// permissions, a vanished mount or a non-directory component (ENOTDIR) are all "unknown".
function fileState(target) {
  try {
    return statSync(target).isFile() ? "file" : "unknown";
  } catch (error) {
    return error?.code === "ENOENT" ? "absent" : "unknown";
  }
}

function supervisorRequestPending(env, requestId, details) {
  const channelDir = supervisorChannelDir(env, details);
  const segment = channelSegment(requestId);
  if (channelDir === undefined || segment === undefined) return true;
  const reply = fileState(join(channelDir, "replies", `${segment}.json`));
  if (reply === "file") return false;
  if (reply === "unknown") return true;
  return fileState(join(channelDir, "requests", `${segment}.json`)) !== "absent";
}

// `id` and `requestId` are written together; a journal entry where they disagree, or where
// either is not a string, cannot be matched to a channel and stays pending.
function journaledRequestId(details) {
  if (details.id !== undefined && typeof details.id !== "string") return undefined;
  if (details.requestId !== undefined && typeof details.requestId !== "string") return undefined;
  if (details.id !== undefined && details.requestId !== undefined && details.id !== details.requestId) return undefined;
  const id = details.requestId ?? details.id;
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

function hasPendingSupervisorDecision(event, ctx, env = process.env) {
  const requests = (event.context.contextMessages ?? []).filter((message) =>
    message.role === "custom" && message.customType === "subagent_supervisor_request" && message.details?.expectsReply === true);
  if (requests.length === 0) return false;
  const pending = new Map();
  for (const message of requests) {
    const details = message.details;
    const id = journaledRequestId(details);
    // An unidentifiable request cannot be matched to a channel, so it stays pending.
    if (id === undefined) return true;
    const known = pending.get(id);
    if (known && (known.runId !== details.runId || known.agent !== details.agent || known.childIndex !== details.childIndex)) return true;
    pending.set(id, details);
  }
  for (const entry of ctx.sessionManager.getBranch()) {
    if (entry.type === "custom" && entry.customType === "subagent_supervisor_reply" && typeof entry.data?.requestId === "string") {
      pending.delete(entry.data.requestId);
    }
  }
  for (const [id, details] of pending) {
    if (!supervisorRequestPending(env, id, details)) pending.delete(id);
  }
  return pending.size > 0;
}

function hasNoActiveSubagents(pi, signal, timeoutMs = SUBAGENT_STATUS_TIMEOUT_MS) {
  let tools;
  try {
    tools = pi.getAllTools();
  } catch {
    return Promise.resolve(false);
  }
  if (!Array.isArray(tools)) return Promise.resolve(false);
  if (!tools.some((tool) => tool.name === "subagent")) return Promise.resolve(true);
  if (typeof pi.events?.on !== "function" || typeof pi.events?.emit !== "function") return Promise.resolve(false);

  const requestId = `auto-compact-${Date.now()}-${++subagentStatusRequestId}`;
  const replyChannel = `subagents:rpc:v1:reply:${requestId}`;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (safe) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try { unsubscribe(); } catch { /* Optional status service must not fail the agent. */ }
      signal?.removeEventListener("abort", onAbort);
      resolve(safe);
    };
    const onAbort = () => finish(false);
    let unsubscribe = () => {};
    const timeout = setTimeout(() => finish(false), timeoutMs);
    try {
      unsubscribe = pi.events.on(replyChannel, (reply) => {
      if (reply?.version !== 1 || reply.requestId !== requestId || reply.method !== "status" || reply.success !== true) {
        finish(false);
        return;
      }
      const data = reply.data;
      const snapshot = data?.asyncSnapshot;
      if (
        !Number.isSafeInteger(data?.fleet?.totalActive) ||
        snapshot?.kind !== "pi-subagents.async-status-snapshot" ||
        snapshot.version !== 1 ||
        !Array.isArray(snapshot.runs) ||
        !Number.isSafeInteger(snapshot.omitted?.runs) ||
        !Number.isSafeInteger(snapshot.omitted?.children) ||
        typeof snapshot.omitted?.byteLimitExceeded !== "boolean" ||
        (snapshot.caps && (!Number.isSafeInteger(snapshot.caps.maxRuns) || snapshot.runs.length > snapshot.caps.maxRuns))
      ) {
        finish(false);
        return;
      }
      // `fleet.totalActive` counts every running/queued/pending child from raw state,
      // before the snapshot's own caps, so it is the authoritative activity signal. The
      // visible tree below is a second, independent check; snapshot truncation at worst
      // hides nodes from that check, which is why it is no longer treated as unsafe on its
      // own (doing so silently disabled compaction in sessions with wide fleets).
      if (data.fleet.totalActive !== 0) {
        finish(false);
        return;
      }
      finish(subagentTreeState(snapshot.runs) === "settled");
      });
    } catch {
      finish(false);
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) return finish(false);
    try {
      pi.events.emit("subagents:rpc:v1:request", {
        version: 1,
        requestId,
        method: "status",
        params: {},
      });
    } catch {
      finish(false);
    }
  });
}

export const THRESHOLD_PERCENT = DEFAULT_THRESHOLD_PERCENT;
export const AUTO_COMPACT_CONTINUE = "Context was compacted. Continue the task.";

// pi-subagents' own vocabulary: `partial` and `paused` are terminal there (a paused child
// does not act on its own). Treating them as active blocked compaction on a fleet that had
// already stopped, and reported it as "a subagent is still running".
const ACTIVE_SUBAGENT_STATES = new Set(["running", "queued", "pending"]);
const SETTLED_SUBAGENT_STATES = new Set(["complete", "failed", "partial", "paused", "stopped", "rejected"]);

// "settled" only when every visible node is a terminal state; anything unknown or active
// blocks, because compaction while a child may still write is what this guard exists for.
function subagentTreeState(nodes) {
  for (const node of nodes) {
    if (!node || typeof node !== "object" || (node.children !== undefined && !Array.isArray(node.children))) return "unknown";
    if (ACTIVE_SUBAGENT_STATES.has(node.state)) return "active";
    if (!SETTLED_SUBAGENT_STATES.has(node.state)) return "unknown";
    const nested = subagentTreeState(node.children ?? []);
    if (nested !== "settled") return nested;
  }
  return "settled";
}

function readThresholdPercent(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 ? value : undefined;
}

export function registerAutoCompact(pi, {
  loadCompactionModule = () => Promise.reject(new Error("Pi compaction SDK loader was not configured")),
  timeoutMs = COMPACTION_CALLBACK_TIMEOUT_MS,
  subagentStatusTimeoutMs = SUBAGENT_STATUS_TIMEOUT_MS,
  supervisorEnv = process.env,
} = {}) {
  const controller = createAutoCompactController();
  // Settings cannot be read while the extension is loading (the runtime is not bound
  // yet), so they are applied on the first event instead of at registration.
  let settingsApplied = false;
  const applySettingsOnce = () => {
    if (settingsApplied) return;
    settingsApplied = true;
    const settings = pi.getSettings()?.["auto-compact"];
    controller.configure(
      readThresholdPercent(settings?.compressionThresholdPercent) ?? DEFAULT_THRESHOLD_PERCENT,
      { costTiersOverride: settings?.enableCostTiersOverrideThreshold !== false },
    );
    if (settings?.enable === false) controller.configure("off");
  };
  // The footer always carries the switch, so "is auto-compact watching?" never needs
  // /auto-compact. It shows the switch only, never a verdict.
  const showStatus = (ctx) => {
    if (!ctx?.hasUI) return;
    const { enabled } = controller.getConfiguration();
    const text = `auto-compact: ${enabled ? "on" : "off"}`;
    ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme ? ctx.ui.theme.fg(enabled ? "success" : "dim", text) : text);
  };
  const on = (event, handler) => pi.on(event, (...args) => {
    applySettingsOnce();
    showStatus(args[1]);
    return handler(...args);
  });
  let pendingNotice;
  // The held request a committed draft carries. It leaves `deferred` only once that draft
  // is in the session, because Pi drops boundary entries it cannot validate and a later
  // handler can replace them; losing the text there would silently drop user input.
  let heldInDraft;
  pi.registerCommand("auto-compact", {
    description: "Set automatic compaction threshold (0-100%) or turn it off",
    handler: async (args, ctx) => {
      applySettingsOnce();
      const value = args.trim();
      showStatus(ctx);
      if (!value) {
        const { enabled, thresholdPercent } = controller.getConfiguration();
        if (!enabled) {
          ctx.ui.notify("Auto-compact: off", "info");
          return;
        }
        const { tierCap } = controller.describeThreshold(ctx);
        ctx.ui.notify(
          tierCap === undefined
            ? `Auto-compact threshold: ${thresholdPercent}%`
            : `Auto-compact threshold: ${thresholdPercent}% (effective ${tierCap.toFixed(1)}% — ${ctx.model?.id ?? "model"} cost tier cap)`,
          "info",
        );
        return;
      }
      if (/^off$/i.test(value)) {
        controller.configure("off");
        showStatus(ctx);
        ctx.ui.notify("Auto-compact: off", "info");
        return;
      }
      if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) {
        ctx.ui.notify("Usage: /auto-compact [0-100|off]", "warning");
        return;
      }
      const thresholdPercent = Number(value);
      if (!Number.isFinite(thresholdPercent) || thresholdPercent < 0 || thresholdPercent > 100) {
        ctx.ui.notify("Threshold must be between 0 and 100", "warning");
        return;
      }
      controller.configure(thresholdPercent);
      showStatus(ctx);
      ctx.ui.notify(`Auto-compact threshold set to ${thresholdPercent}%`, "info");
    },
  });
  const reportCommitted = (ctx) => {
    if (!pendingNotice) return;
    const committed = ctx.sessionManager.getBranch().some(entry =>
      entry.type === "custom_message" && entry.customType === "auto-compact-continuation" &&
      entry.details?.noticeId === pendingNotice);
    if (!committed) return;
    pendingNotice = undefined;
    if (heldInDraft !== undefined && deferred[0] === heldInDraft) deferred.shift();
    heldInDraft = undefined;
    if (ctx.mode === "print") console.error("[auto-compact] Automatic compaction completed and is active in the session context.");
  };
  const deferred = [];
  // Held requests come back through the input hook; match them by text so a delivered
  // request is not judged again and a request typed meanwhile is still judged.
  const redelivering = [];

  const hasPriorAssistantTurn = (ctx) => ctx.sessionManager.getBranch()
    .some((entry) => entry.type === "message" && entry.message?.role === "assistant");

  // Hold the request so the judgment runs on its own, with nothing pending to serve.
  on("input", (event, ctx) => {
    if (redelivering[0] === event.text) {
      redelivering.shift();
      return { action: "continue" };
    }
    if (event.streamingBehavior || event.text.trimStart().startsWith("/")) return { action: "continue" };
    // Holding needs a mode where an extension can start a run while the agent is idle;
    // print and json prompts arrive as their own run and would be swallowed.
    if (ctx.mode !== "tui" && ctx.mode !== "rpc") return { action: "continue" };
    if (!ctx.isIdle?.()) return { action: "continue" };
    if (deferred.length > 0 || !controller.isEnabled() || !hasPriorAssistantTurn(ctx)) return { action: "continue" };
    const percent = controller.percent(ctx);
    if (percent === undefined) return { action: "continue" };
    deferred.push(event.text);
    controller.setJudging(true);
    pi.sendMessage({
      customType: "auto-compact-pre-turn",
      display: true,
      content: judgmentMessage(percent, event.text),
    }, { triggerTurn: true });
    return { action: "handled" };
  });
  on("before_agent_start", (event) => {
    if (event.messageType === "custom" && event.message?.customType === "auto-compact-pre-turn") controller.setJudging(true);
  });
  on("agent_start", () => controller.onAgentStart());
  on("turn_start", (event) => controller.onTurnStart(event.turnIndex));
  on("context", (event, ctx) => {
    reportCommitted(ctx);
    const hint = controller.ask(ctx);
    if (hint) event.messages.push(hint);
  });
  pi.registerTool({
    name: "request_compaction",
    label: "Request context compaction",
    description: MODEL_TEXT.toolDescription,
    promptSnippet: "Queue safe context compaction after this agent run settles",
    promptGuidelines: MODEL_TEXT.toolGuidelines,
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
      const result = controller.request(ctx);
      if (result !== "queued") {
        const { enabled, thresholdPercent } = controller.getConfiguration();
        const reason = result === "unsafe_state"
          ? "there are queued messages"
          : enabled ? `context usage is unknown or not above ${thresholdPercent}%` : "auto-compact is off";
        return {
          content: [{ type: "text", text: `Compaction not queued: ${reason}.` }],
          details: { queued: false, reason },
        };
      }

      return {
        content: [{ type: "text", text: "Compaction queued for the end of this agent run." }],
        details: { queued: true },
        terminate: true,
      };
    },
  });

  on("agent_before_settle", async (event, ctx) => {
    if (!controller.consumeRequest()) return;
    const notCompacted = (reason) => ({
      type: "custom_message", customType: "auto-compact-deferred", display: false,
      content: `Context was not compacted (${reason}). Continue the task normally. Reassess compaction at a later natural checkpoint if context remains above the active threshold; no token-growth wait is required.`,
    });
    const blocked = (reason) => ({
      type: "custom_message", customType: "auto-compact-deferred", display: true,
      content: `Context was not compacted: ${reason}.`,
    });
    const SUPERVISOR_PENDING = "a supervisor decision is still pending";
    const ABORTED = "the run was aborted";
    // The same conditions on entry and after every await: a state that appears while a check
    // or the summary is in flight must end where the same state on entry ends. On entry that
    // is no draft at all; after an await the skipped request is still recorded, but the run is
    // never driven across the unsafe boundary with a continuation.
    const unsafeReason = () => {
      if (event.outcome !== "completed") return "the run did not complete";
      if (ctx.signal?.aborted) return ABORTED;
      if (event.continue) return "another continuation is pending";
      if (event.context.pendingMessages.length > 0 || ctx.hasPendingMessages()) return "a queued message is pending";
      if (hasPendingSupervisorDecision(event, ctx, supervisorEnv)) return SUPERVISOR_PENDING;
      if (!hasOnlyCompactionToolCall(event)) return "the request was not the only tool call";
      return undefined;
    };
    const resume = (reason) => {
      const unsafe = unsafeReason();
      if (unsafe === ABORTED) return undefined;
      if (unsafe) return { entries: [...event.entries, blocked(unsafe)] };
      // A held request is delivered at settle; a "continue the task" continuation here would
      // make the model answer it first and answer it again after delivery.
      if (deferred.length > 0) return undefined;
      return { entries: [...event.entries, notCompacted(reason)], continue: true };
    };
    if (
      event.outcome !== "completed" ||
      ctx.signal?.aborted ||
      event.continue ||
      event.context.pendingMessages.length > 0 ||
      ctx.hasPendingMessages() ||
      !hasOnlyCompactionToolCall(event)
    ) return;
    if (hasPendingSupervisorDecision(event, ctx, supervisorEnv)) return resume(SUPERVISOR_PENDING);
    if (!controller.isAboveThreshold(ctx)) return resume("context usage fell below the active threshold");
    if (!await hasNoActiveSubagents(pi, ctx.signal, subagentStatusTimeoutMs)) return resume("a subagent is still running");
    const afterStatus = unsafeReason();
    if (afterStatus) return resume(afterStatus);
    if (!controller.isEnabled()) return resume("auto-compact was turned off");
    if (!controller.isAboveThreshold(ctx)) return resume("context usage fell below the active threshold");
    const model = ctx.model;
    if (!model) return resume("no active model is available");
    const branch = ctx.sessionManager.getBranch();
    const settings = pi.getSettings();
    const compaction = settings.compaction;
    const override = compaction?.modelOverrides?.[`${model.provider}/${model.id}`];
    const compactionSettings = {
      enabled: compaction?.enabled ?? true,
      reserveTokens: override?.reserveTokens ?? compaction?.reserveTokens ?? 16384,
      keepRecentTokens: override?.keepRecentTokens ?? compaction?.keepRecentTokens ?? 20000,
    };
    if (!compactionSettings.enabled) return resume("compaction is disabled in settings");

    const outcome = await new Promise((resolve) => {
      let settled = false;
      const abortController = new AbortController();
      const signal = ctx.signal ? AbortSignal.any([ctx.signal, abortController.signal]) : abortController.signal;
      const timeout = setTimeout(() => {
        abortController.abort();
        fail(new Error("compaction timed out"));
      }, timeoutMs);
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(result);
      };
      const fail = (error) => {
        if (settled) return;
        const message = `Automatic compaction failed: ${error.message}`;
        try {
          ctx.ui.notify(message, "warning");
          if (!ctx.hasUI) console.error(message);
        } catch (notifyError) {
          console.error(`${message}; notification failed: ${notifyError instanceof Error ? notifyError.message : String(notifyError)}`);
        } finally {
          finish({ reason: "the summary could not be prepared" });
        }
      };
      // A state that appeared during an await discards the draft and is reported by the
      // caller, which decides whether a continuation is still safe.
      const unsafeAfterAwait = () => {
        if (ctx.signal?.aborted) return ABORTED;
        if (signal.aborted) return "the summary request was cancelled";
        const unsafe = unsafeReason();
        if (unsafe) return unsafe;
        if (!controller.isEnabled()) return "auto-compact was turned off during summary generation";
        if (!controller.isAboveThreshold(ctx)) return "context usage fell below the active threshold";
        return undefined;
      };
      void (async () => {
        const compactionSdk = await loadCompactionModule();
        if (settled) return finish(undefined);
        // Do not spend a summary request once the boundary is already unsafe.
        const afterLoad = unsafeAfterAwait();
        if (afterLoad) return finish({ reason: afterLoad });
        const preparation = compactionSdk.prepareCompaction(branch, compactionSettings);
        if (!preparation) throw new Error("Nothing to compact (session too small)");
        const retry = {
          enabled: settings.retry?.enabled ?? true,
          maxRetries: settings.retry?.maxRetries ?? 3,
          baseDelayMs: settings.retry?.baseDelayMs ?? 2000,
          maxAgentDelayMs: settings.retry?.maxAgentDelayMs ?? 60_000,
        };
        const result = await compactionSdk.compact(
          preparation,
          model,
          undefined,
          undefined,
          undefined,
          signal,
          ctx.thinkingLevel,
          (summaryModel, transcript, options) => ctx.modelRegistry.streamSimple(summaryModel, transcript, options),
          undefined,
          retry,
          undefined,
          ctx.sessionManager.getSessionId(),
        );
        if (settled) return finish(undefined);
        const afterSummary = unsafeAfterAwait();
        if (afterSummary) return finish({ reason: afterSummary });
        if (!await hasNoActiveSubagents(pi, signal, subagentStatusTimeoutMs)) return finish({ reason: "a subagent is still running" });
        if (settled) return finish(undefined);
        const afterSubagents = unsafeAfterAwait();
        if (afterSubagents) return finish({ reason: afterSubagents });
        pendingNotice = `auto-compact-${Date.now()}-${++subagentStatusRequestId}`;
        // The held request is carried into the draft but stays queued until that draft is
        // committed; a draft Pi rejects would otherwise take the user's text with it.
        heldInDraft = deferred[0];
        finish({
          entries: [
            ...event.entries,
            {
              type: "compaction",
              summary: result.summary,
              firstKeptEntryId: result.firstKeptEntryId,
              details: result.details,
              usage: result.usage,
            },
            {
              type: "custom_message",
              customType: "auto-compact-continuation",
              content: heldInDraft ?? AUTO_COMPACT_CONTINUE,
              display: true,
              details: { noticeId: pendingNotice },
            },
          ],
        });
      })().catch(fail);
    });
    if (!outcome?.entries) return resume(outcome?.reason ?? "the summary could not be prepared");
    return { entries: outcome.entries, continue: true };
  });
  on("agent_settled", (_event, ctx) => {
    reportCommitted(ctx);
    pendingNotice = undefined;
    heldInDraft = undefined;
    controller.clearRequest();
    controller.setJudging(false);
    if (deferred.length === 0) return;
    // The request was held but no compaction is carrying it: deliver it anyway.
    for (const text of deferred.splice(0, deferred.length)) {
      redelivering.push(text);
      pi.sendUserMessage(text);
    }
  });
}
