// A slot holds only the newest immutable lease. The encoder takes its own
// reference once per frame. Neither side holds the slot lock during Metal calls.
#import "external_texture.h"
#import "darwin_presenter.h"
#import <objc/runtime.h>
#import <simd/simd.h>
#import "../../lapis-gpu/native/metal_surface.h"

// src/external.rs: numbers the slots and wakes the windows that show one.
extern uint32_t lith_external_create(void);
extern void lith_external_changed(uint32_t slot);
extern void lith_external_release(uint32_t slot, bool shown);

const LgmHost *ldp_metal_host(void) {
    static const LgmHost host = { LDPSurface, LDPAcquire, LDPCurrent, LDPDrawable, LDPSubmit, LithExternalBind };
    return &host;
}

typedef struct {
    simd_float4 aperture; // top-left texel origin and size
    simd_float4 range;    // y, cbcr scales and offsets
    simd_float4 matrix;   // Kr, Kb and chroma siting offset in luma pixels
    simd_uint4 color;     // transfer, primaries, clockwise quarters, straight alpha and cover flags
} ExternalColor;

@interface ExternalFrameLease : NSObject {
@public
    CVPixelBufferRef buffer;
    CVMetalTextureRef planes[2];
    uint64_t revision, timestamp;
    ExternalColor color;
}
@end
@implementation ExternalFrameLease
- (void)dealloc {
    for (int i=0; i<2; ++i) if (planes[i]) CFRelease(planes[i]);
    CVPixelBufferRelease(buffer);
}
@end

@interface ExternalTextureSlots : NSObject {
@public
    CVMetalTextureCacheRef cache;
    NSMutableDictionary<NSNumber *, id> *latest;
    id<MTLDevice> device;
}
@end
@implementation ExternalTextureSlots
- (void)dealloc {
    for (NSNumber *slot in latest) lith_external_release(slot.unsignedIntValue, false);
    if (cache) {
        CVMetalTextureCacheFlush(cache, 0);
        CFRelease(cache);
    }
}
@end

static char slotsKey;
static ExternalTextureSlots *slotsFor(DarwinPresenter *p) {
    return p ? objc_getAssociatedObject(p, &slotsKey) : nil;
}

LithExternalStatus lith_surface_create_external_texture(void *surface, uint32_t *out) {
    if (!surface || !out || !NSThread.isMainThread) return LithExternalInvalid;
    CAMetalLayer *layer = (__bridge CAMetalLayer *)surface;
    DarwinPresenter *p = LDPSurface(layer);
    if (!LDPAcquire(p)) return LithExternalStale;
    ExternalTextureSlots *slots = slotsFor(p);
    if (!slots) {
        slots = [ExternalTextureSlots new];
        slots->device = layer.device;
        if (!slots->device || CVMetalTextureCacheCreate(NULL,NULL,slots->device,NULL,&slots->cache))
            return LithExternalNotMetalCompatible;
        slots->latest = [NSMutableDictionary dictionary];
        objc_setAssociatedObject(p,&slotsKey,slots,OBJC_ASSOCIATION_RETAIN);
    }
    uint32_t ticket = lith_external_create();
    @synchronized (slots) { slots->latest[@(ticket)] = NSNull.null; }
    *out = ticket;
    return LithExternalOK;
}

static BOOL describe(CVPixelBufferRef b, ExternalColor *c, MTLPixelFormat formats[2]) {
    size_t w = CVPixelBufferGetWidth(b), h = CVPixelBufferGetHeight(b);
    if (!w || !h || w>16384 || h>16384) return NO;
    CGRect a = CVImageBufferGetCleanRect(b);
    if (!CGRectContainsRect(CGRectMake(0,0,w,h),a) || a.size.width<1 || a.size.height<1) return NO;
    c->aperture = (simd_float4){a.origin.x,a.origin.y,a.size.width,a.size.height};
    BOOL ten = NO, full = NO, bgra = NO;
    switch (CVPixelBufferGetPixelFormatType(b)) {
        case kCVPixelFormatType_32BGRA: bgra=YES; break;
        case kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange: break;
        case kCVPixelFormatType_420YpCbCr8BiPlanarFullRange: full=YES; break;
        case kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange: ten=YES; break;
        case kCVPixelFormatType_420YpCbCr10BiPlanarFullRange: ten=full=YES; break;
        default: return NO;
    }
    CFTypeRef tf = CVBufferCopyAttachment(b,kCVImageBufferTransferFunctionKey,NULL);
    CFTypeRef pr = CVBufferCopyAttachment(b,kCVImageBufferColorPrimariesKey,NULL);
    CFTypeRef mx = CVBufferCopyAttachment(b,kCVImageBufferYCbCrMatrixKey,NULL);
    CFTypeRef site = CVBufferCopyAttachment(b,kCVImageBufferChromaLocationTopFieldKey,NULL);
    BOOL valid = YES;
    if (!tf) c->color.x = bgra ? 0 : 2;
    else if (CFEqual(tf,kCVImageBufferTransferFunction_sRGB)) c->color.x=0;
    else if (CFEqual(tf,kCVImageBufferTransferFunction_Linear)) c->color.x=1;
    else if (CFEqual(tf,kCVImageBufferTransferFunction_ITU_R_709_2) ||
             CFEqual(tf,kCVImageBufferTransferFunction_ITU_R_2020)) c->color.x=2;
    else valid=NO; // No implicit SDR clipping of PQ or HLG.
    if (!pr || CFEqual(pr,kCVImageBufferColorPrimaries_ITU_R_709_2)) c->color.y=0;
    else if (CFEqual(pr,kCVImageBufferColorPrimaries_P3_D65)) c->color.y=1;
    else if (CFEqual(pr,kCVImageBufferColorPrimaries_ITU_R_2020)) c->color.y=2;
    else if (CFEqual(pr,kCVImageBufferColorPrimaries_SMPTE_C)) c->color.y=3;
    else if (CFEqual(pr,kCVImageBufferColorPrimaries_EBU_3213)) c->color.y=4;
    else valid=NO;
    if (bgra) {
        formats[0]=MTLPixelFormatBGRA8Unorm;
        valid &= !CVPixelBufferIsPlanar(b);
    } else {
        valid &= CVPixelBufferGetPlaneCount(b)==2 && !(w&1) && !(h&1);
        formats[0]=ten ? MTLPixelFormatR16Unorm : MTLPixelFormatR8Unorm;
        formats[1]=ten ? MTLPixelFormatRG16Unorm : MTLPixelFormatRG8Unorm;
        float codes=ten ? 65535.f/64 : 255, step=ten ? 4 : 1;
        float luma=full ? (ten ? 1023 : 255) : 219*step;
        float chroma=full ? luma : 224*step;
        c->range=(simd_float4){codes/luma,codes/chroma,full ? 0 : -16*step/luma,-128*step/chroma};
        if (!mx || CFEqual(mx,kCVImageBufferYCbCrMatrix_ITU_R_709_2)) c->matrix.xy=(simd_float2){.2126,.0722};
        else if (CFEqual(mx,kCVImageBufferYCbCrMatrix_ITU_R_601_4)) c->matrix.xy=(simd_float2){.299,.114};
        else if (CFEqual(mx,kCVImageBufferYCbCrMatrix_ITU_R_2020)) c->matrix.xy=(simd_float2){.2627,.0593};
        else valid=NO;
        if (site && !CFEqual(site,kCVImageBufferChromaLocation_Center)) {
            if (CFEqual(site,kCVImageBufferChromaLocation_Left)) c->matrix.z=.5;
            else if (CFEqual(site,kCVImageBufferChromaLocation_TopLeft)) c->matrix.zw=(simd_float2){.5,.5};
            else valid=NO;
        }
    }
    if (tf) CFRelease(tf);
    if (pr) CFRelease(pr);
    if (mx) CFRelease(mx);
    if (site) CFRelease(site);
    return valid;
}

static LithExternalStatus publish(void *surface, uint32_t slot,
        CVPixelBufferRef buffer, const LithExternalFrameInfo *info) {
    if (!surface || !buffer || !info || info->struct_size<sizeof *info || info->abi_version!=1 ||
        info->clockwise_quarters>3 || (info->flags & ~15u)) return LithExternalInvalid;
    DarwinPresenter *p = LDPSurface((__bridge CAMetalLayer *)surface);
    ExternalTextureSlots *slots = slotsFor(p);
    uint64_t generation = LDPAcquire(p);
    if (!slots || !generation) return LithExternalStale;
    switch (info->flags & (LithExternalReady|LithExternalSharedEvent)) {
        case LithExternalReady: break;
        case LithExternalSharedEvent: {
            id<MTLSharedEvent> event = (__bridge id<MTLSharedEvent>)info->shared_event;
            if (!event || event.signaledValue < info->ready_value) return LithExternalNotReady;
            break;
        }
        default: return LithExternalNotReady;
    }
    ExternalFrameLease *lease = [ExternalFrameLease new];
    lease->buffer = CVPixelBufferRetain(buffer);
    lease->revision = info->producer_revision;
    lease->timestamp = info->timestamp_ns;
    lease->color.color.z = info->clockwise_quarters;
    lease->color.color.w = (info->flags & (LithExternalStraightAlpha | LithExternalCover)) >> 2;
    MTLPixelFormat formats[2] = {0};
    if (!describe(buffer,&lease->color,formats)) return LithExternalUnsupported;
    for (int i=0; i<2 && formats[i]; ++i) {
        size_t w=CVPixelBufferGetWidth(buffer)>>i, h=CVPixelBufferGetHeight(buffer)>>i;
        if (formats[1] && (CVPixelBufferGetWidthOfPlane(buffer,i)!=w ||
                           CVPixelBufferGetHeightOfPlane(buffer,i)!=h)) return LithExternalUnsupported;
        if (CVMetalTextureCacheCreateTextureFromImage(NULL,slots->cache,buffer,NULL,
                formats[i],w,h,i,&lease->planes[i]) || !CVMetalTextureGetTexture(lease->planes[i]))
            return LithExternalNotMetalCompatible;
    }
    // Retire old buffers outside the lock, including producer release callbacks.
    __attribute__((objc_precise_lifetime)) id old;
    @synchronized (slots) {
        old = slots->latest[@(slot)];
        if (!old || !LDPCurrent(p,generation) ||
            (old!=NSNull.null && ((ExternalFrameLease *)old)->revision>=lease->revision))
            return LithExternalStale;
        slots->latest[@(slot)] = lease;
    }
    if (old!=NSNull.null && CVPixelBufferGetPixelFormatType(((ExternalFrameLease *)old)->buffer) !=
                             CVPixelBufferGetPixelFormatType(buffer)) CVMetalTextureCacheFlush(slots->cache,0);
    lith_external_changed(slot);
    return LithExternalOK;
}

// Capture callbacks can arrive on producer threads without an autorelease pool.
LithExternalStatus lith_surface_update_pixel_buffer(void *surface, uint32_t slot,
        CVPixelBufferRef buffer, const LithExternalFrameInfo *info) {
    @autoreleasepool { return publish(surface,slot,buffer,info); }
}

LithExternalStatus lith_surface_update_iosurface(void *surface, uint32_t slot,
        IOSurfaceRef buffer, const LithExternalFrameInfo *info) {
    if (!buffer) return LithExternalInvalid;
    CVPixelBufferRef pixel = NULL;
    if (CVPixelBufferCreateWithIOSurface(NULL,buffer,NULL,&pixel)) return LithExternalUnsupported;
    LithExternalStatus status = lith_surface_update_pixel_buffer(surface,slot,pixel,info);
    CVPixelBufferRelease(pixel);
    return status;
}

LithExternalStatus lith_surface_release_external_texture(void *surface, uint32_t slot) {
    if (!surface) return LithExternalInvalid;
    ExternalTextureSlots *slots = slotsFor(LDPSurface((__bridge CAMetalLayer *)surface));
    if (!slots) return LithExternalStale;
    __attribute__((objc_precise_lifetime)) id old;
    @synchronized (slots) {
        old = slots->latest[@(slot)];
        if (!old) return LithExternalStale;
        [slots->latest removeObjectForKey:@(slot)];
    }
    lith_external_release(slot, true);
    return LithExternalOK;
}

BOOL LithExternalBind(DarwinPresenter *p, NSMutableDictionary *leases, uint32_t slot,
                      id<MTLRenderCommandEncoder> encoder) {
    id resolved = leases[@(slot)];
    if (!resolved) {
        ExternalTextureSlots *slots = slotsFor(p);
        if (!slots || slots->device != encoder.device) return NO;
        @synchronized (slots) { resolved = slots->latest[@(slot)] ?: NSNull.null; }
        leases[@(slot)] = resolved;
    }
    if (resolved == NSNull.null) return NO;
    ExternalFrameLease *frame = resolved;
    [encoder setFragmentBytes:&frame->color length:sizeof frame->color atIndex:2];
    // Bind a valid dummy plane for packed BGRA as well (Metal argument validation).
    CVMetalTextureRef chroma = frame->planes[1] ?: frame->planes[0];
    [encoder setFragmentTexture:CVMetalTextureGetTexture(frame->planes[0]) atIndex:0];
    [encoder setFragmentTexture:CVMetalTextureGetTexture(chroma) atIndex:2];
    return YES;
}
