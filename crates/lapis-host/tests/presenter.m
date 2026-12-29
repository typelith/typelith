// Headless interleaving probe. The fake command implements the exact messages
// used by an offscreen commit. No drawable, display or Metal device required.
#import "../native/darwin_presenter.h"
#import <assert.h>
#import <QuartzCore/CATransaction.h>

extern int ldp_present_cpu(void *,const uint32_t *,int,int);
@interface TestLayer : NSObject
@property BOOL presentsWithTransaction;
@property CGSize drawableSize;
@property(strong) dispatch_semaphore_t started;
@property(strong) dispatch_semaphore_t acquired;
@end
@implementation TestLayer
- (id)nextDrawable {
    dispatch_semaphore_signal(_started);
    dispatch_semaphore_wait(_acquired, DISPATCH_TIME_FOREVER);
    // Accessing texture on the stale result would be an unrecognized selector.
    return [NSObject new];
}
@end

@interface TestCommand : NSObject
@property int commits;
@property(copy) MTLCommandBufferHandler scheduled;
@property(copy) MTLCommandBufferHandler completed;
@property MTLCommandBufferStatus status;
@property int presents;
@end
@implementation TestCommand
- (CALayer *)layer { return nil; }
- (void)commit { ++_commits; }
- (void)addPresentedHandler:(MTLDrawablePresentedHandler)handler {}
- (void)addScheduledHandler:(MTLCommandBufferHandler)handler { self.scheduled = handler; }
- (void)addCompletedHandler:(MTLCommandBufferHandler)handler { self.completed = handler; }
- (void)present {
    assert(NSThread.isMainThread && CATransaction.disableActions && _commits == 1);
    ++_presents;
}
- (void)finish {
    self.scheduled((id)self);
    self.scheduled = nil;
    self.completed((id)self);
    self.completed = nil;
    [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
}
@end

#if defined(LITH_LAPIS_PLATFORM)
// What the Rust side of the host answers, for the frames of a window that changes its size.
static uint32_t frame;
static uint64_t epoch, drawn;
static void (^whileWaiting)(void);
void *lith_session_current(void) { return &epoch; }
void lith_session_release(void *session) { assert(session == &epoch); }
const void *lith_frame_geometry(uint32_t *id, uint64_t *layout, double viewport[3]) {
    *id = ++frame;
    *layout = epoch;
    viewport[0] = 100 + epoch; viewport[1] = 50; viewport[2] = 2;
    return &frame;
}
void lith_frame_geometry_release(const void *snapshot) { assert(snapshot == &frame); }
void lith_size_drawn(void *session, uint64_t seq) { drawn = MAX(drawn, seq); }
void lith_size_await(void *session) { whileWaiting(); }

@interface SizedFrame : TestCommand
@property(strong) CALayer *layer;
@property CGFloat shownWidth;
@end
@implementation SizedFrame
- (void)present { [super present]; self.shownWidth = self.layer.frame.size.width; }
- (void)presentDrawable:(id)drawable { ++self.presents; }
@end
static SizedFrame *submit(DarwinPresenter *p, CALayer *layer) {
    SizedFrame *f = [SizedFrame new];
    f.layer = layer;
    assert(LDPSubmit(p, LDPAcquire(p), (id)f, (id)f, nil));
    return f;
}
static void onMetalsThread(void (^work)(void)) {
    dispatch_sync(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), work);
}
static void sizes(void) {
    CALayer *window = [CALayer layer];
    window.frame = CGRectMake(0, 0, 100, 50);
    CAMetalLayer *layer = [CAMetalLayer layer];
    [window addSublayer:layer];
    LDPConfigure(layer, YES, NO);
    DarwinPresenter *p = LDPSurface(layer);
    epoch = 1;
    SizedFrame *first = submit(p, layer);
    assert(first.presents == 1 && drawn == 1 && !layer.presentsWithTransaction);
    assert(!LDPTransactional(layer, YES) && LDPAcquire(p) && !layer.presentsWithTransaction); // `first` is still under way
    first.completed((id)first);
    assert(LDPTransactional(layer, YES) && layer.presentsWithTransaction);

    // A frame of the old size, then the one Main waits for: shown by Main before it goes on, with the layer in its size.
    __block SizedFrame *old, *wanted;
    whileWaiting = ^{ onMetalsThread(^{
        epoch = 1; old = submit(p, layer);
        old.scheduled((id)old);
        assert(drawn == 1);
        epoch = 2; wanted = submit(p, layer);
        wanted.scheduled((id)wanted);
        assert(drawn == 2 && !wanted.presents);
    }); };
    LDPShowSize(layer, &epoch, 2);
    assert(wanted.presents == 1 && wanted.shownWidth == 102);
    [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    assert(!old.presents);

    // A frame that Main has yet to show gives way to the one it waits for.
    SizedFrame *waiting = submit(p, layer);
    waiting.scheduled((id)waiting);
    // Main waits no longer. The late frame is shown when it comes.
    __block SizedFrame *late;
    whileWaiting = ^{ onMetalsThread(^{ epoch = 3; late = submit(p, layer); }); };
    LDPShowSize(layer, &epoch, 3);
    assert(!late.presents && layer.frame.size.width == 102);
    late.scheduled((id)late);
    [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    assert(late.presents == 1 && late.shownWidth == 103 && !waiting.presents);
    waiting.completed((id)waiting);

    old.completed((id)old); wanted.completed((id)wanted); late.completed((id)late);
    assert(LDPTransactional(layer, NO) && !layer.presentsWithTransaction && LDPAcquire(p));
    puts("PASS a size and its frame in one transaction, a late frame");
}
#else
static void sizes(void) {}
#endif

int main(void) {
    sizes();
    @autoreleasepool {
        CAMetalLayer *layer = (id)[TestLayer new];
        TestCommand *command = [TestCommand new];
        LDPConfigure(layer, YES, NO);
        DarwinPresenter *surface = LDPSurface(layer);
        uint64_t before = LDPAcquire(surface);
        assert(before);
        dispatch_semaphore_t started = dispatch_semaphore_create(0);
        dispatch_semaphore_t acquired = dispatch_semaphore_create(0);
        ((TestLayer *)(id)layer).started = started;
        ((TestLayer *)(id)layer).acquired = acquired;
        dispatch_group_t work = dispatch_group_create();
        dispatch_group_async(work, dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            assert(LDPCurrent(surface, before));
            uint32_t color = 0;
            assert(!ldp_present_cpu((__bridge void *)layer,&color,1,1));
            assert(!LDPSubmit(surface, before, (id)command, nil, nil));
        });
        assert(!dispatch_semaphore_wait(started, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC)));
        LDPResign(layer);
        assert(!LDPAcquire(surface));
        LDPBackground(layer);
        assert(!LDPAcquire(surface));
        LDPConfigure(layer, YES, NO);
        uint64_t resumed = LDPAcquire(surface);
        assert(resumed && resumed != before);
        dispatch_semaphore_signal(acquired);
        assert(!dispatch_group_wait(work, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC)));
        assert(command.commits == 0);
        assert(LDPSubmit(surface, resumed, (id)command, nil, nil));
        assert(command.commits == 1);
        LDPConfigure(layer, NO, NO);
        assert(!LDPSubmit(surface, resumed, (id)command, nil, nil));
        LDPFrameCounters counters = ldp_counters((__bridge void *)layer, 3);
        assert(counters.simulated == 3 && counters.encoded == 1 && counters.submitted == 1);
        assert(counters.presentation_accepted == 0 && counters.displayed == 0 && counters.dropped == 2);
        LDPInvalidate(layer);
        assert(!LDPAcquire(surface));
        LDPConfigure(layer, YES, NO);
        DarwinPresenter *replacement = LDPSurface(layer);
        assert(replacement != surface && LDPAcquire(replacement));
        assert(!LDPSubmit(surface, resumed, (id)command, nil, nil));
        assert(command.commits == 1);
        LDPConfigure(layer, YES, YES);
        uint64_t overlay = LDPAcquire(replacement);
        assert(layer.presentsWithTransaction && overlay);
        LDPConfigure(layer, YES, YES);
        assert(LDPCurrent(replacement, overlay));
        TestCommand *a = [TestCommand new], *b = [TestCommand new];
        __weak NSObject *weakLease;
        @autoreleasepool {
            NSObject *lease = [NSObject new];
            weakLease = lease;
            assert(LDPSubmit(replacement, overlay, (id)a, (id)a, lease));
        }
        assert(weakLease);
        assert(LDPSubmit(replacement, overlay, (id)b, (id)b, nil));
        assert(!a.presents && !b.presents);
        [b finish];
        assert(weakLease);
        [a finish];
        assert(!weakLease);
        assert(b.presents == 1 && !a.presents);
        TestCommand *late = [TestCommand new];
        assert(LDPSubmit(replacement, overlay, (id)late, (id)late, nil));
        LDPConfigure(layer, YES, NO);
        assert(!LDPAcquire(replacement) && layer.presentsWithTransaction);
        [late finish];
        assert(!late.presents && !layer.presentsWithTransaction && LDPAcquire(replacement));
        puts("PASS scheduled atomic transaction, reversed readiness, generation drain");
        puts("PASS blocked acquisition, stale generation, background, occlusion, replacement");
    }
    return 0;
}
