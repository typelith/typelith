import type { Raster } from "../../compiler/src/driver/inspector/png.ts";

export interface OsSessionOptions {
  readonly entry?: string;
  readonly appArgs?: readonly string[];
  readonly project?: string;
  readonly lithRoot?: string;
  readonly executable: string;
  readonly args?: readonly string[];
  readonly env?: Record<string, string>;
  readonly windowSize?: { width: number; height: number };
  readonly targetFps?: 60 | 120;
}

export type Modifiers = readonly string[] | Partial<Record<"shift" | "ctrl" | "alt" | "meta", boolean>>;

export interface KeyOptions {
  readonly modifiers?: Modifiers;
}

export interface ClickOptions extends KeyOptions {
  readonly button?: "left" | "right";
  readonly count?: number;
  /** Require a sampled presentation (true), receipt only (false), or detect idle clicks (default). */
  readonly expectFrame?: boolean;
}

export interface TreeNode {
  ref: string;
  parent?: string;
  role: string;
  name: string;
  depth: number;
  box?: [number, number, number, number];
}

export interface TrackpadScrollStep {
  readonly dx: number;
  readonly dy: number;
  readonly phase: "began" | "changed" | "ended" | "momentum" | "momentumEnded" | "cancelled";
  readonly modifiers?: readonly ("shift" | "ctrl" | "alt" | "meta")[];
  readonly delayMs?: number;
}

export interface StageBreakdownMs {
  readonly osToT0: number;
  readonly t0ToT1: number;
  readonly t1UiAndLayout: number;
  readonly t0GpuSubmit: number;
  readonly gpuPresent: number;
  readonly total: number;
}

export interface TelemetrySnapshot {
  /** Frames that Metal gave a presented time. */
  readonly framesPresented: number;
  /** `framesPresented`, or the finished GPU commands of the window where Metal gives no times. */
  readonly framesDrawn: number;
  readonly drawablesAcquired: number;
  readonly hitchMsPerSec: number;
  readonly eventLatencyP50Ms: number;
  readonly eventLatencyP95Ms: number;
  readonly eventLatencyMaxMs: number;
  readonly worstStageBreakdown: StageBreakdownMs;
  readonly t1FrameP95Ms: number;
  readonly t0FrameP95Ms: number;
  readonly imageWorkersOccupied: number;
  readonly pendingImages: number;
  readonly imageLeaseBytes: number;
  readonly t1FrameP99Ms: number;
  readonly t0FrameP99Ms: number;
  readonly drawableAttempts: number;
  readonly framesDropped: number;
  readonly intervalsOver34Ms: number;
  readonly osEventsReceived: { click: number; wheelDiscrete: number; wheelTrackpad: number; magnify: number; key: number; keyUp?: number };
  readonly tsEventsDelivered: Delivered;
  readonly imageUploads: number;
  readonly imageReleases: number;
  readonly inspectPollFull: number;
  readonly inspectStrDecode: number;
  readonly telemetryOverflows: number;
  readonly sampleCount: number;
  readonly cpuPercent: number;
}

export interface Delivered {
  click: number;
  wheel: number;
  pinch: number;
  /** The sum of the steps of all pinches: a step m makes the scale 1 + m times as large. */
  pinched: number;
  pointerDown: number;
  pointerMove: number;
  lastDx: number;
  lastDy: number;
  /** The sum of all `deltaY` without ctrl. */
  scrolledY: number;
  zoomScale: number;
}

export interface OsWindowInfo {
  readonly pid: number;
  readonly contentX: number;
  readonly contentY: number;
  readonly contentW: number;
  readonly contentH: number;
  readonly windowNumber: number;
  readonly screenH: number;
  readonly backingScale: number;
  readonly visible: boolean;
  readonly targetFps: number;
  /** Ticks of the display link so far. */
  readonly displayTicks: number;
  /** GPU commands that drew into the window. */
  readonly commandsCompleted: number;
  readonly commandsFailed: number;
  readonly device: string;
  /** The last error of such a command, or empty. */
  readonly commandError: string;
}

export interface QuiescentBudget {
  maxFrames?: number;
  maxDrawables?: number;
  maxCpuPercent?: number;
}

export interface LatencyBudget {
  clickToPresentP95Ms?: number;
  clickToPresentMaxMs?: number;
  t1FrameP95Ms?: number;
  t1FrameP99Ms?: number;
  t0FrameP95Ms?: number;
  t0FrameP99Ms?: number;
  maxHitchMsPerSec?: number;
}

export interface OsTestSession {
  readonly pid: number;
  evaluate(expression: string): Promise<unknown>;
  click(x: number, y: number, opts?: ClickOptions): Promise<StageBreakdownMs>;
  getTree(options?: { box?: boolean }): Promise<{ nodes: TreeNode[] }>;
  textStyle(text: string, options?: { ancestor?: number; within?: string }): Promise<Record<string, string> | undefined>;
  keyDown(keyCode: number, opts?: KeyOptions): Promise<TelemetrySnapshot>;
  keyUp(keyCode: number, opts?: KeyOptions): Promise<TelemetrySnapshot>;
  keyTap(keyCode: number, opts?: KeyOptions): Promise<TelemetrySnapshot>;
  typeText(text: string, opts?: KeyOptions & { delayMs?: number }): Promise<TelemetrySnapshot>;
  drag(from: [number, number], to: [number, number], opts?: { steps?: number; durationMs?: number; device?: "mouse" | "touch" }): Promise<TelemetrySnapshot>;
  trackpadScroll(x: number, y: number, steps: readonly TrackpadScrollStep[]): Promise<TelemetrySnapshot>;
  trackpadPinch(x: number, y: number, magnifications: readonly number[], stepDelayMs?: number): Promise<TelemetrySnapshot>;
  setWindowOccluded(occluded: boolean): Promise<void>;
  resetTelemetry(): Promise<void>;
  snapshot(): Promise<TelemetrySnapshot>;
  /** What the renderer has drawn. */
  capturePng(path: string): Promise<void>;
  /** What the window server holds for the content of the window, or for a part of it in points: x, y, width, height. */
  windowPicture(part?: readonly [number, number, number, number]): Raster;
  /** Gives the share of one core that the program used, in percent. */
  assertQuiescent(durationMs: number, budget?: QuiescentBudget): Promise<number>;
  assertLatencyBudget(budget: LatencyBudget): Promise<void>;
  close(): Promise<void>;
}
