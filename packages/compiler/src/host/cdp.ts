// CDP JSON-RPC boundary shared by the HTTP and WebSocket host adapters,
// including the JSON string nested in NodeWorker messages.
export interface CdpRequest {
  id: number;
  isolate?: number;
  sessionId?: string;
  method: string;
  params?: {
    sessionId?: string;
    state?: string;
    revision?: number;
    level?: string;
    sinceRevision?: number;
    hard?: boolean;
    frame?: number;
    depth?: number;
    hit?: number;
    heap?: boolean;
    a11y?: boolean;
    box?: boolean;
    node?: string;
    action?: string;
    value?: string;
    role?: string;
    name?: string;
    url?: string;
    urlRegex?: string;
    lineNumber?: number;
    columnNumber?: number;
    condition?: string;
    targetId?: string;
    message?: string;
    objectId?: string;
    objectGroup?: string;
    heapObjectId?: string;
    breakpointId?: string;
    expression?: string;
    throwOnSideEffect?: boolean;
    arguments?: { value?: unknown }[];
    functionDeclaration?: string;
    returnByValue?: boolean;
    accessorPropertiesOnly?: boolean;
    nonIndexedPropertiesOnly?: boolean;
    interval?: number;
    durationMs?: number;
    reset?: boolean;
    occluded?: boolean;
    samplingInterval?: number;
    reportProgress?: boolean;
    discover?: boolean;
    flatten?: boolean;
    autoAttach?: boolean;
    waitForDebuggerOnStart?: boolean;
  };
}

export const product = "Lith/1.0";
export const protocolVersion = "1.3";
const domains = [
  { domain: "Lith", commands: ["getStatus", "getIsolates", "selectIsolate", "readMemory",
    "check", "awaitRevision", "getLogs", "reload", "getTree", "lintLayout", "interact",
    "osWindow", "osTelemetry", "osMeasure", "osOcclusion",
    "getStack", "getLocals", "getBreakpoints", "clearBreakpoints", "setHitBreakpoint"] },
  { domain: "Browser", commands: ["getVersion"] },
  { domain: "Page", commands: ["enable", "getResourceTree", "captureScreenshot"] },
  { domain: "Runtime", commands: ["enable", "disable", "runIfWaitingForDebugger", "getProperties", "releaseObject", "releaseObjectGroup", "evaluate", "callFunctionOn", "getHeapUsage", "discardConsoleEntries"] },
  { domain: "Debugger", commands: ["enable", "disable", "pause", "resume", "setBreakpointByUrl", "setBreakpoint", "removeBreakpoint",
    "setBreakpointsActive", "setPauseOnExceptions", "setAsyncCallStackDepth", "stepInto", "stepOver", "stepOut",
    "evaluateOnCallFrame", "setVariableValue", "getPossibleBreakpoints", "getScriptSource"] },
  { domain: "Network", commands: ["enable", "disable", "getResponseBody", "emulateNetworkConditions", "emulateNetworkConditionsByRule", "overrideNetworkState"] },
  { domain: "Log", commands: ["enable", "disable", "clear"] },
  { domain: "Profiler", commands: ["enable", "disable", "start", "stop", "setSamplingInterval"] },
  { domain: "HeapProfiler", commands: ["enable", "disable", "collectGarbage", "takeHeapSnapshot", "getObjectByHeapObjectId", "getHeapObjectId", "addInspectedHeapObject", "startSampling", "stopSampling", "getSamplingProfile"] },
  // Served by the GUI library on its owner thread ; the host draws and picks.
  { domain: "DOM", commands: ["enable", "disable", "getDocument", "requestChildNodes", "describeNode", "getBoxModel",
    "pushNodesByBackendIdsToFrontend", "getNodeForLocation", "setInspectedNode", "resolveNode", "requestNode",
    "setNodeStackTracesEnabled", "getNodeStackTraces"] },
  { domain: "CSS", commands: ["enable", "disable", "getMatchedStylesForNode", "getInlineStylesForNode", "getInlineStyles", "getComputedStyleForNode", "getStyleSheetText", "setStyleTexts"] },
  { domain: "Overlay", commands: ["enable", "disable", "highlightNode", "hideHighlight", "setInspectMode"] },
  { domain: "Input", commands: ["dispatchMouseEvent"] },
  { domain: "Target", commands: ["getTargets", "getTargetInfo", "setDiscoverTargets", "setAutoAttach", "attachToTarget", "detachFromTarget"] },
  { domain: "NodeWorker", commands: ["enable", "disable", "sendMessageToWorker", "detach"] },
];

// Control messages may be JSON-RPC batches or notifications without an id.
export function decodePacket(text: string): unknown {
  return JSON.parse(text);
}

export function parseRequest(text: string): CdpRequest {
  const req = decodePacket(text) as CdpRequest;
  if (!req || !Number.isSafeInteger(req.id) || typeof req.method !== "string" ||
      (req.sessionId !== undefined && typeof req.sessionId !== "string")) throw new Error("Invalid CDP request");
  return req;
}

// CDP binary fields are Base64. Inspect the original field because Node
// Buffer.toJSON runs before the replacer. Never round a private CBOR integer.
function cdpField(this: unknown, key: string, value: unknown): unknown {
  if (typeof value === "bigint") throw new TypeError("Cannot encode bigint in CDP JSON");
  const field = (this as Record<string, unknown>)[key];
  return field instanceof Uint8Array ? field.toBase64() : value;
}

export function encodePacket(packet: object, space?: number | string): string {
  return JSON.stringify(packet, cdpField, space);
}

export function protocol(): string {
  return encodePacket({
    version: { major: "1", minor: "3" },
    domains: domains.map(d => ({ domain: d.domain, commands: d.commands.map(name => ({ name })) })),
  });
}

export function targetCommand(method: string): boolean {
  return domains.some(d => d.commands.some(name => d.domain + "." + name === method));
}
