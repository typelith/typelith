// Main owns UIKit and the scene-to-session association. Render only sees
// retained layer leases, atomic snapshots and the display clock.
#import <objc/runtime.h>
#import <UIKit/UIKit.h>
#import <GameController/GameController.h>
#import <QuartzCore/QuartzCore.h>
#import <pthread.h>
#import "lith_lapis_ios.h"
#import "darwin_presenter.h"
#import "session.h"
#import "surface_effect.h"
#import "metrics.h"
#import "ios_input.h"
#import "ios_platform_view.h"
#import "ios_accessibility.h"
#import "pointer.h"
#import "keys.h"
#include "lith_wire.gen.h"

extern void lith_platform_input(uint32_t, uint64_t, uint32_t, double, double);
extern void lith_scene_event(void *, double);
extern uint64_t lith_scene_id(void *);
@interface LithAppDelegate : UIResponder <UIApplicationDelegate>
@property void *endpoint;
@property uint32_t nextScene;
@end
static LithAppDelegate *appHost(void) {
    id delegate = UIApplication.sharedApplication.delegate;
    return [delegate isKindOfClass:LithAppDelegate.class] ? delegate : nil;
}
@interface LithIOSView : UIView
- (void)cancelContacts;
@end

@interface LithCtx : NSObject <UIGestureRecognizerDelegate>
@property uint32_t sceneID;
@property(strong) CAMetalLayer *layer;
@property(strong) CADisplayLink *link;
@property(strong) NSCondition *wake;
@property double scale, fps;
@property BOOL visible, overlay, stopped;
@property uint64_t tick, seen, lastWake;
@property void *session;
@property CGRect observedKeyboard;
- (void)publishMetrics;
- (void)activate:(BOOL)visible;
- (void)disconnect;
@end

// Only unclaimed mounts enter this Main-confined queue. Once bound, the
// layer delegate and window handle own their own context.
static NSMutableArray<LithCtx *> *pending(void) {
    static NSMutableArray *queue;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ queue = [NSMutableArray new]; });
    return queue;
}
static char mountKey;
static LithCtx *mount(CAMetalLayer *layer) {
    if (!layer) return nil;
    LithCtx *ctx = objc_getAssociatedObject(layer, &mountKey);
    if (!ctx) {
        ctx = [LithCtx new];
        ctx.layer = layer;
        ctx.wake = [NSCondition new];
        objc_setAssociatedObject(layer, &mountKey, ctx, OBJC_ASSOCIATION_RETAIN);
        LithAppDelegate *host = appHost();
        ctx.sceneID = ++host.nextScene;
        [pending() addObject:ctx];
        if (host.endpoint) lith_scene_event(host.endpoint, ctx.sceneID);
    }
    return ctx;
}
static LithCtx *bound(void) {
    // Only unscoped legacy embedding calls may address the sole view.
    // Late callbacks from a detached scene never fall through to a sibling.
    if (lith_session_unbound()) return lith_ios_context(NULL);
    void *token = lith_session_current();
    LithCtx *ctx = lith_ios_context(token);
    lith_session_release(token);
    return ctx;
}
void lith_ios_overlay(BOOL overlay) {
    LithCtx *c = bound();
    if (!c || c.overlay == overlay) return;
    c.overlay = overlay;
    if (c.visible) LDPConfigure(c.layer, YES, overlay);
}

@implementation LithCtx
- (BOOL)gestureRecognizerShouldBegin:(UIGestureRecognizer *)gesture {
    if (!_session || self.stopped) return NO;
    LITH_SESSION_SCOPE(_session);
    return lith_back(0, 0, false);
}
- (void)backPan:(UIScreenEdgePanGestureRecognizer *)pan {
    if (!_session || self.stopped) return;
    LITH_SESSION_SCOPE(_session);
    CGFloat width = MAX(1, CGRectGetWidth(pan.view.bounds));
    CGFloat dx = [pan translationInView:pan.view].x;
    switch (pan.state) {
        case UIGestureRecognizerStateBegan: lith_back(1, 0, false); break;
        case UIGestureRecognizerStateChanged: lith_back(2, dx / width, false); break;
        case UIGestureRecognizerStateEnded: {
            CGFloat projected = dx + [pan velocityInView:pan.view].x * 0.15;
            lith_back(projected >= width * 0.5 ? 4 : 3, 0, false);
            break;
        }
        case UIGestureRecognizerStateCancelled:
        case UIGestureRecognizerStateFailed: lith_back(3, 0, false); break;
        default: break;
    }
}
- (void)publishMetrics {
    if (!_session || self.stopped) return;
    UIView *v = (UIView *)self.layer.delegate;
    if (![v isKindOfClass:UIView.class]) v = nil;
    UITraitCollection *traits = v.traitCollection;
    UIEdgeInsets safe = v.safeAreaInsets;
    CGSize size = self.layer.bounds.size;
    CGFloat textScale = [UIFontMetrics.defaultMetrics scaledValueForValue:100 compatibleWithTraitCollection:traits] / 100;
    // UIKit moves model geometry to the target immediately for an animated
    // transition. Preserve its curve then. A changed, nonanimated guide
    // sample (interactive dismissal) supersedes the prediction.
    CGRect guide = CGRectZero;
    BOOL sample = NO;
    if (v && v.window.isKeyWindow && !v.keyboardLayoutGuide.usesBottomSafeArea) {
        guide = v.keyboardLayoutGuide.layoutFrame;
        guide = CGRectOffset(guide, -v.bounds.origin.x, -v.bounds.origin.y);
        sample = !CGRectEqualToRect(guide, _observedKeyboard) && UIView.inheritedAnimationDuration == 0;
        _observedKeyboard = guide;
    }
    BOOL fine = traits.userInterfaceIdiom == UIUserInterfaceIdiomMac || GCMouse.mice.count > 0;
    lith_metrics_view(_session, (LithViewMetrics){
        .width=size.width, .height=size.height, .scale=self.scale, .fps=self.fps,
        .safe={safe.top, safe.right, safe.bottom, safe.left}, .textScale=textScale,
        .dark=traits.userInterfaceStyle == UIUserInterfaceStyleDark,
        .highContrast=traits.accessibilityContrast == UIAccessibilityContrastHigh,
        .reduceMotion=UIAccessibilityIsReduceMotionEnabled(), .foreground=self.visible,
        .keyboardGuide={guide.origin.x, guide.origin.y, guide.size.width, guide.size.height},
        .sampleGuide=sample, .primaryPointer=fine ? 0 : 1, .canHover=fine
    });
}
- (void)mouseChanged:(NSNotification *)note {
    // Re-read after GameController updates its device list, on the sole publisher.
    dispatch_async(dispatch_get_main_queue(), ^{ [self publishMetrics]; });
}
- (void)motionChanged:(NSNotification *)note { [self publishMetrics]; }
- (void)tick:(CADisplayLink *)sender {
    [_wake lock];
    self.tick++;
    [_wake signal];
    [_wake unlock];
}
- (void)activate:(BOOL)visible {
    BOOL changed = self.visible != visible;
    self.visible = visible;
    [self publishMetrics];
    if (!_session || self.stopped) return;
    LITH_SESSION_SCOPE(_session);
    if (visible) {
        LDPConfigure(self.layer, YES, self.overlay);
        if (!_link) {
            _link = [CADisplayLink displayLinkWithTarget:self selector:@selector(tick:)];
            [_link addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
        }
        float maximum = self.fps;
        _link.preferredFrameRateRange = CAFrameRateRangeMake(fmin(maximum, maximum >= 120 ? 80 : 60), maximum, maximum);
        _link.paused = NO;
    } else {
        lith_back(3, 0, false);
        LDPResign(self.layer);
        _link.paused = YES;
        id view = self.layer.delegate;
        if ([view isKindOfClass:LithIOSView.class]) [view cancelContacts];
    }
    [_wake lock];
    if (changed) self.lastWake = 0;
    [_wake broadcast];
    [_wake unlock];
}
- (void)disconnect {
    if (self.stopped) return;
    [self activate:NO];
    self.stopped = YES;
    [_link invalidate];
    self.link = nil;
    [pending() removeObjectIdenticalTo:self];
    if (appHost().endpoint && self.sceneID) lith_scene_event(appHost().endpoint, -(double)self.sceneID);
    CAMetalLayer *layer = self.layer;
    if (_session) {
        LITH_SESSION_SCOPE(_session);
        [NSNotificationCenter.defaultCenter removeObserver:self];
        LDPInvalidate(layer);
        [LithRoot(layer) detach];
        LithEffectsDetach(layer);
        lith_ios_ax_detach((UIView *)layer.delegate);
        lith_ios_uninstall_input();
        lith_session_close(_session);
    }
    objc_setAssociatedObject(layer, &mountKey, nil, OBJC_ASSOCIATION_ASSIGN);
    self.layer = nil;
    [_wake lock];
    [_wake broadcast];
    [_wake unlock];
}
- (void)resign:(NSNotification *)note { [self activate:NO]; }
- (void)background:(NSNotification *)note {
    [self activate:NO];
    if (_session && !self.stopped) LDPBackground(self.layer);
}
- (void)resume:(NSNotification *)note { [self activate:YES]; }
- (void)dealloc { lith_session_release(_session); }
@end

static void update(LithCtx *c, double scale, double fps, BOOL visible) {
    const char *limit = getenv("LITH_UI_MAX_FPS");
    double cap = limit ? atof(limit) : 120;
    c.fps = fmin(fmin(cap >= 1 ? cap : 120, 120), fps >= 1 ? fps : 60);
    c.scale = scale > 0 && isfinite(scale) ? scale : 1;
    c.layer.contentsScale = c.scale;
    [c activate:visible];
}

UIView *lith_ios_surface_root(CGRect frame) {
    if (!NSThread.isMainThread) return nil;
    return [[LithSurfaceRootView alloc] initWithCanvas:[[LithIOSView alloc] initWithFrame:frame]];
}
CAMetalLayer *lith_ios_surface_layer(UIView *root) {
    if (!NSThread.isMainThread || ![root isKindOfClass:LithSurfaceRootView.class]) return nil;
    return (CAMetalLayer *)((LithSurfaceRootView *)root).canvas.layer;
}
void lith_ios_register_view(void *layer, double scale, double fps, int visible) {
    if (!NSThread.isMainThread) return;
    if (!layer) { [(bound() ?: (lith_session_unbound() && pending().count == 1 ? pending().firstObject : nil)) disconnect]; return; }
    CAMetalLayer *target = (__bridge CAMetalLayer *)layer;
    if (!objc_getAssociatedObject(target, &mountKey)) {
        LithCtx *c = mount(target);
        NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
        [nc addObserver:c selector:@selector(resign:) name:UIApplicationWillResignActiveNotification object:nil];
        [nc addObserver:c selector:@selector(background:) name:UIApplicationDidEnterBackgroundNotification object:nil];
        [nc addObserver:c selector:@selector(resume:) name:UIApplicationDidBecomeActiveNotification object:nil];
    }
    update(mount(target), scale, fps, visible);
}
void lith_ios_update_view(double scale, double fps, int visible) {
    if (NSThread.isMainThread) update(bound() ?: (lith_session_unbound() && pending().count == 1 ? pending().firstObject : nil), scale, fps, visible);
}
// An embedding host may address a specific scene without retaining a Rust
// pointer. Nested callbacks restore the previous surface on return.
int lith_ios_with_view(void *layer, void (*perform)(void *), void *payload) {
    if (!NSThread.isMainThread || !layer || !perform) return 0;
    LithCtx *c = objc_getAssociatedObject((__bridge id)layer, &mountKey);
    if (!c.session || c.stopped) return 0;
    LITH_SESSION_SCOPE(c.session);
    perform(payload);
    return 1;
}
int lith_ios_platform_view(void *layer, uint64_t node, void *view) {
    if (!NSThread.isMainThread || !layer) return 0;
    LithCtx *c = objc_getAssociatedObject((__bridge id)layer, &mountKey);
    if (!c.session || c.stopped) return 0;
    LITH_SESSION_SCOPE(c.session);
    if (![LithRoot(c.layer) bind:(__bridge UIView *)view node:node]) return 0;
    if (c.visible) LDPConfigure(c.layer, YES, c.overlay);
    return 1;
}
extern bool lith_slot_external(uint64_t node, uint32_t slot);
int lith_ios_external_texture(void *layer, uint64_t node, uint32_t slot) {
    if (!NSThread.isMainThread || !layer) return 0;
    LithCtx *c = objc_getAssociatedObject((__bridge id)layer, &mountKey);
    if (!c.session || c.stopped) return 0;
    LITH_SESSION_SCOPE(c.session);
    return lith_slot_external(node, slot);
}
void lith_ios_push_pointer(int kind, double x, double y, int id) {
    if (!NSThread.isMainThread) return;
    LithCtx *c = bound();
    if (!c.session || c.stopped) return;
    LITH_SESSION_SCOPE(c.session);
    if ((kind >= IN_MOVE && kind <= IN_UP) || kind == IN_CANCEL) lith_platform_input(kind, (uint32_t)id, 0, x, y);
}
void lith_ios_push_scroll(double dx, double dy) {
    if (!NSThread.isMainThread) return;
    LithCtx *c = bound();
    if (!c.session || c.stopped) return;
    LITH_SESSION_SCOPE(c.session);
    lith_platform_input(IN_WHEEL, 0, 0, dx, dy);
}
void lith_ios_push_key(uint32_t key, int down, uint32_t mods) {
    if (!NSThread.isMainThread) return;
    LithCtx *c = bound();
    if (!c.session || c.stopped) return;
    LITH_SESSION_SCOPE(c.session);
    if (key) lith_platform_input(down ? IN_KEYDOWN : IN_KEYUP, key, mods, 0, 0);
}
void *lith_mac_open(int w, int h, uint32_t clear, int *error) {
    void *session = lith_session_current();
    __block LithCtx *c;
    void (^open)(void) = ^{
        LITH_SESSION_SCOPE(session);
        uint64_t requested = lith_scene_id(session);
        LithCtx *next = nil;
        for (LithCtx *candidate in pending()) {
            if (!requested || candidate.sceneID == requested) { next = candidate; break; }
        }
        if (!next) { *error = LITH_OPEN_ERR_NO_METAL_LAYER; return; }
        id<MTLDevice> device = MTLCreateSystemDefaultDevice();
        if (!device) { *error = LITH_OPEN_ERR_NO_METAL; return; }
        [pending() removeObjectIdenticalTo:next];
        c = next;
        c.session = session;
        CAMetalLayer *layer = c.layer;
        for (NSString *name in @[GCMouseDidConnectNotification, GCMouseDidDisconnectNotification])
            [NSNotificationCenter.defaultCenter addObserver:c selector:@selector(mouseChanged:) name:name object:nil];
        [NSNotificationCenter.defaultCenter addObserver:c selector:@selector(motionChanged:)
            name:UIAccessibilityReduceMotionStatusDidChangeNotification object:nil];
        layer.contentsGravity = kCAGravityTopLeft;
        layer.device = device;
        layer.framebufferOnly = NO;
        layer.allowsNextDrawableTimeout = YES;
        layer.drawableSize = CGSizeMake(round(w*c.scale), round(h*c.scale));
        LDPConfigure(layer, c.visible, NO);
        LithEffectsAttach(layer, layer.delegate);
        LDPClear(layer, clear);
        lith_ios_install_input(session, c, (UIView *)layer.delegate);
        UIScreenEdgePanGestureRecognizer *back = [[UIScreenEdgePanGestureRecognizer alloc]
            initWithTarget:c action:@selector(backPan:)];
        back.edges = UIRectEdgeLeft;
        back.delegate = c;
        [(UIView *)layer.delegate addGestureRecognizer:back];
        lith_ios_ax_attach((UIView *)layer.delegate);
        [c activate:c.visible];
    };
    if (NSThread.isMainThread) open(); else dispatch_sync(dispatch_get_main_queue(), open);
    if (!c) lith_session_release(session);
    return (__bridge_retained void *)c;
}
void lith_mac_close(void *handle) {
    LithCtx *c = CFBridgingRelease(handle);
    dispatch_async(dispatch_get_main_queue(), ^{ [c disconnect]; });
}
void *lith_mac_layer(void *p) { return (__bridge_retained void *)((__bridge LithCtx *)p).layer; }
int lith_mac_visible(void *p) { return ((__bridge LithCtx *)p).visible; }
double lith_mac_scale(void *p) { return ((__bridge LithCtx *)p).scale; }
double lith_mac_fps(void *p) { return ((__bridge LithCtx *)p).fps; }

uint64_t lith_mac_vsync_wake_seq(void *p) {
    (void)p;
    return 0;
}
// -1: UIKit's display link cannot pause here (R4: the compositor keeps waiting on it, no extra frames).
int lith_mac_try_pause_vsync(void *p, uint64_t expected_seq) {
    (void)p; (void)expected_seq;
    return -1;
}
void lith_mac_wake_vsync(void *p) {
    if (!p) return;
    LithCtx *c = (__bridge LithCtx *)p;
    [c.wake lock];
    c.tick++;
    [c.wake signal];
    [c.wake unlock];
}
double lith_mac_wait_vsync(void *p, int64_t limit_ns, int *expired) {
    (void)limit_ns; (void)expired;
    @autoreleasepool {
        LithCtx *c = (__bridge LithCtx *)p;
        [c.wake lock];
        if (!c.stopped && c.tick == c.seen) [c.wake waitUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
        c.seen = c.tick;
        uint64_t now = clock_gettime_nsec_np(CLOCK_MONOTONIC);
        double dt = c.lastWake ? (now - c.lastWake) * 1e-6 : 1000.0 / c.fps;
        c.lastWake = c.visible ? now : 0;
        [c.wake unlock];
        return dt;
    }
}

// Main retains live touches only. A retired generation cannot alias a
// later touch, even when UIKit immediately reuses an object's address.
@implementation LithIOSView {
    UITouch *_contacts[16];
    LithPointerSample _last[16];
    uint32_t _press;
}
+ (Class)layerClass { return CAMetalLayer.class; }
- (instancetype)initWithFrame:(CGRect)frame {
    if ((self = [super initWithFrame:frame])) {
        [self registerForTraitChanges:@[UITraitUserInterfaceStyle.class, UITraitAccessibilityContrast.class,
            UITraitPreferredContentSizeCategory.class, UITraitDisplayScale.class] withAction:@selector(environmentChanged)];
        self.multipleTouchEnabled = YES;
        [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(windowResigned:)
            name:UIWindowDidResignKeyNotification object:nil];
        self.keyboardLayoutGuide.usesBottomSafeArea = NO;
        self.keyboardLayoutGuide.followsUndockedKeyboard = YES;
    }
    return self;
}
- (void)environmentChanged {
    LithCtx *ctx = objc_getAssociatedObject(self.layer, &mountKey);
    if (!ctx || ctx.stopped) return;
    UIScreen *screen = self.window.windowScene.screen;
    if (screen && screen.scale != ctx.scale) update(ctx, screen.scale, screen.maximumFramesPerSecond, ctx.visible);
    else [ctx publishMetrics];
}
- (void)safeAreaInsetsDidChange {
    [super safeAreaInsetsDidChange];
    [self environmentChanged];
}
- (void)layoutSubviews {
    [super layoutSubviews];
    [self environmentChanged];
}
- (void)cancelContacts {
    LithCtx *ctx = objc_getAssociatedObject(self.layer, &mountKey);
    if (!ctx.session) return;
    LITH_SESSION_SCOPE(ctx.session);
    for (unsigned i = 0; i < 16; ++i) {
        if (!_contacts[i]) continue;
        _last[i].phase = IN_CANCEL;
        _last[i].buttons = 0;
        lith_platform_pointer(_last[i]);
        _contacts[i] = nil;
    }
}
- (void)windowResigned:(NSNotification *)note {
    if (self.window == note.object) [self cancelContacts];
}
- (void)willMoveToWindow:(UIWindow *)window {
    if (self.window && self.window != window) [self cancelContacts];
    [super willMoveToWindow:window];
}
- (BOOL)resignFirstResponder {
    BOOL resigned = [super resignFirstResponder];
    if (resigned) [self cancelContacts];
    return resigned;
}
- (int)slotForTouch:(UITouch *)touch begin:(BOOL)begin {
    int available = -1;
    BOOL primary = YES;
    for (int i = 0; i < 16; ++i) {
        if (_contacts[i] == touch) return begin ? -1 : i;
        if (_contacts[i]) primary = NO;
        else if (available < 0 && (_last[i].pointer_id >> 4) < 0x0fffffff) available = i;
    }
    if (!begin) return -1; // unknown or rejected until its next Begin
    if (available < 0) {
        NSLog(@"LithIOSView rejected contact: touch slots exhausted");
        return -1;
    }
    int i = available;
    uint32_t generation = (_last[i].pointer_id >> 4) + 1;
    _contacts[i] = touch;
    if (++_press == 0) ++_press;
    _last[i] = (LithPointerSample){
        .pointer_id = (generation << 4) | i, .press_seq = _press,
        .device = touch.type == UITouchTypeDirect ? LithDirect :
            touch.type == UITouchTypePencil ? LithStylus : LithIndirect,
        .flags = primary ? LithPrimary : 0,
    };
    return i;
}
- (void)sample:(UITouch *)touch slot:(int)i kind:(uint16_t)kind modifiers:(uint32_t)mods {
    LithPointerSample *p = &_last[i];
    uint64_t ns = (uint64_t)(touch.timestamp * 1e9);
    if (kind == IN_MOVE && ns <= p->timestamp_ns) return;
    CGPoint q = [touch locationInView:self];
    p->timestamp_ns = MAX(ns, p->timestamp_ns);
    p->x_pt = q.x;
    p->y_pt = q.y;
    p->pressure = touch.maximumPossibleForce > 0 ? touch.force / touch.maximumPossibleForce : 0;
    p->radius_pt = touch.majorRadius;
    p->buttons = kind == IN_DOWN || kind == IN_MOVE;
    p->modifiers = mods;
    p->phase = kind;
    lith_platform_pointer(*p);
}
- (void)deliver:(NSSet<UITouch *> *)touches event:(UIEvent *)event kind:(uint16_t)kind {
    LithCtx *c = objc_getAssociatedObject(self.layer, &mountKey);
    if (!c.session || !c.visible || c.stopped) return;
    LITH_SESSION_SCOPE(c.session);
    UIKeyModifierFlags flags = event.modifierFlags;
    uint32_t mods = (flags & UIKeyModifierShift ? LITH_MOD_SHIFT : 0)
                  | (flags & UIKeyModifierControl ? LITH_MOD_CTRL : 0)
                  | (flags & UIKeyModifierAlternate ? LITH_MOD_ALT : 0)
                  | (flags & UIKeyModifierCommand ? LITH_MOD_META : 0);
    for (UITouch *touch in touches) {
        int i = [self slotForTouch:touch begin:kind == IN_DOWN];
        if (i < 0) continue;
        if (kind == IN_MOVE || kind == IN_UP) {
            for (UITouch *point in [event coalescedTouchesForTouch:touch]) {
                if (point.timestamp < touch.timestamp)
                    [self sample:point slot:i kind:IN_MOVE modifiers:mods];
            }
        }
        [self sample:touch slot:i kind:kind modifiers:mods];
        if (kind == IN_UP || kind == IN_CANCEL) _contacts[i] = nil;
    }
}
- (void)touchesBegan:(NSSet *)s withEvent:(UIEvent *)e { [self deliver:s event:e kind:IN_DOWN]; }
- (void)touchesMoved:(NSSet *)s withEvent:(UIEvent *)e { [self deliver:s event:e kind:IN_MOVE]; }
- (void)touchesEnded:(NSSet *)s withEvent:(UIEvent *)e { [self deliver:s event:e kind:IN_UP]; }
- (void)touchesCancelled:(NSSet *)s withEvent:(UIEvent *)e { [self deliver:s event:e kind:IN_CANCEL]; }
@end

typedef int (*Entry)(int, const char *const *);
static struct { int argc; const char *const *argv; Entry entry; } launch;
static void *run(void *unused) {
    (void)unused;
    pthread_setname_np("lith-ui");
    @autoreleasepool {
        int status = launch.entry(launch.argc, launch.argv);
        if (status) NSLog(@"Lith isolate returned %d", status);
    }
    return NULL;
}
static void startWorker(void) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        pthread_attr_t attr;
        pthread_t thread;
        if (pthread_attr_init(&attr)) return;
        int rc = pthread_attr_setstacksize(&attr, 8 * 1024 * 1024);
        if (!rc) rc = pthread_create(&thread, &attr, run, NULL);
        if (!rc) pthread_detach(thread); else NSLog(@"Lith worker failed: %d", rc);
        pthread_attr_destroy(&attr);
    });
}
@interface LithSceneController : UIViewController
@property UIStatusBarStyle style;
@end
@implementation LithSceneController
- (void)pressesBegan:(NSSet<UIPress *> *)presses withEvent:(UIPressesEvent *)event {
    NSMutableSet *rest = presses.mutableCopy;
    LithCtx *ctx = objc_getAssociatedObject(lith_ios_surface_layer(self.view), &mountKey);
    if (ctx.session && !ctx.stopped) {
        LITH_SESSION_SCOPE(ctx.session);
        for (UIPress *press in presses) {
            UIKey *key = press.key;
            BOOL shift = (key.modifierFlags & UIKeyModifierShift) != 0;
            uint32_t code = key.keyCode == UIKeyboardHIDUsageKeyboardApplication ? K_MENU :
                (shift && key.keyCode == UIKeyboardHIDUsageKeyboardF10 ? K_F1 + 9 : 0);
            if (!code) continue;
            lith_platform_input(IN_KEYDOWN, code, shift, 0, 0);
            lith_platform_input(IN_KEYUP, code, shift, 0, 0);
            [rest removeObject:press];
        }
    }
    if (rest.count) [super pressesBegan:rest withEvent:event];
}
- (UIStatusBarStyle)preferredStatusBarStyle { return self.style; }
- (void)lithStatus:(uint32_t)value {
    self.style = value;
    [self setNeedsStatusBarAppearanceUpdate];
}
@end

@interface LithSceneDelegate : UIResponder <UIWindowSceneDelegate>
@property(strong, nonatomic) UIWindow *window;
@property(strong) LithCtx *surface;
@end
@implementation LithSceneDelegate
- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session options:(UISceneConnectionOptions *)options {
    UIWindowScene *ui = (UIWindowScene *)scene;
    self.window = [[UIWindow alloc] initWithWindowScene:ui];
    UIViewController *vc = [LithSceneController new];
    vc.view = lith_ios_surface_root(self.window.bounds);
    self.window.rootViewController = vc;
    self.surface = mount(lith_ios_surface_layer(vc.view));
    update(self.surface, ui.screen.scale, ui.screen.maximumFramesPerSecond, NO);
    [self.window makeKeyAndVisible];
    [vc.view layoutIfNeeded];
    startWorker();
}
- (void)sceneDidBecomeActive:(UIScene *)scene {
    UIScreen *screen = self.window.windowScene.screen;
    update(self.surface, screen.scale, screen.maximumFramesPerSecond, YES);
}
- (void)windowScene:(UIWindowScene *)scene didUpdateCoordinateSpace:(id<UICoordinateSpace>)previous
       interfaceOrientation:(UIInterfaceOrientation)orientation traitCollection:(UITraitCollection *)traits {
    update(self.surface, scene.screen.scale, scene.screen.maximumFramesPerSecond, self.surface.visible);
}
- (void)sceneWillResignActive:(UIScene *)scene { [self.surface activate:NO]; }
- (void)sceneDidEnterBackground:(UIScene *)scene {
    [self.surface background:nil];
}
- (void)sceneDidDisconnect:(UIScene *)scene { [self.surface disconnect]; self.surface = nil; }
@end

bool lith_ios_watch_scenes(void *endpoint) {
    __block bool accepted = false;
    void (^install)(void) = ^{
        LithAppDelegate *host = appHost();
        if (!host || host.endpoint) return;
        host.endpoint = endpoint;
        accepted = true;
        for (LithCtx *ctx in pending()) lith_scene_event(endpoint, ctx.sceneID);
    };
    if (NSThread.isMainThread) install(); else dispatch_sync(dispatch_get_main_queue(), install);
    return accepted;
}
@implementation LithAppDelegate
- (void)dealloc { lith_session_release(_endpoint); }
- (UISceneConfiguration *)application:(UIApplication *)app configurationForConnectingSceneSession:(UISceneSession *)session options:(UISceneConnectionOptions *)options {
    UISceneConfiguration *cfg = [[UISceneConfiguration alloc] initWithName:nil sessionRole:session.role];
    cfg.delegateClass = LithSceneDelegate.class;
    return cfg;
}
@end

void lith_darwin_register_ios_classes(void) {
    (void)[LithAppDelegate class];
    (void)[LithSceneDelegate class];
    (void)[LithIOSView class];
    (void)lith_ios_edit_class();
}
int lith_darwin_main(int argc, const char *const *argv, Entry entry) {
    if (!NSThread.isMainThread || !entry) return 1;
    launch.argc = argc;
    launch.argv = argv;
    launch.entry = entry;
    @autoreleasepool {
        lith_darwin_register_ios_classes();
        return UIApplicationMain(argc, (char **)argv, nil, NSStringFromClass(LithAppDelegate.class));
    }
}
