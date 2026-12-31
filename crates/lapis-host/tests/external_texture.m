// Headless. Exercise the actual shader, wrappers, IOSurface path and producer lifetime.
#import "../../lapis-gpu/native/metal.m"
#import "external_texture.h"
extern const LgmHost *ldp_metal_host(void);
#import "../native/darwin_presenter.h"
#import <assert.h>

// In the place of src/external.rs.
static uint32_t created, changes, released, dropped;
uint32_t lith_external_create(void) { return ++created; }
void lith_external_changed(uint32_t slot) { assert(slot && slot<=created); ++changes; }
void lith_external_release(uint32_t slot, bool shown) { assert(slot && slot<=created); shown ? ++released : ++dropped; }

static CVPixelBufferRef sample(OSType fmt) {
    CVPixelBufferRef pixel = NULL;
    NSDictionary *attrs = @{(id)kCVPixelBufferMetalCompatibilityKey:@YES,
                            (id)kCVPixelBufferIOSurfacePropertiesKey:@{}};
    assert(!CVPixelBufferCreate(NULL, 8, 8, fmt, (__bridge CFDictionaryRef)attrs, &pixel));
    return pixel;
}

// Draw into a private texture using the same encoder that feeds a drawable.
// The right half is punched out. The final green quad must cover part of the hole.
static void exercise(void *gpu, void *surface, OSType fmt, CFStringRef matrix, BOOL full, BOOL ten) {
    uint32_t slot;
    assert(lith_surface_create_external_texture(surface,&slot)==LithExternalOK);
    CVPixelBufferRef pixel = sample(fmt);
    assert(!CVPixelBufferLockBaseAddress(pixel,0));
    if (matrix) {
        CVBufferSetAttachment(pixel,kCVImageBufferYCbCrMatrixKey,matrix,kCVAttachmentMode_ShouldPropagate);
        CVBufferSetAttachment(pixel,kCVImageBufferTransferFunctionKey,kCVImageBufferTransferFunction_sRGB,kCVAttachmentMode_ShouldPropagate);
        for (int i=0; i<2; ++i) {
            uint8_t *plane = CVPixelBufferGetBaseAddressOfPlane(pixel,i);
            for (int y=0; y<(8>>i); ++y) {
                for (int x=0; x<8; ++x) {
                    int code = i ? (x%2 ? 160 : 96) : full ? 128 : 126;
                    if (ten) ((uint16_t *)plane)[x]=code<<8;
                    else plane[x]=code;
                }
                plane+=CVPixelBufferGetBytesPerRowOfPlane(pixel,i);
            }
        }
    } else {
        CVBufferSetAttachment(pixel,kCVImageBufferTransferFunctionKey,kCVImageBufferTransferFunction_Linear,kCVAttachmentMode_ShouldPropagate);
        memset(CVPixelBufferGetBaseAddress(pixel),0,CVPixelBufferGetDataSize(pixel));
        uint8_t *line = CVPixelBufferGetBaseAddress(pixel);
        for (int y=0; y<8; ++y) {
            for (int x=0; x<8; ++x) {
                line[x*4+2] = x<4 ? 0 : 128;
                line[x*4+3] = 255;
            }
            line+=CVPixelBufferGetBytesPerRow(pixel);
        }
        NSDictionary *crop = @{(id)kCVImageBufferCleanApertureWidthKey:@4,
                               (id)kCVImageBufferCleanApertureHeightKey:@8,
                               (id)kCVImageBufferCleanApertureHorizontalOffsetKey:@2,
                               (id)kCVImageBufferCleanApertureVerticalOffsetKey:@0};
        CVBufferSetAttachment(pixel,kCVImageBufferCleanApertureKey,(__bridge CFDictionaryRef)crop,kCVAttachmentMode_ShouldPropagate);
    }
    assert(!CVPixelBufferUnlockBaseAddress(pixel,0));
    LithExternalFrameInfo info={.abi_version=1,.struct_size=sizeof info,.producer_revision=1,.flags=LithExternalReady};
    assert(lith_surface_update_pixel_buffer(surface,slot,pixel,&info)==LithExternalOK);
    CVPixelBufferRelease(pixel);
    float sprite[24]={0,0,8,8, 0,0,1,1, 1,0,0,0, 0,0,8,8};
    float quads[2][32]={
        {4,0,4,8, [11]=1, [22]=8, [23]=8},
        {6,0,2,8, [9]=1, [11]=1, [22]=8, [23]=8}
    };
    LgmPass pass={.layer=UINT32_MAX,.w=8,.h=8,.batch_n=3};
    LgmBatch batches[]={{3,6,slot,0,1},{1,7,0,0,1},{1,0,0,1,1}};
    LgmCovers covers={0};
    const uint8_t *bytes[6]={[3]=(void *)sprite,[1]=(void *)quads};
    size_t sizes[6]={[3]=sizeof sprite,[1]=sizeof quads};
    char err[512]={0};
    assert(lgm_begin(gpu,surface));
    assert(!lgm_render(gpu,&pass,1,batches,bytes,sizes,&covers,err,sizeof err));
    // Release before synchronizing GPU completion.
    assert(lith_surface_release_external_texture(surface,slot)==LithExternalOK);
    uint8_t rgba[8][8][4];
    assert(!lgm_read_back(gpu,(uint8_t *)rgba));
    assert(rgba[3][4][3]==0 && rgba[3][5][3]==0);
    assert(rgba[3][6][1]==255 && rgba[3][6][3]==255);
    assert(rgba[3][1][3]==255);
    if (matrix) {
        double kr=matrix==kCVImageBufferYCbCrMatrix_ITU_R_601_4 ? .299 :
                  matrix==kCVImageBufferYCbCrMatrix_ITU_R_709_2 ? .2126 : .2627;
        double r=full ? 128+64*(1-kr) : 255*(110./219+64*(1-kr)/224);
        assert(fabs(rgba[3][1][0]-r)<1);
    } else assert(rgba[3][1][0]==188 && rgba[3][1][2]==0);
}

// Deterministic proof that actual frame wrappers survive replacement and slot
// release. Hold completion until all producer and encoder scopes have drained.
@interface DelayedCommand : NSObject
@property(copy) MTLCommandBufferHandler completion;
@property(strong) id<MTLDevice> device;
@end
@implementation DelayedCommand
- (void)commit {}
- (void)addCompletedHandler:(MTLCommandBufferHandler)handler { self.completion=handler; }
- (void)setFragmentTexture:(id<MTLTexture>)t atIndex:(NSUInteger)i { assert(t); }
- (void)setFragmentBytes:(const void *)bytes length:(NSUInteger)n atIndex:(NSUInteger)i {}
@end

static void lifetime(CAMetalLayer *layer, BOOL abandon) {
    void *surface=(__bridge void *)layer;
    DarwinPresenter *p=LDPSurface(layer);
    DelayedCommand *command=[DelayedCommand new];
    command.device=layer.device;
    __weak id observed;
    @autoreleasepool {
        uint32_t slot;
        assert(lith_surface_create_external_texture(surface,&slot)==LithExternalOK);
        CVPixelBufferRef pixel=sample(kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange);
        id<MTLSharedEvent> event=[layer.device newSharedEvent];
        LithExternalFrameInfo info={.abi_version=1,.struct_size=sizeof info,.producer_revision=1,
            .flags=LithExternalSharedEvent,.shared_event=(__bridge void *)event,.ready_value=1};
        assert(lith_surface_update_pixel_buffer(surface,slot,pixel,&info)==LithExternalNotReady);
        event.signaledValue=1;
        assert(lith_surface_update_pixel_buffer(surface,slot,pixel,&info)==LithExternalOK);
        CVPixelBufferRelease(pixel);
        NSMutableDictionary *leases=[NSMutableDictionary dictionary];
        assert(LithExternalBind(p,leases,slot,(id)command));
        observed=leases[@(slot)];
        ++info.producer_revision;
        pixel=sample(kCVPixelFormatType_32BGRA);
        assert(lith_surface_update_pixel_buffer(surface,slot,pixel,&info)==LithExternalOK);
        CVPixelBufferRelease(pixel);
        assert(lith_surface_release_external_texture(surface,slot)==LithExternalOK);
        assert(LithExternalBind(p,leases,slot,(id)command));
        assert(observed==leases[@(slot)]);
        assert(!LithExternalBind(p,[NSMutableDictionary dictionary],slot,(id)command));
        assert(LDPSubmit(p,abandon ? 0 : LDPAcquire(p),(id)command,nil,leases)==!abandon);
    }
    if (!abandon) {
        @autoreleasepool { assert(observed && command.completion); }
        command.completion((id)command);
        command.completion=nil;
    }
    assert(!observed);
}

int main(void) {
    @autoreleasepool {
        CAMetalLayer *layer = [CAMetalLayer layer];
        layer.device = MTLCreateSystemDefaultDevice();
        assert(layer.device);
        LDPConfigure(layer, YES, NO);
        NSData *msl = [NSData dataWithContentsOfFile:@"../lapis-gpu/shaders/metal/lithui.metal"];
        assert(msl);
        char error[4096]={0};
        void *gpu=lgm_create(ldp_metal_host(),8,8,8,8,8,0,msl.bytes,msl.length,error,sizeof error);
        if (!gpu) fprintf(stderr,"%s\n",error);
        assert(gpu);
        void *surface=(__bridge void *)layer;
        exercise(gpu,surface,kCVPixelFormatType_32BGRA,NULL,NO,NO);
        exercise(gpu,surface,kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,kCVImageBufferYCbCrMatrix_ITU_R_601_4,NO,NO);
        exercise(gpu,surface,kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,kCVImageBufferYCbCrMatrix_ITU_R_709_2,YES,NO);
        exercise(gpu,surface,kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange,kCVImageBufferYCbCrMatrix_ITU_R_2020,NO,YES);
        exercise(gpu,surface,kCVPixelFormatType_420YpCbCr10BiPlanarFullRange,kCVImageBufferYCbCrMatrix_ITU_R_709_2,YES,YES);
        lgm_destroy(gpu);
        lifetime(layer,NO);
        lifetime(layer,YES);
        puts("PASS shared event, immutable frame, replacement, abandonment and completion release");
        puts("PASS real Metal BGRA linear + clean aperture, NV12/P010 both ranges, 601/709/2020, ordered Destination-Out");
        uint32_t id0, before=changes, gone=released;
        assert(lith_surface_create_external_texture((__bridge void *)layer, &id0) == LithExternalOK);
        LithExternalFrameInfo info = {.struct_size=sizeof info, .abi_version=1, .producer_revision=1,
                                      .flags=LithExternalReady};
        CVPixelBufferRef pixel = sample(kCVPixelFormatType_32BGRA);
        assert(lith_surface_update_iosurface((__bridge void *)layer,id0,CVPixelBufferGetIOSurface(pixel),&info) == LithExternalOK);
        assert(lith_surface_update_pixel_buffer((__bridge void *)layer,id0,pixel,&info) == LithExternalStale);
        info.producer_revision++;
        info.flags=0;
        assert(lith_surface_update_pixel_buffer((__bridge void *)layer,id0,pixel,&info) == LithExternalNotReady);
        info.flags=LithExternalReady;
        CVBufferSetAttachment(pixel,kCVImageBufferTransferFunctionKey,kCVImageBufferTransferFunction_ITU_R_2100_HLG,kCVAttachmentMode_ShouldPropagate);
        assert(lith_surface_update_pixel_buffer((__bridge void *)layer,id0,pixel,&info) == LithExternalUnsupported);
        assert(changes == before+1); // only the accepted frame
        CVPixelBufferRelease(pixel);
        assert(lith_surface_release_external_texture((__bridge void *)layer,id0) == LithExternalOK);
        assert(lith_surface_release_external_texture((__bridge void *)layer,id0) == LithExternalStale);
        assert(released == gone+1 && !dropped);
        assert(lith_surface_create_external_texture((__bridge void *)layer, &id0) == LithExternalOK);
        // The surface mounts anew. (Core Animation may keep the layer itself longer than this pool.)
        LDPInvalidate(layer);
        LDPConfigure(layer, YES, NO);
        puts("PASS IOSurface, revision, readiness, HDR rejection and revocation");
    }
    assert(dropped == 1); // the slot left behind went with the first mount
    puts("PASS each accepted frame and each release is reported once");
}
