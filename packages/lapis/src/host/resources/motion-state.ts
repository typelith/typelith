import type { CompositorCore } from '../../motion/values.js';
import type { GestureEntry } from '../../interaction/drag.js';

/** Numeric value and gesture slots are only unique within one compositor. */
export class WindowMotionRegistry {
  readonly values = new Map<number, CompositorCore>();
  readonly gestures = new Map<unknown, GestureEntry>();
  readonly mismatched = new Set<readonly number[]>();
  /** The session ended, and its values with it. */
  clear(): void {
    this.mismatched.clear();
    const values = [...this.values.values()];
    this.values.clear();
    for (const value of values) value.end();
    this.gestures.clear();
  }
}
