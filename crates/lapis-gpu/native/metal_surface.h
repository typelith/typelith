#pragma once
#import <QuartzCore/CAMetalLayer.h>
#import <Metal/Metal.h>
@class DarwinPresenter;

// The window host supplies this immutable table for the lifetime of the device.
// Standalone offscreen queues have no window lifecycle or external texture slots.
typedef struct {
    DarwinPresenter *(*surface)(CAMetalLayer *);
    uint64_t (*acquire)(DarwinPresenter *);
    BOOL (*current)(DarwinPresenter *, uint64_t);
    id<CAMetalDrawable> (*drawable)(CAMetalLayer *);
    BOOL (*submit)(DarwinPresenter *, uint64_t, id<MTLCommandBuffer>, id<CAMetalDrawable>, id);
    BOOL (*bind)(DarwinPresenter *, NSMutableDictionary *, uint32_t, id<MTLRenderCommandEncoder>);
} LgmHost;
