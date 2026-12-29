// Internal entry: the editable host of the native platforms.
export { createEditableSurface, editable, interactive, atomic, leafId, nodeId, EditableSurfaceSession } from "./host/native/editable.js";
export type { LeafId, AtomId, Point, SurfaceSelection, SurfaceBatch, Intent, TransferItem } from "./host/protocol/edit-segment.js";
export type { SurfaceOptions, SurfaceRect } from "./host/native/editable.js";
export { layoutFlowchart, layoutLatex } from "./host/native/editable.js";
export type { DiagramNode, DiagramEdge, FlowchartLayout, MathGlyph, MathPath, MathLayout } from "./host/native/editable.js";
