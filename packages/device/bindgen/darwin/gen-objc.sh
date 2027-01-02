#!/bin/sh
# Regenerates packages/device/src/gen/macos.gen.ts from Network, Foundation, dispatch and notify headers.
# Usage: sh bindgen/darwin/gen-objc.sh [<directory to write to instead of the package>]
set -eu
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
lith=${LITH:-$(node "$pkg/../../tools/lib/native-lith.mjs")}
"$lith" bindgen objc Network --ffi --platform macos \
  --roots NSProcessInfo,dispatch_queue_create,notify_register_dispatch,notify_cancel,nw_path_monitor_create,nw_path_monitor_set_queue,nw_path_monitor_set_update_handler,nw_path_monitor_set_cancel_handler,nw_path_monitor_start,nw_path_monitor_cancel,nw_path_get_status,nw_path_is_expensive,nw_path_is_constrained,nw_path_enumerate_interfaces,nw_interface_get_name,nw_path_enumerate_gateways,nw_endpoint_get_type,nw_endpoint_get_address,nw_endpoint_get_hostname,nw_endpoint_get_port \
  --members NSProcessInfo=processInfo,thermalState,processName \
  --package -o "${1:-$pkg}" --name macos.gen.ts \
  -- -include Foundation/Foundation.h -include notify.h
