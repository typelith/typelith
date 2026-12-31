// Main serializes iOS lifecycle and commit decisions. Neither encoding
// nor drawable acquisition nor scheduling callbacks hold an application lock.
#import "darwin_presenter.h"
#import <QuartzCore/CATransaction.h>
#import <objc/runtime.h>
#import <os/lock.h>
#if TARGET_OS_IOS
#import <UIKit/UIKit.h>
#import "session.h"
#if defined(LITH_LAPIS_PLATFORM)
#import "lith_edit_ios.h"
#import "ios_platform_view.h"
extern void lith_ios_apply_layout(uint64_t, const double *);
#endif
#endif
#if defined(LITH_OS_TESTER)
#import "os_tester_macos.h"
#endif

#if defined(LITH_LAPIS_PLATFORM)
extern const void *lith_frame_geometry(uint32_t *frame, uint64_t *layoutEpoch, double viewport[3]);
extern void lith_frame_geometry_release(const void *snapshot);
#endif
#if TARGET_OS_OSX && defined(LITH_LAPIS_PLATFORM)
#import "session.h"
#endif

@class PresentationPacket;
@interface DarwinPresenter : NSObject {
@public
#if TARGET_OS_OSX
    // Main changes the mode of presentation between two commits of T0, never during one.
    os_unfair_lock commits;
    // The layout epoch Main waits for (0: none), `ready`, its frame, and `queued`, the newest frame Main has yet to show otherwise.
    // Taken by callbacks of Metal, so not `commits`.
    os_unfair_lock handoff;
    uint64_t awaited;
#endif
    SurfaceControl control;
    _Atomic uint64_t encoded, submitted, presentationAccepted, displayed, dropped;
    _Atomic bool transactional;
    _Atomic uint32_t acceptedFrame;
    _Atomic uint64_t lastLayout;
    uint64_t lastPresented, lastGeometryGeneration;
}
@property(nonatomic, strong) id<MTLCommandQueue> stagingQueue;
@property(nonatomic, strong) dispatch_group_t inflight;
@property(nonatomic) uint64_t configuration;
#if TARGET_OS_OSX
@property(nonatomic, strong) PresentationPacket *ready, *queued;
#endif
#if TARGET_OS_IOS
// Main confined. Keep one committed tail for each independent device queue.
@property(nonatomic, strong) NSMapTable<id<MTLCommandQueue>, id<MTLCommandBuffer>> *tails;
// A standalone Step client may sleep on Main between requests. These
// queues never synchronously dispatch to Main or perform drawable work.
@property(nonatomic, strong) dispatch_queue_t offscreen;
@property(nonatomic) BOOL underlays;
@property(nonatomic) BOOL sceneVisible;
@property(nonatomic) BOOL suspended;
#endif
@end

static void transition(DarwinPresenter *p, SurfacePhase phase) {
    if (!p) return;
    uint64_t old = atomic_load_explicit(&p->control.state, memory_order_acquire);
    if ((old & 255) == phase || (old & 255) == LDPDestroyed) return;
    uint64_t epoch = old >> 8;
    if (!(phase == LDPBackgrounded && (old & 255) == LDPInactive)) ++epoch;
    if (epoch > UINT64_MAX >> 8) { epoch = UINT64_MAX >> 8; phase = LDPDestroyed; }
    atomic_store(&p->acceptedFrame, 0);
    atomic_store_explicit(&p->control.state, (epoch << 8) | phase, memory_order_release);
}
#if TARGET_OS_IOS
static void drain(DarwinPresenter *p) {
    __block NSArray *tails;
    void (^take)(void) = ^{
        tails = p.tails.objectEnumerator.allObjects;
        [p.tails removeAllObjects];
    };
    if (p.offscreen) dispatch_sync(p.offscreen, take); else take();
    for (id<MTLCommandBuffer> cb in tails) [cb waitUntilScheduled];
}
#endif

@implementation DarwinPresenter
#if TARGET_OS_IOS
- (void)resign:(NSNotification *)note {
    self.suspended = YES;
    transition(self, LDPInactive);
}
- (void)background:(NSNotification *)note {
    self.suspended = YES;
    transition(self, LDPBackgrounded);
    drain(self);
}
- (void)active:(NSNotification *)note {
    self.suspended = NO;
    transition(self, self.sceneVisible ? LDPActive : LDPOccluded);
}
#endif
@end

static char surfaceKey;
DarwinPresenter *LDPSurface(CAMetalLayer *layer) {
    if (layer) return objc_getAssociatedObject(layer, &surfaceKey);
    DarwinPresenter *p = [DarwinPresenter new];
#if TARGET_OS_IOS
    void (^install)(void) = ^{
        p.tails = [NSMapTable strongToStrongObjectsMapTable];
        p.offscreen = dispatch_queue_create("lith.metal.offscreen", DISPATCH_QUEUE_SERIAL);
        p.sceneVisible = YES;
        NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
        [center addObserver:p selector:@selector(resign:) name:UIApplicationWillResignActiveNotification object:nil];
        [center addObserver:p selector:@selector(background:) name:UIApplicationDidEnterBackgroundNotification object:nil];
        [center addObserver:p selector:@selector(active:) name:UIApplicationDidBecomeActiveNotification object:nil];
        UIApplicationState state = UIApplication.sharedApplication.applicationState;
        p.suspended = state != UIApplicationStateActive;
        transition(p, state == UIApplicationStateBackground ? LDPBackgrounded :
                      state == UIApplicationStateInactive ? LDPInactive : LDPActive);
    };
    if (NSThread.isMainThread) install(); else dispatch_sync(dispatch_get_main_queue(), install);
#else
    // A private macOS offscreen queue has no scene lifecycle.
    atomic_init(&p->control.state, (1ull << 8) | LDPActive);
#endif
    return p;
}

void LDPConfigure(CAMetalLayer *layer, BOOL visible, BOOL transactional) {
    if (!layer) return;
    DarwinPresenter *p = LDPSurface(layer);
    if (!p || (atomic_load(&p->control.state) & 255) == LDPDestroyed) {
        p = [DarwinPresenter new];
        p.inflight = dispatch_group_create();
#if TARGET_OS_IOS
        p.tails = [NSMapTable strongToStrongObjectsMapTable];
#endif
        objc_setAssociatedObject(layer, &surfaceKey, p, OBJC_ASSOCIATION_RETAIN);
    }
    uint64_t config = ++p.configuration;
    const BOOL asked = visible;  // a retry asks again for this, not for what the suspension left of it
#if TARGET_OS_IOS
    p.sceneVisible = visible;
    visible = visible && !p.suspended;
#endif
    BOOL changeOpacity = NO;
    BOOL requested = transactional;
#if TARGET_OS_IOS && defined(LITH_LAPIS_PLATFORM)
    BOOL underlays = LithRoot(layer).underlays;
    transactional |= underlays;
    changeOpacity = underlays != p.underlays;
#endif
    if (changeOpacity || p->transactional != transactional || layer.presentsWithTransaction != transactional) {
        transition(p, LDPInactive);
        if (dispatch_group_wait(p.inflight, DISPATCH_TIME_NOW) != 0) {
            // No new leases while the old generation drains. If another
            // activation, detach, or overlay change wins, this request expires.
            dispatch_group_notify(p.inflight, dispatch_get_main_queue(), ^{
                if (p.configuration == config && LDPSurface(layer) == p)
                    LDPConfigure(layer, asked, requested);
            });
            return;
        }
#if TARGET_OS_IOS && defined(LITH_LAPIS_PLATFORM)
        if (changeOpacity) {
            p.underlays = underlays;
            LithRoot(layer).canvas.opaque = !underlays;
            layer.opaque = !underlays;
            if (underlays) layer.backgroundColor = NULL;
        }
#endif
        p->transactional = transactional;
        layer.presentsWithTransaction = transactional;
    }
    transition(p, visible ? LDPActive : LDPOccluded);
}

void LDPResign(CAMetalLayer *layer) {
    if (!layer) return;
    DarwinPresenter *p = LDPSurface(layer);
    ++p.configuration;
#if TARGET_OS_IOS
    p.sceneVisible = NO;
#endif
    transition(p, LDPInactive);
}
void LDPBackground(CAMetalLayer *layer) {
    if (!layer) return;
    DarwinPresenter *p = LDPSurface(layer);
    transition(p, LDPBackgrounded);
    ++p.configuration;
#if TARGET_OS_IOS
    drain(p);
#endif
}
void LDPInvalidate(CAMetalLayer *layer) {
    if (!layer) return;
    DarwinPresenter *p = LDPSurface(layer);
    transition(p, LDPInvalidating);
    ++p.configuration;
#if TARGET_OS_IOS
    drain(p);
#endif
    transition(p, LDPDrained);
    transition(p, LDPDestroyed);
}

void LDPClear(CAMetalLayer *layer, uint32_t rgba) {
    // Main never acquires a drawable, including before the first worker frame.
    CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
    CGFloat components[] = { (rgba >> 24)/255., ((rgba >> 16)&255)/255., ((rgba >> 8)&255)/255., 1 };
    CGColorRef color = CGColorCreate(rgb, components);
    layer.backgroundColor = color;
    CGColorRelease(color);
    CGColorSpaceRelease(rgb);
}

uint64_t LDPAcquire(DarwinPresenter *p) {
    if (!p) return 0;
    uint64_t state = atomic_load_explicit(&p->control.state, memory_order_acquire);
    SurfacePhase phase = state & 255;
    return phase == LDPActive || phase == LDPResizing ? state : 0;
}
BOOL LDPCurrent(DarwinPresenter *p, uint64_t generation) {
    return generation && LDPAcquire(p) == generation;
}

BOOL LDPAnchor(DarwinPresenter *p, uint32_t frame) {
    return p && frame && frame == atomic_load(&p->acceptedFrame);
}

typedef struct { double size[3]; } Viewport; // points, and pixels per point

// Only owned Objective-C resources and copied geometry leave T0. Encoding
// inputs (in particular Rust slices) have already been consumed.
@interface PresentationPacket : NSObject {
@public
    uint64_t generation, ticket, sid, revision, layoutEpoch;
    uint32_t frameID;
#if defined(LITH_OS_TESTER)
    TesterFrame timing;
#endif
    const void *hitSnapshot;
    double layout[13];
    Viewport viewport;
    BOOL hasLayout;
    id<CAMetalDrawable> drawable;
    id<MTLCommandBuffer> command;
    id leases;
    void *session;
}
@end
@implementation PresentationPacket
- (void)dealloc {
#if defined(LITH_LAPIS_PLATFORM)
    if (hitSnapshot) lith_frame_geometry_release(hitSnapshot);
#endif
#if defined(LITH_LAPIS_PLATFORM)
    if (session) lith_session_release(session);
#endif
}
@end

#if TARGET_OS_OSX && defined(LITH_LAPIS_PLATFORM)
// Main. The layer keeps the size of the picture on it, not that of a newer notification.
static void place(CAMetalLayer *layer, Viewport v) {
    layer.contentsScale = v.size[2];
    layer.frame = CGRectMake(0, layer.superlayer.bounds.size.height - v.size[1], v.size[0], v.size[1]);
}
#endif

// Main, when Metal has scheduled the frame: the picture, and what moves with it, in the current transaction.
static void show(DarwinPresenter *p, PresentationPacket *packet) {
    if (!LDPCurrent(p, packet->generation) || packet->ticket <= p->lastPresented ||
        packet->layoutEpoch < p->lastLayout ||
        packet->command.status == MTLCommandBufferStatusError) { ++p->dropped; return; }
#if TARGET_OS_IOS && defined(LITH_LAPIS_PLATFORM)
    if (!LithSlotsCurrent(packet->drawable.layer, packet->hitSnapshot)) { ++p->dropped; return; }
    LITH_SESSION_SCOPE(packet->session);
    if (packet->hasLayout && !lith_edit_ios_accept(packet->hitSnapshot, packet->sid, packet->revision)) {
        ++p->dropped;
        return;
    }
#endif
    p->lastPresented = packet->ticket;
    BOOL still = CATransaction.disableActions;
    CATransaction.disableActions = YES;
#if TARGET_OS_IOS && defined(LITH_LAPIS_PLATFORM)
    LithSlotsAccept(packet->drawable.layer, packet->hitSnapshot, packet->viewport.size[2], packet->generation);
    if (packet->hasLayout) lith_ios_apply_layout(packet->sid, packet->layout);
#elif TARGET_OS_OSX && defined(LITH_LAPIS_PLATFORM)
    if (packet->hitSnapshot) place(packet->drawable.layer, packet->viewport);
#endif
    [packet->drawable present];
    CATransaction.disableActions = still;
    atomic_store(&p->acceptedFrame, packet->frameID);
    ++p->presentationAccepted;
#if TARGET_OS_OSX && defined(LITH_LAPIS_PLATFORM)
    lith_size_drawn(packet->session, packet->layoutEpoch);
#endif
}

#if TARGET_OS_OSX && defined(LITH_LAPIS_PLATFORM)
// A callback of Metal. A frame that will not be shown gives its drawable back at once: the layer has three, and the frame Main waits for
// needs one while Main shows none.
static void handOver(DarwinPresenter *p, PresentationPacket *packet) {
    PresentationPacket *unseen = packet;
    os_unfair_lock_lock(&p->handoff);
    BOOL wanted = p->awaited && packet->layoutEpoch >= p->awaited && packet->command.status != MTLCommandBufferStatusError;
    BOOL post = !p->awaited && !p.queued;
    if (wanted) {
        unseen = p.ready;
        p.ready = packet;
    } else if (!p->awaited) {
        unseen = p.queued;
        p.queued = packet;
    }
    os_unfair_lock_unlock(&p->handoff);
    if (unseen) ++p->dropped;
    if (wanted) lith_size_drawn(packet->session, packet->layoutEpoch);
    if (!post) return;
    dispatch_async(dispatch_get_main_queue(), ^{
        os_unfair_lock_lock(&p->handoff);
        PresentationPacket *next = p.queued;
        p.queued = nil;
        os_unfair_lock_unlock(&p->handoff);
        if (!next) return;
        [CATransaction begin];
        show(p, next);
        [CATransaction commit];
    });
}

BOOL LDPTransactional(CAMetalLayer *layer, BOOL on) {
    DarwinPresenter *p = LDPSurface(layer);
    if (!layer || !p) return NO;
    if (p->transactional == on && layer.presentsWithTransaction == on) return YES;
    SurfacePhase phase = atomic_load(&p->control.state) & 255;
    if (phase != LDPActive && phase != LDPOccluded) return NO;
    ++p.configuration;
    os_unfair_lock_lock(&p->commits);
    transition(p, LDPInactive);
    os_unfair_lock_unlock(&p->commits);
    // The GPU ends a frame within a few milliseconds, and none starts meanwhile.
    BOOL drained = dispatch_group_wait(p.inflight, dispatch_time(DISPATCH_TIME_NOW, 8 * NSEC_PER_MSEC)) == 0;
    if (drained) {
        p->transactional = on;
        layer.presentsWithTransaction = on;
    }
    transition(p, phase);
    return drained;
}

void LDPShowSize(CAMetalLayer *layer, void *session, uint64_t epoch) {
    DarwinPresenter *p = LDPSurface(layer);
    os_unfair_lock_lock(&p->handoff);
    p->awaited = epoch;
    PresentationPacket *old = p.queued;
    p.queued = nil;
    os_unfair_lock_unlock(&p->handoff);
    if (old) ++p->dropped;
    old = nil;
    lith_size_await(session);
    os_unfair_lock_lock(&p->handoff);
    PresentationPacket *packet = p.ready;
    p.ready = nil;
    p->awaited = 0;
    os_unfair_lock_unlock(&p->handoff);
    // No transaction of its own: AppKit commits the window's new frame in the one that is open.
    if (packet) show(p, packet);
}
#endif

id<CAMetalDrawable> LDPDrawable(CAMetalLayer *layer) {
#if defined(LITH_OS_TESTER)
    tester_drawable_begin();
#endif
    id<CAMetalDrawable> drawable = [layer nextDrawable];
#if defined(LITH_OS_TESTER)
    tester_drawable_end(drawable != nil);
#endif
    return drawable;
}

BOOL LDPSubmit(DarwinPresenter *p, uint64_t generation, id<MTLCommandBuffer> command,
               id<CAMetalDrawable> drawable, id frameLeases) {
    if (!command || !LDPCurrent(p, generation)) return NO;
    PresentationPacket *packet = [PresentationPacket new];
    packet->generation = generation;
    packet->ticket = atomic_fetch_add(&p->encoded, 1) + 1;
#if defined(LITH_LAPIS_PLATFORM)
    if (drawable) packet->hitSnapshot = lith_frame_geometry(&packet->frameID, &packet->layoutEpoch, packet->viewport.size);
#endif
    packet->drawable = drawable;
#if defined(LITH_OS_TESTER)
    if (drawable) packet->timing = tester_frame(packet->frameID, packet->ticket);
#endif
    packet->leases = frameLeases;
    packet->command = command;
#if TARGET_OS_OSX && defined(LITH_LAPIS_PLATFORM)
    if (drawable) packet->session = lith_session_current();
#elif TARGET_OS_IOS && defined(LITH_LAPIS_PLATFORM)
    if (drawable && p->transactional) {
        packet->session = lith_session_current();
        packet->hasLayout = lith_edit_ios_layout(packet->hitSnapshot, &packet->sid, &packet->revision, packet->layout);
    }
#endif
    __block BOOL accepted = NO;
    void (^commit)(void) = ^{
        if (!LDPCurrent(p, packet->generation)) return;
        if (packet->drawable && packet->layoutEpoch < p->lastLayout) return;
#if TARGET_OS_IOS && defined(LITH_LAPIS_PLATFORM)
        if (packet->drawable && !LithSlotsCurrent(packet->drawable.layer, packet->hitSnapshot)) return;
#endif
        id<MTLCommandBuffer> cb = packet->command;
#if defined(LITH_OS_TESTER)
        TesterFrame timing = packet->timing;
        uint64_t token = packet->drawable ? tester_reserve() : 0;
#endif
        if (packet->drawable) {
#if !TARGET_OS_SIMULATOR
            // Simulator's MTLDrawable lacks the presentation callback. Do
            // not infer physical display from scheduling or completion.
            [packet->drawable addPresentedHandler:^(id<MTLDrawable> frame) {
#if defined(LITH_OS_TESTER)
                tester_presented(timing, token, frame.presentedTime);
#endif
                if (frame.presentedTime > 0) ++p->displayed;
                else ++p->dropped;
            }];
#endif
            if (p->transactional) {
                // Never wait for Main inside this handler. Metal scheduling
                // waits include execution of the handler itself.
                [cb addScheduledHandler:^(id<MTLCommandBuffer> scheduled) {
                    (void)scheduled;
#if TARGET_OS_OSX && defined(LITH_LAPIS_PLATFORM)
                    handOver(p, packet);
#else
                    dispatch_async(dispatch_get_main_queue(), ^{
                        [CATransaction begin];
                        show(p, packet);
                        [CATransaction commit];
                    });
#endif
                }];
            } else {
                [cb presentDrawable:packet->drawable];
            }
        }
        dispatch_group_t inflight = p.inflight;
        if (!packet->drawable) inflight = nil;
        if (inflight || packet->leases) {
            if (inflight) dispatch_group_enter(inflight);
            // A scheduled packet may die before GPU completion. Retain
            // external image planes independently until the completion fence.
            __block id leases = packet->leases;
            packet->leases = nil;
            [cb addCompletedHandler:^(id<MTLCommandBuffer> completed) {
                (void)completed;
                leases = nil;
                if (inflight) dispatch_group_leave(inflight);
            }];
        }
#if defined(LITH_OS_TESTER)
        if (token) {
            tester_submit(token);
            [cb addCompletedHandler:^(id<MTLCommandBuffer> done) { tester_completed(done); }];
        }
#endif
        [cb commit];
        if (packet->drawable && !p->transactional) {
            atomic_store(&p->acceptedFrame, packet->frameID);
            ++p->presentationAccepted;
#if TARGET_OS_OSX && defined(LITH_LAPIS_PLATFORM)
            lith_size_drawn(packet->session, packet->layoutEpoch);
#endif
        }
#if !TARGET_OS_IOS && defined(LITH_LAPIS_PLATFORM)
        // The serial render thread observes accepted layout epochs. Main
        // owns child bounds. Never infer committed dimensions from a newer
        // window notification or retain drawable leases while Main is busy.
        if (!p->transactional && packet->drawable && packet->hitSnapshot &&
            (packet->layoutEpoch != p->lastLayout || p->lastGeometryGeneration != generation)) {
            p->lastGeometryGeneration = generation;
            CAMetalLayer *layer = packet->drawable.layer;
            Viewport viewport = packet->viewport;
            uint64_t ticket = packet->ticket;
            dispatch_async(dispatch_get_main_queue(), ^{
                if (!LDPCurrent(p, generation) || ticket <= p->lastPresented) return;
                p->lastPresented = ticket;
                [CATransaction begin];
                [CATransaction setDisableActions:YES];
                place(layer, viewport);
                [CATransaction commit];
            });
        }
#endif
        if (packet->drawable) p->lastLayout = packet->layoutEpoch;
#if TARGET_OS_IOS
        [p.tails setObject:cb forKey:cb.commandQueue];
#endif
        ++p->submitted;
        accepted = YES;
    };
#if TARGET_OS_IOS
    // Main only arbitrates the commit. It never joins T0 or waits for
    // drawable acquisition. Presentation and geometry are asynchronous.
    if (p.offscreen) dispatch_sync(p.offscreen, commit);
    else if (!NSThread.isMainThread) dispatch_sync(dispatch_get_main_queue(), commit);
    else commit();
#else
    os_unfair_lock_lock(&p->commits);
    commit();
    os_unfair_lock_unlock(&p->commits);
#endif
    return accepted;
}

LDPFrameCounters ldp_counters(void *layer, uint64_t simulated) {
    DarwinPresenter *p = LDPSurface((__bridge CAMetalLayer *)layer);
    if (!p) return (LDPFrameCounters){.simulated=simulated,.dropped=simulated};
    uint64_t submitted = atomic_load(&p->submitted);
    uint64_t skipped = simulated > submitted ? simulated - submitted : 0;
    return (LDPFrameCounters){simulated, atomic_load(&p->encoded), submitted,
        atomic_load(&p->presentationAccepted), atomic_load(&p->displayed),
        skipped + atomic_load(&p->dropped)};
}

void ldp_release(void *object) { (void)CFBridgingRelease(object); }

int ldp_present_cpu(void *raw, const uint32_t *pixels, int w, int h) {
    @autoreleasepool {
        CAMetalLayer *layer = (__bridge CAMetalLayer *)raw;
        DarwinPresenter *p = LDPSurface(layer);
        uint64_t state = LDPAcquire(p);
        if (!state) return 0;
        CGSize size = CGSizeMake(w, h);
        if (!CGSizeEqualToSize(layer.drawableSize, size)) layer.drawableSize = size;
        if (!LDPCurrent(p,state)) return 0;
        id<CAMetalDrawable> d = LDPDrawable(layer);
        if (!LDPCurrent(p,state) || !d || d.texture.width != (NSUInteger)w || d.texture.height != (NSUInteger)h) return 0;
        if (!p.stagingQueue) p.stagingQueue = [layer.device newCommandQueue];
        NSUInteger row = ((NSUInteger)w * 4 + 255) & ~(NSUInteger)255;
        id<MTLBuffer> buffer = [layer.device newBufferWithLength:row * h options:MTLResourceStorageModeShared];
        if (!buffer) return 0;
        for (int y=0; y<h; y++) {
            uint32_t *line = (uint32_t *)((char *)buffer.contents + y*row);
            for (int x=0; x<w; x++) {
                uint32_t v = pixels[y*w+x];
                line[x] = (v & 0xff00ff00u) | ((v & 255) << 16) | ((v >> 16) & 255);
            }
        }
        if (!LDPCurrent(p,state)) return 0;
        id<MTLCommandBuffer> cb = [p.stagingQueue commandBuffer];
        id<MTLBlitCommandEncoder> blit = [cb blitCommandEncoder];
        if (!blit) return 0;
        [blit copyFromBuffer:buffer sourceOffset:0 sourceBytesPerRow:row sourceBytesPerImage:row*h
                  sourceSize:MTLSizeMake(w,h,1) toTexture:d.texture destinationSlice:0
            destinationLevel:0 destinationOrigin:MTLOriginMake(0,0,0)];
        [blit endEncoding];
        return LDPSubmit(p,state,cb,d,buffer);
    }
}
