#pragma once
#import <QuartzCore/CAMetalLayer.h>
#import <Metal/Metal.h>
#import <stdatomic.h>

// Main is the sole writer. Snapshots remain revoked across a full pause/resume.
typedef enum : uint8_t {
    LDPAttached, LDPActive, LDPResizing, LDPInactive, LDPOccluded,
    LDPBackgrounded, LDPInvalidating, LDPDrained, LDPDestroyed
} SurfacePhase;
typedef struct { _Atomic uint64_t state; } SurfaceControl;

@class DarwinPresenter;
void LDPConfigure(CAMetalLayer *layer, BOOL visible, BOOL transactional);
void LDPResign(CAMetalLayer *layer);
#if TARGET_OS_OSX
// Main. Whether a frame is shown by the transaction of Main that also moves the window's frame, or by itself. NO: not changed, frames of
// before are still under way. A frame that was not shown yet may be lost with the change.
BOOL LDPTransactional(CAMetalLayer *layer, BOOL on);
// Main, with transactions on: waits a bounded time for the frame laid out for `epoch` and shows it in the current transaction.
void LDPShowSize(CAMetalLayer *layer, void *session, uint64_t epoch);
#endif
void LDPBackground(CAMetalLayer *layer);
void LDPInvalidate(CAMetalLayer *layer);
void LDPClear(CAMetalLayer *layer, uint32_t rgba);
DarwinPresenter *LDPSurface(CAMetalLayer *layer);
uint64_t LDPAcquire(DarwinPresenter *p);
BOOL LDPCurrent(DarwinPresenter *p, uint64_t generation);
BOOL LDPAnchor(DarwinPresenter *p, uint32_t frame);
// Waits up to a second for a drawable that is free.
id<CAMetalDrawable> LDPDrawable(CAMetalLayer *layer);
BOOL LDPSubmit(DarwinPresenter *p, uint64_t generation, id<MTLCommandBuffer> command,
               id<CAMetalDrawable> drawable, id frameLeases);

typedef struct {
    uint64_t simulated, encoded, submitted, presentation_accepted, displayed, dropped;
} LDPFrameCounters;
LDPFrameCounters ldp_counters(void *layer, uint64_t simulated);
