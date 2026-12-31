#import "os_tester_macos.h"
#import <AppKit/AppKit.h>
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>
#import <mach/mach_time.h>
#import <os/lock.h>
#import <sys/resource.h>
#import <unistd.h>

static uint64_t nanos(uint64_t ticks) {
  static mach_timebase_info_data_t tb;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ mach_timebase_info(&tb); });
  return (uint64_t)(((__uint128_t)ticks * tb.numer) / tb.denom);
}

uint64_t tester_now_ns(void) { return nanos(mach_absolute_time()); }

uint64_t tester_process_cpu_ns(void) {
  struct rusage r;
  if (getrusage(RUSAGE_SELF, &r)) return 0;
  return (r.ru_utime.tv_sec + r.ru_stime.tv_sec) * 1000000000ull +
         (r.ru_utime.tv_usec + r.ru_stime.tv_usec) * 1000ull;
}

// Only POD copies under the lock. Never hold it across AppKit or Metal calls.
enum { Capacity = 4096 };
typedef struct { uint64_t click, discrete, trackpad, magnify, key, key_up; } Counts;
typedef struct { uint64_t attempts, acquired, presented, dropped, overflow; } Gpu;
static os_unfair_lock lock = OS_UNFAIR_LOCK_INIT;
static Counts counts;
static Gpu gpu;
static uint64_t resetAt;
static struct { TesterEvent slots[Capacity]; uint64_t written; } events;
static struct { TesterFrame slots[Capacity]; uint64_t written; } frames;

#define DRAIN(name, type, ring) \
size_t name(type *out, size_t capacity, uint64_t *lost) { \
  os_unfair_lock_lock(&lock); \
  size_t n = MIN(ring.written, MIN(capacity, Capacity)), start = (ring.written - n) % Capacity; \
  size_t first = MIN(n, Capacity - start); \
  memcpy(out, ring.slots + start, first * sizeof(type)); \
  memcpy(out + first, ring.slots, (n - first) * sizeof(type)); \
  *lost = ring.written - n; \
  ring.written = 0; \
  os_unfair_lock_unlock(&lock); \
  return n; \
}
DRAIN(tester_events, TesterEvent, events)
DRAIN(tester_frames, TesterFrame, frames)

void tester_reset(void) {
  os_unfair_lock_lock(&lock);
  resetAt = tester_now_ns();
  counts = (Counts){0};
  gpu = (Gpu){0};
  events.written = frames.written = 0;
  os_unfair_lock_unlock(&lock);
}
Counts tester_counts(void) {
  os_unfair_lock_lock(&lock);
  Counts result = counts;
  os_unfair_lock_unlock(&lock);
  return result;
}
Gpu tester_gpu(void) {
  os_unfair_lock_lock(&lock);
  Gpu result = gpu;
  os_unfair_lock_unlock(&lock);
  return result;
}

// What a missing frame is explained by. Texts end with a zero.
typedef struct { uint64_t ticks, completed, failed; char device[64], error[192]; } Facts;
static Facts facts;
void tester_tick(void) {
  os_unfair_lock_lock(&lock);
  facts.ticks++;
  os_unfair_lock_unlock(&lock);
}
void tester_completed(id<MTLCommandBuffer> command) {
  NSString *device = command.device.name, *error = command.error.localizedDescription;
  os_unfair_lock_lock(&lock);
  if (command.status == MTLCommandBufferStatusCompleted) facts.completed++;
  else facts.failed++;
  if (device) strlcpy(facts.device, device.UTF8String, sizeof facts.device);
  if (error) strlcpy(facts.error, error.UTF8String, sizeof facts.error);
  os_unfair_lock_unlock(&lock);
}
void tester_facts(Facts *out) {
  os_unfair_lock_lock(&lock);
  *out = facts;
  os_unfair_lock_unlock(&lock);
}

extern uint64_t tester_session(void);
static _Thread_local TesterEvent current;

TesterEvent tester_enter(NSEvent *e, uint32_t kind, uint32_t mods) {
  uint64_t recv = tester_now_ns();
  double t = e.timestamp * 1e9;
  uint64_t birth = isfinite(t) && t > 0 && t <= recv && recv - t < 60e9 ? llround(t) : recv;
  TesterEvent previous = current;
  current = (TesterEvent){tester_session(), 0, kind, kind == 6 ? (uint32_t)e.phase : 0, mods, birth, recv};
  NSEventType type = e.type;
  os_unfair_lock_lock(&lock);
  switch (kind) {
    case 2: if (type == NSEventTypeLeftMouseUp || type == NSEventTypeRightMouseUp ||
                type == NSEventTypeOtherMouseUp) counts.click++;
            break;
    case 4: counts.discrete++; break;
    case 5: counts.trackpad++; break;
    case 6: counts.magnify++; break;
    case 7: if (type == NSEventTypeKeyDown) counts.key++;
            else if (type == NSEventTypeKeyUp) counts.key_up++;
            break;
  }
  os_unfair_lock_unlock(&lock);
  return previous;
}

static void record_event(TesterEvent event) {
  os_unfair_lock_lock(&lock);
  if (event.recv >= resetAt) {
    events.slots[events.written++ % Capacity] = event;
  }
  os_unfair_lock_unlock(&lock);
}

void tester_input(uint64_t session, uint64_t seq, uint32_t phase) {
  if (!current.kind || current.session != session) return;
  current.seq = seq;
  if (current.kind == 4 || current.kind == 5) current.phase = phase;
  record_event(current);
}

void tester_leave(TesterEvent *previous) {
  // Zero marks an OS callback that produced no routed input (e.g. pinch boundaries).
  if (!current.seq) record_event(current);
  current = *previous;
}

// Acquisition and LDPSubmit run on the same encoder thread. Copy into the
// presentation packet before handoff so callbacks may arrive out of order.
static _Thread_local TesterFrame acquiring;
void tester_drawable_begin(void) {
  os_unfair_lock_lock(&lock);
  gpu.attempts++;
  acquiring = (TesterFrame){.start = tester_now_ns()};
  os_unfair_lock_unlock(&lock);
}
void tester_drawable_end(bool acquired) {
  acquiring.end = tester_now_ns();
  os_unfair_lock_lock(&lock);
  if (acquired && acquiring.start >= resetAt) gpu.acquired++;
  os_unfair_lock_unlock(&lock);
}
TesterFrame tester_frame(uint32_t id, uint64_t ticket) {
  acquiring.id = id;
  acquiring.ticket = ticket;
  return acquiring;
}
// The handler must not retain the packet (which owns its drawable).
static struct { uint64_t token, submit; } submissions[Capacity];
static uint64_t nextToken;
uint64_t tester_reserve(void) {
  os_unfair_lock_lock(&lock);
  uint64_t token = ++nextToken;
  os_unfair_lock_unlock(&lock);
  return token;
}
void tester_submit(uint64_t token) {
  os_unfair_lock_lock(&lock);
  submissions[token % Capacity].token = token;
  submissions[token % Capacity].submit = tester_now_ns();
  os_unfair_lock_unlock(&lock);
}
void tester_presented(TesterFrame frame, uint64_t token, double seconds) {
  frame.dropped = !(seconds > 0);
  frame.presented = frame.dropped ? 0 : llround(seconds * 1e9);
  os_unfair_lock_lock(&lock);
  if (frame.start >= resetAt) {
    if (frame.dropped) gpu.dropped++;
    else gpu.presented++;
    if (submissions[token % Capacity].token == token) frame.submit = submissions[token % Capacity].submit;
    else gpu.overflow++;
    frames.slots[frames.written++ % Capacity] = frame;
  }
  os_unfair_lock_unlock(&lock);
}

#if defined(LITH_LAPIS_PLATFORM)
// Main-only weak references. A cover belongs to a specific mounted view.
static NSMapTable<NSNumber *, NSView *> *views;
static _Atomic bool hasWindows;
bool tester_has_windows(void) { return hasWindows; }
static NSMapTable<NSView *, NSWindow *> *covers;
void tester_open(NSView *view) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    views = [NSMapTable strongToWeakObjectsMapTable];
    covers = [NSMapTable weakToStrongObjectsMapTable];
    [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskMagnify handler:^NSEvent *(NSEvent *ev) {
      if (!NSApp.isActive && ev.window != nil) {
        [ev.window sendEvent:ev];
        return nil;
      }
      return ev;
    }];
  });
  NSWindow *win = view.window;
  if (win != nil) {
    win.collectionBehavior |= NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
    win.level = NSFloatingWindowLevel;
    [win orderFrontRegardless];
  }
  [views setObject:view forKey:@(tester_session())];
  hasWindows = true;
}
static void uncover(NSView *view) {
  [[covers objectForKey:view] orderOut:nil];
  [covers removeObjectForKey:view];
}
void tester_close(NSView *view) {
  uncover(view);
  NSNumber *key = @(tester_session());
  if ([views objectForKey:key] == view) [views removeObjectForKey:key];
  hasWindows = views.count != 0;
}
typedef struct {
  uint32_t pid, number;
  double x, y, w, h, screenH, scale;
  bool visible;
  uint32_t fps;
} WindowInfo;
static bool visible(NSWindow *win) {
  return (win.occlusionState & NSWindowOcclusionStateVisible) != 0;
}
bool tester_window(uint64_t session, WindowInfo *out) {
  NSView *view = [views objectForKey:@(session)];
  NSWindow *win = view.window;
  if (!win) return false;
  NSRect r = [win convertRectToScreen:[view convertRect:view.bounds toView:nil]];
  double h = NSScreen.screens.firstObject.frame.size.height;
  *out = (WindowInfo){getpid(), (uint32_t)win.windowNumber, NSMinX(r), h - NSMaxY(r),
                      NSWidth(r), NSHeight(r), h, win.backingScaleFactor, visible(win), tester_target_fps(view)};
  return true;
}
int tester_occlude(uint64_t session, bool occluded) {
  NSView *view = [views objectForKey:@(session)];
  NSWindow *win = view.window;
  if (!win) return -1;
  if (occluded) {
    NSWindow *cover = [covers objectForKey:view];
    if (!cover) {
      cover = [[NSWindow alloc] initWithContentRect:win.frame styleMask:NSWindowStyleMaskBorderless
                                           backing:NSBackingStoreBuffered defer:NO];
      cover.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
      cover.releasedWhenClosed = NO;
      cover.opaque = YES;
      cover.backgroundColor = NSColor.blackColor;
      cover.hasShadow = NO;
      cover.animationBehavior = NSWindowAnimationBehaviorNone;
      [covers setObject:cover forKey:view];
    }
    cover.level = win.level;
    [cover setFrame:win.frame display:YES];
    [cover orderWindow:NSWindowAbove relativeTo:win.windowNumber];
  } else uncover(view);
  uint64_t deadline = tester_now_ns() + 1000000000;
  while (visible(win) == occluded && tester_now_ns() < deadline) {
    @autoreleasepool { CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.005, true); }
  }
  return visible(win) != occluded;
}
#endif

bool tester_preflight(void) { return CGPreflightPostEventAccess(); }
// A plain window and layer, nothing of the renderer: what the machine itself can do. On the main thread; it closes with the process.
static struct { NSWindow *win; CAMetalLayer *layer; id<MTLCommandQueue> queue; } plain;
static id<MTLCommandBuffer> plain_draw(MTLClearColor color, MTLDrawablePresentedHandler presented) {
  id<CAMetalDrawable> drawable = [plain.layer nextDrawable];
  if (!drawable) return nil;
  MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
  pass.colorAttachments[0].texture = drawable.texture;
  pass.colorAttachments[0].loadAction = MTLLoadActionClear;
  pass.colorAttachments[0].storeAction = MTLStoreActionStore;
  pass.colorAttachments[0].clearColor = color;
  id<MTLCommandBuffer> cb = [plain.queue commandBuffer];
  [[cb renderCommandEncoderWithDescriptor:pass] endEncoding];
  if (presented) [drawable addPresentedHandler:presented];
  [cb presentDrawable:drawable];
  [cb commit];
  return cb;
}
// Whether Metal gives a time to a drawable that was shown. 1: to one. 0: to none, and Metal said so. -1: no answer within five seconds.
int tester_presents(void) {
  enum { Frames = 10 };
  @autoreleasepool {
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    plain.queue = [device newCommandQueue];
    if (!plain.queue) return -1;
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    NSWindow *win = [[NSWindow alloc] initWithContentRect:NSMakeRect(40, 40, 64, 64) styleMask:NSWindowStyleMaskBorderless
                                                  backing:NSBackingStoreBuffered defer:NO];
    win.releasedWhenClosed = NO;
    win.level = NSFloatingWindowLevel;
    CAMetalLayer *layer = [CAMetalLayer layer];
    layer.device = device;
    layer.drawableSize = CGSizeMake(64, 64);
    win.contentView.layer = plain.layer = layer;
    win.contentView.wantsLayer = YES;
    [win orderFrontRegardless];
    plain.win = win;
    __block int shown = 0, reported = 0;
    int sent = 0, seen = 0, answers = 0;
    uint64_t deadline = tester_now_ns() + 5000000000;
    while (!seen && answers < Frames && tester_now_ns() < deadline) {
      @autoreleasepool {
        if (sent < Frames && plain_draw(MTLClearColorMake(sent % 2, 0, 0, 1), ^(id<MTLDrawable> frame) {
              os_unfair_lock_lock(&lock);
              ++reported;
              if (frame.presentedTime > 0) ++shown;
              os_unfair_lock_unlock(&lock);
            })) ++sent;
        CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.02, false);
      }
      os_unfair_lock_lock(&lock);
      seen = shown;
      answers = reported;
      os_unfair_lock_unlock(&lock);
    }
    return seen ? 1 : answers ? 0 : -1;
  }
}
// Fills the plain window with red or blue and gives its number, or 0 where no picture can show it: without the permission, which is
// asked for without a prompt, while the display sleeps or the window is covered.
uint32_t tester_plain(bool blue) {
  @autoreleasepool {
    [plain_draw(MTLClearColorMake(!blue, 0, blue, 1), nil) waitUntilCompleted];
    CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.3, false);
    bool visible = (plain.win.occlusionState & NSWindowOcclusionStateVisible) && !CGDisplayIsAsleep(CGMainDisplayID());
    return visible && CGPreflightScreenCaptureAccess() ? (uint32_t)plain.win.windowNumber : 0;
  }
}
bool tester_screen_locked(void) {
  CFDictionaryRef dict = CGSessionCopyCurrentDictionary();
  if (!dict) return false;
  id val = [(__bridge NSDictionary *)dict objectForKey:@"CGSSessionScreenIsLocked"];
  bool locked = [val respondsToSelector:@selector(boolValue)] && [val boolValue];
  CFRelease(dict);
  return locked;
}

static void target(CGEventRef ev, double x, double y, uint32_t window) {
  CGEventSetLocation(ev, CGPointMake(x, y));
  CGEventSetIntegerValueField(ev, (CGEventField)51, window);
  CGEventSetIntegerValueField(ev, (CGEventField)58, 1);
  CGEventSetTimestamp(ev, mach_absolute_time());
}
static uint64_t post(uint32_t pid, CGEventRef ev, uint32_t mods) {
  CGEventSetFlags(ev, ((mods & 1) ? kCGEventFlagMaskShift : 0) |
                      ((mods & 2) ? kCGEventFlagMaskControl : 0) |
                      ((mods & 4) ? kCGEventFlagMaskAlternate : 0) |
                      ((mods & 8) ? kCGEventFlagMaskCommand : 0));
  uint64_t ticks = mach_absolute_time();
  CGEventSetTimestamp(ev, ticks);
  CGEventPostToPid((pid_t)pid, ev);
  CFRelease(ev);
  return nanos(ticks);
}
uint64_t tester_mouse(uint32_t pid, uint32_t win, double x, double y, uint32_t action,
                      uint32_t button, uint32_t clicks, uint32_t mods) {
  static const CGEventType types[3][4] = {
    {kCGEventMouseMoved, kCGEventLeftMouseDown, kCGEventLeftMouseUp, kCGEventLeftMouseDragged},
    {kCGEventMouseMoved, kCGEventRightMouseDown, kCGEventRightMouseUp, kCGEventRightMouseDragged},
    {kCGEventMouseMoved, kCGEventOtherMouseDown, kCGEventOtherMouseUp, kCGEventOtherMouseDragged}
  };
  if (action > 3 || button > 31) return 0;
  CGEventRef ev = CGEventCreateMouseEvent(NULL, types[MIN(button,2)][action], CGPointMake(x,y), button);
  if (!ev) return 0;
  CGEventSetIntegerValueField(ev, kCGMouseEventClickState, clicks);
  target(ev, x, y, win);
  return post(pid, ev, mods);
}
uint64_t tester_scroll(uint32_t pid, uint32_t win, double x, double y, int32_t dx, int32_t dy,
                       uint32_t direct, uint32_t momentum, uint32_t mods) {
  if (dx == INT32_MIN || dy == INT32_MIN) return 0;
  CGEventRef ev = CGEventCreateScrollWheelEvent2(NULL, kCGScrollEventUnitPixel, 2, -dy, -dx, 0);
  if (!ev) return 0;
  CGEventSetIntegerValueField(ev, kCGScrollWheelEventIsContinuous, 1);
  CGEventSetIntegerValueField(ev, kCGScrollWheelEventScrollPhase, direct);
  CGEventSetIntegerValueField(ev, kCGScrollWheelEventMomentumPhase, momentum);
  target(ev, x, y, win);
  return post(pid, ev, mods);
}
uint64_t tester_magnify(uint32_t pid, uint32_t win, double x, double y, double mag,
                        uint32_t phase, uint32_t mods) {
  CGEventRef ev = CGEventCreateMouseEvent(NULL, kCGEventMouseMoved, CGPointMake(x,y), kCGMouseButtonLeft);
  if (!ev) return 0;
  CGEventSetType(ev, (CGEventType)29);
  target(ev, x, y, win);
  CGEventSetIntegerValueField(ev, (CGEventField)110, 8);
  CGEventSetDoubleValueField(ev, (CGEventField)113, mag);
  CGEventSetIntegerValueField(ev, (CGEventField)132, phase);
  return post(pid, ev, mods);
}
uint64_t tester_key(uint32_t pid, uint32_t win, uint16_t key, bool down, uint32_t mods,
                    const UniChar *units, size_t length) {
  CGEventRef ev = CGEventCreateKeyboardEvent(NULL, key, down);
  if (!ev) return 0;
  if (length) CGEventKeyboardSetUnicodeString(ev, length, units);
  CGPoint pt = CGEventGetLocation(ev);
  target(ev, pt.x, pt.y, win);
  return post(pid, ev, mods);
}
// The amount with which a pinch of 0.05 arrives in the plain window, or -1 when none does within two seconds.
double tester_pinch(void) {
  @autoreleasepool {
    [NSApp finishLaunching];
    uint32_t pid = getpid(), number = (uint32_t)plain.win.windowNumber;
    double x = NSMidX(plain.win.frame), y = NSScreen.screens.firstObject.frame.size.height - NSMidY(plain.win.frame), amount = -1;
    for (uint32_t phase = 1; phase <= 4; phase *= 2) tester_magnify(pid, number, x, y, phase == 2 ? 0.05 : 0, phase, 0);
    uint64_t deadline = tester_now_ns() + 2000000000;
    while (amount <= 0 && tester_now_ns() < deadline) {
      NSEvent *e = [NSApp nextEventMatchingMask:NSEventMaskMagnify untilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]
                                         inMode:NSDefaultRunLoopMode dequeue:YES];
      if (e) amount = MAX(amount, e.magnification);
    }
    return amount;
  }
}
