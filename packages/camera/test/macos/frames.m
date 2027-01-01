// A private Metal layer and two synthetic samples. No input device or capture session.
#import "../../../../crates/lapis-camera/native/camera.m"
#import "../../../../crates/lapis-gpu/native/metal.m"
#import "darwin_presenter.h"
extern const LgmHost *ldp_metal_host(void);
#import <assert.h>

static uint32_t created, changes, released;
uint32_t lith_external_create(void) { return ++created; }
void lith_external_changed(uint32_t slot) { assert(slot == 1); ++changes; }
void lith_external_release(uint32_t slot, bool shown) { assert(slot == 1 && shown); ++released; }

static void frame(LapisCapture *capture, int index) {
    NSDictionary *attributes = @{(id)kCVPixelBufferMetalCompatibilityKey:@YES,
                                 (id)kCVPixelBufferIOSurfacePropertiesKey:@{}};
    CVPixelBufferRef pixel = NULL;
    assert(CVPixelBufferCreate(NULL, 16, 8, kCVPixelFormatType_32BGRA, (__bridge CFDictionaryRef)attributes, &pixel) == 0);
    assert(!CVPixelBufferLockBaseAddress(pixel, 0));
    for (int y = 0; y < 8; y++) {
        uint32_t *row = CVPixelBufferGetBaseAddress(pixel) + y * CVPixelBufferGetBytesPerRow(pixel);
        for (int x = 0; x < 16; x++) row[x] = index == 2 && x >= 4 && x < 12 ? 0xff00ff00 : 0xffff0000;
    }
    assert(!CVPixelBufferUnlockBaseAddress(pixel, 0));
    CMVideoFormatDescriptionRef format = NULL;
    assert(!CMVideoFormatDescriptionCreateForImageBuffer(NULL, pixel, &format));
    CMSampleTimingInfo timing = { CMTimeMake(1, 30), CMTimeMake(index, 30), kCMTimeInvalid };
    CMSampleBufferRef sample = NULL;
    assert(!CMSampleBufferCreateReadyWithImageBuffer(NULL, pixel, format, &timing, &sample));
    CVPixelBufferRelease(pixel);
    CFRelease(format);
    [capture publish:sample];
    CFRelease(sample);
}

// The square sprite should show exactly the green centre of the second 2:1 sample.
static void crop(void *layer, const char *path) {
    NSData *msl = [NSData dataWithContentsOfFile:[NSString stringWithUTF8String:path]];
    assert(msl);
    char error[4096] = {0};
    void *gpu = lgm_create(ldp_metal_host(), 8, 8, 8, 8, 8, 0, msl.bytes, msl.length, error, sizeof error);
    if (!gpu) fprintf(stderr, "%s\n", error);
    assert(gpu && lgm_begin(gpu, layer));
    float sprite[24] = {0,0,8,8, 0,0,1,1, 1,0,0,0, 0,0,8,8};
    LgmPass pass = {.layer = UINT32_MAX, .w = 8, .h = 8, .batch_n = 1};
    LgmBatch batch = {3,6,1,0,1};
    LgmCovers covers = {0};
    const uint8_t *bytes[6] = {[3] = (void *)sprite};
    size_t sizes[6] = {[3] = sizeof sprite};
    assert(!lgm_render(gpu, &pass, 1, &batch, bytes, sizes, &covers, error, sizeof error));
    uint8_t pixels[64][4];
    assert(!lgm_read_back(gpu, (uint8_t *)pixels));
    for (int i = 0; i < 64; ++i)
        assert(pixels[i][0] == 0 && pixels[i][1] == 255 && pixels[i][2] == 0 && pixels[i][3] == 255);
    lgm_destroy(gpu);
}

int main(int argc, const char **argv) {
    assert(argc == 2);
    @autoreleasepool {
        CAMetalLayer *layer = [CAMetalLayer layer];
        layer.device = MTLCreateSystemDefaultDevice();
        assert(layer.device);
        LDPConfigure(layer, YES, NO);
        void *raw = lapis_camera_create();
        LapisCapture *capture = (__bridge LapisCapture *)raw;
        assert(lapis_camera_attach(raw, 42, (__bridge void *)layer) == 1);
        dispatch_group_t group = dispatch_group_create();
        dispatch_group_async(group, dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            @autoreleasepool {
                assert(!NSThread.isMainThread);
                frame(capture, 1);
                frame(capture, 2);
            }
        });
        assert(!dispatch_group_wait(group, dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC)));
        assert(created == 1 && changes == 2 && !released);
        crop((__bridge void *)layer, argv[1]);
        lapis_camera_detach(raw, 42);
        lapis_camera_detach(raw, 42);
        frame(capture, 3);
        assert(changes == 2 && released == 1);
        assert(!lapis_camera_failed(raw));
        [capture interrupted:[NSNotification notificationWithName:AVCaptureSessionWasInterruptedNotification object:nil]];
        dispatch_sync(capture.queue, ^{
            assert(lapis_camera_failed(raw));
            __block int replies = 0;
            Answer failure = ^(const char *code, NSString *format, NSData *data) {
                assert(code && !strcmp(code, "HARDWARE_UNAVAILABLE") && !format && !data);
                ++replies;
            };
            [capture capture:failure];
            [capture read:@[AVMetadataObjectTypeQRCode] done:failure];
            assert(replies == 2);
            [capture end:NO];
            assert(lapis_camera_failed(raw));
        });
        lapis_camera_drop(raw);
        dispatch_sync(capture.queue, ^{});
        LDPInvalidate(layer);
        puts("two samples, one release");
    }
}
