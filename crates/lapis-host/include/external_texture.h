#pragma once
#include <CoreVideo/CoreVideo.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    LithExternalOK, LithExternalInvalid, LithExternalStale, LithExternalUnsupported,
    LithExternalNotMetalCompatible, LithExternalNotReady
} LithExternalStatus;

enum { LithExternalReady = 1, LithExternalSharedEvent = 2, LithExternalStraightAlpha = 4, LithExternalCover = 8 };
typedef struct {
    uint32_t struct_size, abi_version; // v1
    uint64_t producer_revision, timestamp_ns;
    uint32_t flags, clockwise_quarters;
    void *shared_event; // borrowed id<MTLSharedEvent>, checked without waiting
    uint64_t ready_value;
} LithExternalFrameInfo;

// Surface is a live registered CAMetalLayer. Create on Main. Bind the returned,
// non-recycled ID to a Poly sprite on this surface. Revisions strictly increase.
// Submit immutable buffers, either already complete or with a signalled event.
// An accepted frame wakes the windows that show the slot, from any thread.
// The producer must respect buffer pool ownership until all retained references
// drain. LithExternalCover crops the rotated aperture to the sprite's aspect ratio.
// References can drain after slot replacement/release. BGRA defaults to premultiplied
// sRGB. Unlabelled YUV defaults to BT.709. Supply CV attachments for other SDR.
LithExternalStatus lith_surface_create_external_texture(void *surface, uint32_t *out);
LithExternalStatus lith_surface_update_pixel_buffer(void *surface, uint32_t slot,
    CVPixelBufferRef buffer, const LithExternalFrameInfo *info);
LithExternalStatus lith_surface_update_iosurface(void *surface, uint32_t slot,
    IOSurfaceRef buffer, const LithExternalFrameInfo *info);
LithExternalStatus lith_surface_release_external_texture(void *surface, uint32_t slot);
#ifdef __cplusplus
}
#endif

#ifdef __OBJC__
#import <Metal/Metal.h>
@class DarwinPresenter;
BOOL LithExternalBind(DarwinPresenter *, NSMutableDictionary *leases, uint32_t slot,
                      id<MTLRenderCommandEncoder> encoder);
#endif
