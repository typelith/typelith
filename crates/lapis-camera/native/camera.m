#import "camera.h"
#import "external_texture.h"
#import <AVFoundation/AVFoundation.h>
#import <QuartzCore/CAMetalLayer.h>

// One binding per element. A frame in flight retains the binding even if
// the element goes away before the render worker has acquired the frame.
@interface LapisCameraPreview : NSObject
@property(nonatomic, readonly) uint32_t slot;
- (instancetype)initWithLayer:(CAMetalLayer *)layer;
- (LithExternalStatus)publish:(CVPixelBufferRef)pixel time:(CMTime)time;
@end

@implementation LapisCameraPreview {
    CAMetalLayer *_layer;
    uint64_t _revision;
}
- (instancetype)initWithLayer:(CAMetalLayer *)layer {
    if (!(self = [super init])) return nil;
    if (lith_surface_create_external_texture((__bridge void *)layer, &_slot) != LithExternalOK) return nil;
    _layer = layer;
    return self;
}
- (LithExternalStatus)publish:(CVPixelBufferRef)pixel time:(CMTime)time {
    LithExternalFrameInfo info = {
        .struct_size = sizeof info, .abi_version = 1, .flags = LithExternalReady | LithExternalCover,
        .producer_revision = ++_revision,
        .timestamp_ns = CMTIME_IS_NUMERIC(time) && time.value > 0
            ? CMTimeConvertScale(time, 1000000000, kCMTimeRoundingMethod_Default).value : 0,
    };
    return lith_surface_update_pixel_buffer((__bridge void *)_layer, _slot, pixel, &info);
}
- (void)dealloc {
    if (_layer) lith_surface_release_external_texture((__bridge void *)_layer, _slot);
}
@end

typedef void (^Answer)(const char *, NSString *, NSData *);
static Answer answer(void *token, CameraReply reply) {
    return ^(const char *error, NSString *format, NSData *data) {
        reply(token, error, format.UTF8String, data.bytes, data.length);
    };
}

@interface LapisCapture : NSObject <AVCaptureVideoDataOutputSampleBufferDelegate,
    AVCaptureMetadataOutputObjectsDelegate, AVCapturePhotoCaptureDelegate>
@property(nonatomic, readonly) dispatch_queue_t queue;
@property(atomic) BOOL failed;
@property(atomic, copy) NSArray<NSString *> *formats;
- (void)start:(BOOL)user done:(Answer)done;
- (void)end:(BOOL)failed;
- (void)capture:(Answer)done;
- (void)read:(NSArray<NSString *> *)formats done:(Answer)done;
- (void)stop;
- (uint32_t)attach:(CAMetalLayer *)layer ticket:(uint32_t)ticket;
- (void)detach:(uint32_t)ticket;
@end

@implementation LapisCapture {
    AVCaptureSession *_session;
    AVCapturePhotoOutput *_photos;
    AVCaptureVideoDataOutput *_video;
    AVCaptureMetadataOutput *_metadata;
    Answer _picture, _reader;
    NSData *_jpeg;
    BOOL _closed;
    NSMutableDictionary<NSNumber *, LapisCameraPreview *> *_previews;
}

- (instancetype)init {
    if (!(self = [super init])) return nil;
    _queue = dispatch_queue_create("lapis.camera.session", DISPATCH_QUEUE_SERIAL);
    _previews = [NSMutableDictionary dictionary];
    return self;
}

static AVCaptureDevice *camera(BOOL user) {
    NSArray *types = @[AVCaptureDeviceTypeBuiltInWideAngleCamera, AVCaptureDeviceTypeExternal,
                       AVCaptureDeviceTypeContinuityCamera];
    NSArray *devices = [AVCaptureDeviceDiscoverySession discoverySessionWithDeviceTypes:types
        mediaType:AVMediaTypeVideo position:AVCaptureDevicePositionUnspecified].devices;
    for (AVCaptureDevice *device in devices) {
        BOOL builtIn = [device.deviceType isEqual:AVCaptureDeviceTypeBuiltInWideAngleCamera] && !device.isContinuityCamera;
        if (user == builtIn) return device;
    }
    return devices.firstObject ?: [AVCaptureDevice defaultDeviceWithMediaType:AVMediaTypeVideo];
}

- (BOOL)connect:(BOOL)user {
    AVCaptureDevice *device = camera(user);
    if (!device) return NO;
    AVCaptureDeviceInput *input = [AVCaptureDeviceInput deviceInputWithDevice:device error:nil];
    _session = [AVCaptureSession new];
    if (!input || ![_session canAddInput:input]) return NO;
    [_session addInput:input];
    _photos = [AVCapturePhotoOutput new];
    _video = [AVCaptureVideoDataOutput new];
    _video.alwaysDiscardsLateVideoFrames = YES;
    if (![_session canAddOutput:_photos]) return NO;
    [_session addOutput:_photos];
    if (![_session canAddOutput:_video]) return NO;
    [_session addOutput:_video];
    if (![_photos.availablePhotoCodecTypes containsObject:AVVideoCodecTypeJPEG]) return NO;
    if (![_video.availableVideoCVPixelFormatTypes containsObject:@(kCVPixelFormatType_32BGRA)]) return NO;
    _video.videoSettings = @{
        (id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
        (id)kCVPixelBufferMetalCompatibilityKey: @YES,
        (id)kCVPixelBufferIOSurfacePropertiesKey: @{}
    };
    AVCaptureConnection *preview = [_video connectionWithMediaType:AVMediaTypeVideo];
    if (preview.isVideoMirroringSupported) {
        preview.automaticallyAdjustsVideoMirroring = NO;
        preview.videoMirrored = [device.deviceType isEqual:AVCaptureDeviceTypeBuiltInWideAngleCamera];
    }
    [_video setSampleBufferDelegate:self queue:dispatch_queue_create("lapis.camera.frames", DISPATCH_QUEUE_SERIAL)];

    AVCaptureMetadataOutput *metadata = [AVCaptureMetadataOutput new];
    if ([_session canAddOutput:metadata]) {
        [_session addOutput:metadata];
        _metadata = metadata;
        [_metadata setMetadataObjectsDelegate:self queue:_queue];
        _metadata.metadataObjectTypes = @[];
        self.formats = _metadata.availableMetadataObjectTypes;
    }

    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center addObserver:self selector:@selector(interrupted:) name:AVCaptureDeviceWasDisconnectedNotification object:device];
    [center addObserver:self selector:@selector(interrupted:) name:AVCaptureSessionWasInterruptedNotification object:_session];
    [center addObserver:self selector:@selector(interrupted:) name:AVCaptureSessionRuntimeErrorNotification object:_session];
    [_session startRunning];
    return _session.running && device.connected;
}

- (void)start:(BOOL)user done:(Answer)done {
    if (_session || _closed) return done("INTERNAL", nil, nil);
    if (![self connect:user]) {
        [self end:YES];
        return done("HARDWARE_UNAVAILABLE", nil, nil);
    }
    done(NULL, nil, nil);
}

- (void)interrupted:(NSNotification *)note {
    // Notifications can arrive inside startRunning. Never stop on the posting thread.
    dispatch_async(_queue, ^{ [self end:YES]; });
}

- (void)end:(BOOL)failed {
    if (_closed) return;
    [NSNotificationCenter.defaultCenter removeObserver:self];
    @synchronized (_previews) {
        _closed = YES;
        self.failed = failed;
        [_previews removeAllObjects];
    }
    [_video setSampleBufferDelegate:nil queue:NULL];
    [_metadata setMetadataObjectsDelegate:nil queue:NULL];
    [_session stopRunning];
    _session = nil;
    _photos = nil;
    _video = nil;
    _metadata = nil;
    _jpeg = nil;
    if (_picture) _picture("HARDWARE_UNAVAILABLE", nil, nil);
    if (_reader) _reader(failed ? "HARDWARE_UNAVAILABLE" : NULL, nil, nil);
    _picture = _reader = nil;
}

- (uint32_t)attach:(CAMetalLayer *)layer ticket:(uint32_t)ticket {
    LapisCameraPreview *preview = [[LapisCameraPreview alloc] initWithLayer:layer];
    @synchronized (_previews) {
        if (_closed || !preview) return 0;
        _previews[@(ticket)] = preview;
    }
    return preview.slot;
}
- (void)detach:(uint32_t)ticket {
    @synchronized (_previews) { [_previews removeObjectForKey:@(ticket)]; }
}

- (void)captureOutput:(AVCaptureOutput *)output didOutputSampleBuffer:(CMSampleBufferRef)sample
       fromConnection:(AVCaptureConnection *)connection {
    [self publish:sample];
}

- (void)publish:(CMSampleBufferRef)sample {
    @autoreleasepool {
        NSArray *targets;
        @synchronized (_previews) { targets = _previews.allValues; }
        for (LapisCameraPreview *target in targets) {
            LithExternalStatus status = [target publish:CMSampleBufferGetImageBuffer(sample)
                time:CMSampleBufferGetPresentationTimeStamp(sample)];
            // Occlusion and resizing can temporarily invalidate the surface generation.
            if (status != LithExternalOK && status != LithExternalStale) {
                dispatch_async(_queue, ^{ [self end:YES]; });
                return;
            }
        }
    }
}

- (void)capture:(Answer)done {
    if (!_photos) return done("HARDWARE_UNAVAILABLE", nil, nil);
    if (_picture) return done("INTERNAL", nil, nil);
    _picture = done;
    AVCapturePhotoSettings *settings = [AVCapturePhotoSettings photoSettingsWithFormat:@{AVVideoCodecKey: AVVideoCodecTypeJPEG}];
    [_photos capturePhotoWithSettings:settings delegate:self];
}

- (void)captureOutput:(AVCapturePhotoOutput *)output didFinishProcessingPhoto:(AVCapturePhoto *)photo error:(NSError *)error {
    NSData *jpeg = error ? nil : photo.fileDataRepresentation;
    dispatch_async(_queue, ^{ if (self->_picture) self->_jpeg = jpeg; });
}
- (void)captureOutput:(AVCapturePhotoOutput *)output didFinishCaptureForResolvedSettings:(AVCaptureResolvedPhotoSettings *)settings
                error:(NSError *)error {
    dispatch_async(_queue, ^{
        if (!self->_picture) return;
        self->_picture(!error && self->_jpeg.length ? NULL : "INTERNAL", nil, self->_jpeg);
        self->_picture = nil;
        self->_jpeg = nil;
    });
}

- (void)read:(NSArray<NSString *> *)formats done:(Answer)done {
    if (_closed) return done(_failed ? "HARDWARE_UNAVAILABLE" : NULL, nil, nil);
    if (_reader) return done("INTERNAL", nil, nil);
    // AVFoundation raises if even one type is not available on this input.
    NSArray *offered = _metadata.availableMetadataObjectTypes;
    NSMutableArray *selected = [NSMutableArray array];
    for (NSString *type in formats) if ([offered containsObject:type]) [selected addObject:type];
    if (!selected.count) return done("UNSUPPORTED_OPTION", nil, nil);
    _reader = done;
    _metadata.metadataObjectTypes = selected;
}
- (void)stop {
    if (!_reader) return;
    _metadata.metadataObjectTypes = @[];
    _reader(NULL, nil, nil);
    _reader = nil;
}

- (void)metadataOutput:(AVCaptureMetadataOutput *)output didOutputMetadataObjects:(NSArray<AVMetadataObject *> *)objects
        fromConnection:(AVCaptureConnection *)connection {
    if (!_reader) return;
    for (AVMetadataObject *object in objects) {
        if (![object isKindOfClass:AVMetadataMachineReadableCodeObject.class] ||
            ![output.metadataObjectTypes containsObject:object.type]) continue;
        NSString *text = ((AVMetadataMachineReadableCodeObject *)object).stringValue;
        if (!text) continue;
        _metadata.metadataObjectTypes = @[];
        _reader(NULL, object.type, [text dataUsingEncoding:NSUTF8StringEncoding]);
        _reader = nil;
        return;
    }
}
@end

bool lapis_camera_declared(void) {
    @autoreleasepool {
        id reason = [NSBundle.mainBundle objectForInfoDictionaryKey:@"NSCameraUsageDescription"];
        return [reason isKindOfClass:NSString.class] &&
            [reason stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length > 0;
    }
}

void *lapis_camera_create(void) {
    @autoreleasepool { return (__bridge_retained void *)[LapisCapture new]; }
}
void lapis_camera_drop(void *camera) {
    LapisCapture *c = (__bridge_transfer LapisCapture *)camera;
    dispatch_async(c.queue, ^{ [c end:NO]; });
}
void lapis_camera_start(void *camera, bool user, void *token, CameraReply reply) {
    LapisCapture *c = (__bridge LapisCapture *)camera;
    dispatch_async(c.queue, ^{ @autoreleasepool { [c start:user done:answer(token, reply)]; } });
}
void lapis_camera_close(void *camera, void *token, CameraReply reply) {
    LapisCapture *c = (__bridge LapisCapture *)camera;
    dispatch_async(c.queue, ^{ [c end:NO]; reply(token, NULL, NULL, NULL, 0); });
}
void lapis_camera_capture(void *camera, void *token, CameraReply reply) {
    LapisCapture *c = (__bridge LapisCapture *)camera;
    dispatch_async(c.queue, ^{ [c capture:answer(token, reply)]; });
}
void lapis_camera_read(void *camera, const char *const *formats, size_t count, void *token, CameraReply reply) {
    @autoreleasepool {
        LapisCapture *c = (__bridge LapisCapture *)camera;
        NSMutableArray *types = [NSMutableArray array];
        for (size_t i = 0; i < count; ++i) [types addObject:[NSString stringWithUTF8String:formats[i]]];
        dispatch_async(c.queue, ^{ [c read:types done:answer(token, reply)]; });
    }
}
void lapis_camera_stop(void *camera) {
    LapisCapture *c = (__bridge LapisCapture *)camera;
    dispatch_async(c.queue, ^{ [c stop]; });
}
bool lapis_camera_failed(void *camera) {
    return ((__bridge LapisCapture *)camera).failed;
}
void lapis_camera_formats(void *camera, void *context, void (*add)(void *, const char *)) {
    @autoreleasepool {
        for (NSString *type in ((__bridge LapisCapture *)camera).formats) add(context, type.UTF8String);
    }
}
uint32_t lapis_camera_attach(void *camera, uint32_t ticket, void *layer) {
    return [(__bridge LapisCapture *)camera attach:(__bridge CAMetalLayer *)layer ticket:ticket];
}
void lapis_camera_detach(void *camera, uint32_t ticket) {
    @autoreleasepool { [(__bridge LapisCapture *)camera detach:ticket]; }
}
