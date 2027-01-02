#!/usr/bin/env bash
# Regenerates src/gen/windows-network.gen.ts and src/gen/windows-power.gen.ts from Windows WinMetadata.
# Usage: gen-winrt.sh [<WinMetadata directory>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
meta=${1:-C:/Windows/System32/WinMetadata}
lith=${LITH:-$(node "$pkg/../../tools/lib/native-lith.mjs")}
"$lith" bindgen winmd "$meta/Windows.Networking.winmd" "$meta/Windows.Foundation.winmd" --ffi \
  --roots NetworkInformation,ConnectionProfile,ConnectionCost \
  --members NetworkInformation=getInternetConnectionProfile,onNetworkStatusChanged \
  --members ConnectionProfile=getNetworkConnectivityLevel,getConnectionCost \
  --members ConnectionCost=networkCostType,roaming,overDataLimit \
  --name windows-network.gen.ts -o "$pkg/src/gen"
"$lith" bindgen winmd "$meta/Windows.System.winmd" "$meta/Windows.Foundation.winmd" --ffi \
  --roots PowerManager \
  --members PowerManager=onBatteryStatusChanged,onPowerSupplyStatusChanged,onRemainingChargePercentChanged \
  --name windows-power.gen.ts -o "$pkg/src/gen"
