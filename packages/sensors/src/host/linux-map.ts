// iio-sensor-proxy (net.hadess.SensorProxy) → the @lapisui/sensors contract; no bus, unit-tested.
import type { Orientation } from "../contract.d.ts";

/**
 * AccelerometerOrientation → the screen orientation of a device whose natural orientation is portrait: "left-up" is the
 * left side of the device up, i.e. rotated clockwise (the Screen Orientation angle 270, landscape-secondary); "right-up"
 * is rotated counter-clockwise (angle 90, landscape-primary). "undefined" (flat, no reading) has no orientation.
 */
export function orientationOf(value: string): Orientation | null {
  switch (value) {
    case "normal": return "portrait-primary";
    case "bottom-up": return "portrait-secondary";
    case "right-up": return "landscape-primary";
    case "left-up": return "landscape-secondary";
    default: return null;
  }
}
