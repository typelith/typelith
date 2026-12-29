// Pure helpers for @lapisui/location on Android (android.ts; unit-tested without a device).
import type * as Contract from "../contract.d.ts";

export function permissionOf(fineGranted: boolean, coarseGranted: boolean, asked: boolean): Contract.LocationPermission {
  if (fineGranted) return { state: "granted", scope: "foreground", accuracy: "full" };
  if (coarseGranted) return { state: "granted", scope: "foreground", accuracy: "reduced" };
  return { state: asked ? "denied" : "prompt", scope: "none", accuracy: "reduced" };
}

export function providerPriority(highAccuracy: boolean, fineGranted: boolean): readonly string[] {
  if (highAccuracy && fineGranted) return ["gps", "network", "passive"];
  return ["network", "gps", "passive"];
}

export function toPosition(loc: { getLatitude(): number; getLongitude(): number; getAccuracy(): number; getTime(): bigint }): Contract.GeoPosition {
  return {
    latitude: loc.getLatitude(),
    longitude: loc.getLongitude(),
    accuracyMeters: loc.getAccuracy(),
    epochMs: Number(loc.getTime()),
  };
}

export function chooseProvider(lm: { isProviderEnabled(provider: string): boolean }, highAccuracy: boolean, fineGranted: boolean): string | undefined {
  for (const p of providerPriority(highAccuracy, fineGranted)) {
    try {
      if (lm.isProviderEnabled(p)) return p;
    } catch {
      // Provider absent on device
    }
  }
  return undefined;
}
