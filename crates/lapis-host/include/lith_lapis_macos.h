#pragma once

#ifdef __cplusplus
extern "C" {
#endif
// Embedding contract v1. Call once on the application's Main thread before
// starting lith_ts_main on a worker. Leave the host run loop running until
// that worker returns. The host retains its delegate and termination policy.
// Returns zero when invoked on a worker.
int lith_darwin_register_main(void);
// Main only. Queue an attached NSView before starting the worker. Open
// requests consume containers in registration order. Unmount cancels a
// pending mount or retires the selected session, leaving its window intact.
// The caller keeps the container attached until unmount.
int lith_mac_mount(void *container);
int lith_mac_unmount(void *container);
#ifdef __cplusplus
}
#endif
