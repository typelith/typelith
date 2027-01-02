// Session-owned ARC view, text input, accessibility and display clock.
// Main alone touches AppKit. Render consumes retained layer leases.
#import "darwin_presenter.h"
#import "session.h"
#import "surface_effect.h"
#import "metrics.h"
#import "pointer.h"
#import "../include/lith_lapis_macos.h"
#import <objc/runtime.h>
void lith_mac_window_ready(void);
void *lith_mac_view(void);
void lith_mac_bind_view(void *);
void lith_mac_wake_ax(void);
void lith_mac_wake_vsync(void *ctx);
bool lith_ui_debug_backend(void);
uint32_t lith_ui_debug_present(void);
#import <AppKit/AppKit.h>
#include <stdatomic.h>
#include <math.h>
#import <Carbon/Carbon.h>
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>
#import <QuartzCore/QuartzCore.h>
#include <objc/message.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#if defined(LITH_OS_TESTER)
#import "os_tester_macos.h"
#endif

// Input: put into the queue of platform/mod.rs; the compositor thread drains it into the event queue every frame, and platformInput in packages/lapis/src/host/native/app.ts dispatches it
void lith_platform_input(uint32_t kind, uint64_t id, uint32_t seq, double a, double b);
#include "lith_wire.gen.h"
#include "edit_clauses.h"
#include "apple_vk.h"
// Named keys: 0x110000 + index (matches platformKey in app.ts)
#import "keys.h"

static uint32_t mods_of(NSEventModifierFlags f) {
  return ((f & NSEventModifierFlagShift) ? LITH_MOD_SHIFT : 0u) |
         ((f & NSEventModifierFlagControl) ? LITH_MOD_CTRL : 0u) |
         ((f & NSEventModifierFlagOption) ? LITH_MOD_ALT : 0u) |
         ((f & NSEventModifierFlagCommand) ? LITH_MOD_META : 0u);
}

// ───────── Text input: the C ABI of lapis-host (crates/lapis-host/src/text_edit.rs) ─────────
// Platform function table (Rust → platform): registered when a window opens, withdrawn when it closes
#include "lith_edit_platform.h"
uint32_t lith_edit_active(void);
int lith_edit_has_marked(void);
void lith_edit_marked_range(uint64_t *out);
void lith_edit_selected_range(uint64_t *out);
intptr_t lith_edit_substring(uint64_t loc, uint64_t len, uint16_t *buf, size_t cap, uint64_t *actual);
void lith_edit_set_marked(const uint16_t *text, size_t n, uint64_t sel_loc, uint64_t sel_len, uint64_t repl_loc, uint64_t repl_len, const uint32_t *clauses, size_t count);
void lith_edit_insert(const uint16_t *text, size_t n, uint64_t repl_loc, uint64_t repl_len);
void lith_edit_unmark(void);
int lith_edit_command(const char *selector);
int lith_edit_shortcut(uint32_t index);
int lith_edit_first_rect(uint64_t loc, uint64_t len, double *out, uint64_t *actual);
uint64_t lith_edit_char_index(double x, double y);
int lith_edit_visible_rect(double *out);
int lith_edit_caret_rect(double *out);
int lith_edit_surface_binding(uint32_t id, uint32_t mods, uint32_t base);
uint32_t lith_edit_route(uint32_t flags, uint32_t base, int after_ts);
void lith_edit_begin_key(void);
uint32_t lith_edit_end_key(void);
uint32_t lith_edit_menu_state(void);
void lith_edit_window_key(int key);
int lith_edit_key_reply(uint64_t *token, int *handled);
uint64_t lith_edit_answered(void);
int lith_edit_press_at(double x, double y, int first);
uint64_t lith_edit_field(void);
void lith_edit_watch(uint64_t token);
int lith_edit_take_unsettled(void);
int lith_edit_take_typed(void);
// ───────── Accessibility: the C ABI of lapis-host (crates/lapis-host/src/a11y.rs) ─────────
typedef struct {
  uint32_t version; // 1
  void (*announce)(const uint8_t *text, size_t len, int assertive);
  void (*wake)(void);
  void (*timer)(int on);
} LithA11yPlatform;
void lith_a11y_register_platform(const LithA11yPlatform *p);
void lith_a11y_attach(void *view, int focused);
void lith_a11y_detach(void);
void *lith_a11y_children(void *view);
void *lith_a11y_focus(void *view);
void *lith_a11y_hit_test(void *view, double x, double y);
void lith_a11y_window_focus(int key);
void lith_a11y_drain(void);
// AppKit key code (kVK_*) → named key; 0 when not a named key
static uint32_t named_key(unsigned short code) {
  switch (code) {
  case kVK_Return:
  case kVK_ANSI_KeypadEnter: return K_ENTER;
  case kVK_Tab: return K_TAB;
  case kVK_Delete: return K_BACKSPACE;
  case kVK_ForwardDelete: return K_DELETE;
  case kVK_Escape: return K_ESCAPE;
  case kVK_LeftArrow: return K_LEFT;
  case kVK_RightArrow: return K_RIGHT;
  case kVK_DownArrow: return K_DOWN;
  case kVK_UpArrow: return K_UP;
  case kVK_Home: return K_HOME;
  case kVK_End: return K_END;
  case kVK_PageUp: return K_PAGEUP;
  case kVK_PageDown: return K_PAGEDOWN;
  case kVK_ContextualMenu: return K_MENU;
  case kVK_F1: return K_F1;
  case kVK_F2: return K_F1 + 1;
  case kVK_F3: return K_F1 + 2;
  case kVK_F4: return K_F1 + 3;
  case kVK_F5: return K_F1 + 4;
  case kVK_F6: return K_F1 + 5;
  case kVK_F7: return K_F1 + 6;
  case kVK_F8: return K_F1 + 7;
  case kVK_F9: return K_F1 + 8;
  case kVK_F10: return K_F1 + 9;
  case kVK_F11: return K_F1 + 10;
  case kVK_F12: return K_F1 + 11;
  }
  return 0;
}

// Code point of the key (DOM key: the character with Shift; with Ctrl / Cmd the character without modifiers, "a" rather than "\x01"); 0 without a printable character
static uint32_t key_char(NSEvent *e) {
  NSString *s = (e.modifierFlags & (NSEventModifierFlagControl | NSEventModifierFlagCommand)) ? e.charactersIgnoringModifiers : e.characters;
  if (s.length == 0) return 0;
  uint32_t c = [s characterAtIndex:0];
  if (c >= 0xD800 && c < 0xDC00 && s.length > 1) {
    uint32_t lo = [s characterAtIndex:1];
    if (lo >= 0xDC00 && lo < 0xE000) c = 0x10000 + ((c - 0xD800) << 10) + (lo - 0xDC00);
  }
  if (c < LITH_ASCII_PRINTABLE_MIN || c == LITH_ASCII_DEL || (c >= LITH_APPKIT_FN_KEY_MIN && c <= LITH_APPKIT_FN_KEY_MAX)) return 0;
  return c;
}

// During continuous wheel tests, real key presses and clicks (non-zero timestamp) are dropped. Wheel and movement are kept (synthetic wheel events are made with CGEvent)
static BOOL test_input_on(void) {
#if LITH_UI_TEST_PROBES
  const char *mode = getenv("LITH_UI_TEST_WHEEL");
  return mode && strcmp(mode, "only") == 0 && getenv("LITH_UI_TEST_INPUT") != NULL;
#else
  return NO;
#endif
}
#define DROP_REAL(e) if (test_input_on() && (e).timestamp != 0) return


typedef struct {
  int parsed, wheel_n;
  uint64_t wheel_ns, wheel_gap;
  double v[4];
} Probe;
@class LithCtx;
static void publish_metrics(LithCtx *c);
static void follow_window(LithCtx *c, NSWindow *w);
static BOOL closing(LithCtx *c); // no window any more, or one that is being closed
@interface LithMacView : NSView <NSTextInputClient>
@property(weak) LithCtx *surface;
@property(nonatomic, readonly) void *session;
@property(strong) NSCursor *cursor;
@property BOOL cursorHidden;
// cursor: none. Another application's window gets the pointer back; ours hides it again.
@property BOOL cursorNone;
- (void)hideCursor:(BOOL)hide;
@property(strong) NSTimer *axTimer;
@property NSEventModifierFlags lastFlags;
@property uint32_t downButtons;
@property(strong) NSEvent *lastLeftDown;
- (void)syncReleasedButtons:(NSEvent *)e;
// Keys that ask TS first: [token, NSEvent], in order; the main thread handles them when the reply arrives
@property(strong) NSMutableArray *askQueue;
@property uint64_t askSeq;
// After input that may move focus (shortcut, mouse down, Tab, Esc, Enter) is sent to TS, later keys and mouse buttons queue and run in order once TS has processed it,
// landing on the focus at that time (like src/edit_route.rs). AppKit's input method answers synchronously inside handleEvent:, so queuing whole events is enough
@property(strong) NSMutableArray<dispatch_block_t> *held;
@property uint64_t focusBarrier; // latest unacknowledged barrier; 0: none
@property uint64_t typedBarrier; // the one waiting for just-typed text to reach the document, and the session holding it
@property uint64_t typedInto;
@property uint64_t keyBarrier; // the one set by the keyboard; mouse buttons wait only for it, not for each other
@property uint64_t plainBarrier; // keys handed to TS without an input field: waited for only after an input field gains focus
@property BOOL releasing;
- (void)modifiers:(NSEventModifierFlags)now;
@end

static LithMacView *current_view(void) {
  if (!pthread_main_np()) return nil;
  return (__bridge LithMacView *)lith_mac_view();
}
@implementation LithMacView
- (instancetype)initWithFrame:(NSRect)rect {
  if ((self = [super initWithFrame:rect])) _session = lith_session_current();
  return self;
}
- (void)dealloc {
  if (_session) lith_session_release(_session);
}
- (BOOL)wantsUpdateLayer {
  LITH_SESSION_SCOPE(self.session);
  return YES;
}
// A mounted view lives in the host's window, and the host may move it to another one.
- (void)viewDidMoveToWindow {
  [super viewDidMoveToWindow];
  follow_window(self.surface, self.window);
}
- (void)setFrameSize:(NSSize)size {
  [super setFrameSize:size];
  publish_metrics(self.surface);
}
- (void)layout {
  [super layout];
  publish_metrics(self.surface);
}
- (void)viewDidChangeEffectiveAppearance {
  [super viewDidChangeEffectiveAppearance];
  publish_metrics(self.surface);
}
- (void)accessibilityOptionsChanged:(NSNotification *)note {
  publish_metrics(self.surface);
}
- (BOOL)acceptsFirstResponder {
  LITH_SESSION_SCOPE(self.session);
  return YES;
}
- (BOOL)acceptsFirstMouse:(NSEvent *)event {
  LITH_SESSION_SCOPE(self.session);
  return YES;
}
// Accessibility: the container's three methods are forwarded to the AccessKit adapter layer (the first query activates it: it returns a placeholder tree, and the UI worker (T1) pushes the full tree next frame)
- (NSArray *)accessibilityChildren {
  LITH_SESSION_SCOPE(self.session);
  NSArray *a = (__bridge NSArray *)lith_a11y_children((__bridge void *)self);
  return a != nil ? a : @[];
}
- (id)accessibilityFocusedUIElement {
  LITH_SESSION_SCOPE(self.session);
  id f = (__bridge id)lith_a11y_focus((__bridge void *)self);
  return f != nil ? f : [super accessibilityFocusedUIElement];
}
- (id)accessibilityHitTest:(NSPoint)point {
  LITH_SESSION_SCOPE(self.session);
  id h = (__bridge id)lith_a11y_hit_test((__bridge void *)self, point.x, point.y);
  return h != nil ? h : [super accessibilityHitTest:point];
}
- (void)updateTrackingAreas {
  LITH_SESSION_SCOPE(self.session);
  for (NSTrackingArea *t in [self.trackingAreas copy]) [self removeTrackingArea:t];
  [self addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect
                                                     options:NSTrackingMouseEnteredAndExited | NSTrackingMouseMoved | NSTrackingActiveInKeyWindow |
                                                             NSTrackingInVisibleRect | NSTrackingCursorUpdate
                                                       owner:self
                                                    userInfo:nil]];
  [super updateTrackingAreas];
}
// View coordinates (bottom-left origin, points) → UI coordinates (top-left origin, points; the drawable is 1×, point = pixel)
- (void)push:(uint32_t)kind button:(uint32_t)button event:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
#if defined(LITH_OS_TESTER)
  TESTER_EVENT(e, kind == IN_DOWN ? LITH_INGRESS_MOUSE_DOWN : kind == IN_UP ? LITH_INGRESS_MOUSE_UP : LITH_INGRESS_MOUSE_MOVE, mods_of(e.modifierFlags));
#endif
  // The position of an event without a window (made with CGEvent, test input) is in screen coordinates (NSEvent documentation)
  NSPoint lw = e.window != nil ? e.locationInWindow : [self.window convertPointFromScreen:e.locationInWindow];
  NSPoint p = [self convertPoint:lw fromView:nil];
  if (kind == IN_DOWN && button < LITH_BTN_COUNT) self.downButtons |= (1u << button);
  else if (kind == IN_UP && button < LITH_BTN_COUNT) self.downButtons &= ~(1u << button);
  lith_platform_input(kind, button, mods_of(e.modifierFlags), p.x, self.bounds.size.height - p.y);
}
// Reconcile any buttons whose mouseUp was swallowed (e.g. by modal NSMenu tracking or focus loss).
- (void)syncReleasedButtons:(NSEvent *)e {
  uint32_t stale = self.downButtons;
  if (!stale) return;
  LITH_SESSION_SCOPE(self.session);
  NSUInteger pressed = [NSEvent pressedMouseButtons];
  NSPoint p = NSZeroPoint;
  uint32_t mods = 0;
  if (e != nil) {
    NSPoint lw = e.window != nil ? e.locationInWindow : [self.window convertPointFromScreen:e.locationInWindow];
    p = [self convertPoint:lw fromView:nil];
    mods = mods_of(e.modifierFlags);
  } else if (self.window != nil) {
    NSPoint lw = [self.window convertPointFromScreen:NSEvent.mouseLocation];
    p = [self convertPoint:lw fromView:nil];
    mods = mods_of(NSEvent.modifierFlags);
  }
  double x = p.x, y = self.bounds.size.height - p.y;
  for (uint32_t b = 0; b < LITH_BTN_COUNT; b++) {
    if (!(stale & (1u << b))) continue;
    NSUInteger appkitBit = b == LITH_BTN_PRIMARY ? LITH_APPKIT_BTN_LEFT
                         : b == LITH_BTN_SECONDARY ? LITH_APPKIT_BTN_RIGHT
                         : b == LITH_BTN_AUXILIARY ? LITH_APPKIT_BTN_OTHER
                         : b;
    if ((pressed & (1u << appkitBit)) == 0) {
      self.downButtons &= ~(1u << b);
      lith_platform_input(IN_UP, b, mods, x, y);
    }
  }
}
- (BOOL)waits {
  return self.focusBarrier != 0 || (self.plainBarrier != 0 && lith_edit_active() != 0);
}
- (void)barrier:(BOOL)focus {
  uint64_t token = ++self.askSeq;
  if (focus) self.focusBarrier = self.keyBarrier = token;
  else self.plainBarrier = token;
  lith_platform_input(IN_BARRIER, LITH_BARRIER_DEFAULT, 0, (double)token, 0);
}
// Waiting text and keys belong to this document only: they are void if it has no focus when their turn comes
static dispatch_block_t for_field(uint64_t field, dispatch_block_t work) {
  if (field == 0) return work;
  work = [work copy];
  return ^{ if (lith_edit_field() == field) work(); };
}
- (uint64_t)typedField {
  return self.typedBarrier != 0 && self.typedBarrier == self.focusBarrier ? self.typedInto : 0;
}
// Returns YES when queued; wait: whether to wait when the queue is empty
- (BOOL)hold:(BOOL)wait then:(dispatch_block_t)work {
  if (closing(self.surface)) return YES; // window closing: nobody will handle it, drop
  if (self.releasing || (self.held.count == 0 && !wait)) return NO;
  if (self.held == nil) self.held = [NSMutableArray array];
  [self.held addObject:[work copy]];
  return YES;
}
// No acknowledgement arrives after the window retires. Queued blocks hold the view and the view holds the session; without dropping them neither is released
- (void)dropHeld {
  self.held = nil;
  self.askQueue = nil;
  self.focusBarrier = 0;
  self.typedBarrier = 0;
  self.typedInto = 0;
  self.keyBarrier = 0;
  self.plainBarrier = 0;
}
- (void)hideCursor:(BOOL)hide {
  if (hide == self.cursorHidden) return;
  self.cursorHidden = hide;
  if (hide) [NSCursor hide];
  else [NSCursor unhide];
}
- (void)releaseHeld {
  uint64_t done = lith_edit_answered();
  if (self.focusBarrier <= done) self.focusBarrier = 0;
  if (self.keyBarrier <= done) self.keyBarrier = 0;
  if (self.plainBarrier <= done) self.plainBarrier = 0;
  if (self.releasing) return;
  while (self.held.count > 0 && ![self waits]) {
    dispatch_block_t work = self.held[0];
    [self.held removeObjectAtIndex:0];
    self.releasing = YES;
    work();
    self.releasing = NO;
  }
}
static uint32_t button_of(NSEvent *e);
- (void)press:(uint32_t)kind event:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  BOOL inside = NO;
  if (kind == IN_DOWN) {
    // The position seen at press time, not when its turn comes
    NSPoint lw = e.window != nil ? e.locationInWindow : [self.window convertPointFromScreen:e.locationInWindow];
    NSPoint p = [self convertPoint:lw fromView:nil];
    inside = lith_edit_press_at(p.x, self.bounds.size.height - p.y, self.held.count == 0 && self.focusBarrier == 0) != 0;
  }
  [self press:kind event:e inside:inside];
}
- (void)press:(uint32_t)kind event:(NSEvent *)e inside:(BOOL)inside {
  LITH_SESSION_SCOPE(self.session);
  __weak LithMacView *weakSelf = self;
  dispatch_block_t again = ^{ [weakSelf press:kind event:e inside:inside]; };
  uint64_t field = inside ? [self typedField] : 0;
  // Text typed after the press belongs to whatever gets focus after the press
  if (kind == IN_DOWN) self.typedBarrier = 0;
  if ([self hold:self.keyBarrier != 0 then:for_field(field, again)]) return;
  if (kind == IN_DOWN && [self behind:for_field(inside ? lith_edit_field() : 0, again)]) {
    self.typedBarrier = 0;
    return;
  }
  uint32_t btn = button_of(e);
  [self push:kind button:btn event:e];
  if (kind == IN_DOWN && btn == LITH_BTN_SECONDARY) {
    // Wait for TS to handle `contextmenu` before falling back to the Edit NSMenu.
    uint64_t token = ++self.askSeq;
    if (self.askQueue == nil) self.askQueue = [NSMutableArray array];
    [self.askQueue addObject:@[ @(token), e ]];
    lith_platform_input(IN_BARRIER, LITH_BARRIER_CONTEXT_MENU, 0, (double)token, 0);
  }
  uint64_t keys = self.keyBarrier;
  [self barrier:YES];
  self.keyBarrier = keys;
}
static uint32_t button_of(NSEvent *e) {
  if (e.buttonNumber == LITH_BTN_BACK || e.buttonNumber == LITH_BTN_FORWARD) return (uint32_t)e.buttonNumber;
  return e.buttonNumber == LITH_APPKIT_BTN_LEFT ? LITH_BTN_PRIMARY
       : e.buttonNumber == LITH_APPKIT_BTN_RIGHT ? LITH_BTN_SECONDARY
       : LITH_BTN_AUXILIARY; // AppKit 0 left, 1 right, 2 middle → DOM 0 primary, 1 middle, 2 secondary
}
- (void)mouseMoved:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  [self syncReleasedButtons:e];
  [self push:IN_MOVE button:LITH_BTN_PRIMARY event:e];
}
- (void)cursorUpdate:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  [(self.cursor ?: NSCursor.arrowCursor) set];
}
- (void)mouseDragged:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  [self push:IN_MOVE button:LITH_BTN_PRIMARY event:e];
}
- (void)rightMouseDragged:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  [self push:IN_MOVE button:LITH_BTN_PRIMARY event:e];
}
- (void)otherMouseDragged:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  [self push:IN_MOVE button:LITH_BTN_PRIMARY event:e];
}
- (void)mouseEntered:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  [self push:IN_MOVE button:LITH_BTN_PRIMARY event:e];
}
- (void)mouseExited:(NSEvent *)e {
  if ([NSEvent pressedMouseButtons] != 0) return;
  LITH_SESSION_SCOPE(self.session);
  lith_platform_input(IN_MOVE, LITH_BTN_PRIMARY, mods_of(e.modifierFlags), -1, -1);
}
- (void)mouseDown:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  DROP_REAL(e);
  self.lastLeftDown = e;
  [self syncReleasedButtons:e];
  [self press:IN_DOWN event:e];
}
- (void)mouseUp:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  DROP_REAL(e);
  [self press:IN_UP event:e];
}
- (void)rightMouseDown:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  DROP_REAL(e);
  [self syncReleasedButtons:e];
  [self press:IN_DOWN event:e];
}
- (void)rightMouseUp:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  DROP_REAL(e);
  [self press:IN_UP event:e];
}
- (void)otherMouseDown:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  DROP_REAL(e);
  [self syncReleasedButtons:e];
  [self press:IN_DOWN event:e];
}
- (void)otherMouseUp:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  DROP_REAL(e);
  [self press:IN_UP event:e];
}
- (void)scrollWheel:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
#if defined(LITH_OS_TESTER)
  TESTER_EVENT(e, e.hasPreciseScrollingDeltas ? LITH_INGRESS_WHEEL_TRACKPAD : LITH_INGRESS_WHEEL_DISCRETE, mods_of(e.modifierFlags));
#endif
  NSEventPhase momentum = e.momentumPhase, direct = e.phase;
  if (direct & NSEventPhaseMayBegin) return;
  uint32_t phase = LITH_WHEEL_DISCRETE;
  if ((direct | momentum) & NSEventPhaseCancelled) phase = LITH_WHEEL_CANCEL;
  else if (momentum & NSEventPhaseEnded) phase = LITH_WHEEL_MOMENTUM_END;
  else if (momentum) phase = LITH_WHEEL_MOMENTUM;
  else if (direct & NSEventPhaseEnded) phase = LITH_WHEEL_END;
  else if (direct & NSEventPhaseBegan) phase = LITH_WHEEL_BEGIN;
  else if (direct) phase = LITH_WHEEL_UPDATE;
  double k = e.hasPreciseScrollingDeltas ? 1.0 : 16.0;
  double dx = -e.scrollingDeltaX * k, dy = -e.scrollingDeltaY * k;
  if (!phase && !dx && !dy) return;
  NSPoint lw = e.window ? e.locationInWindow : [self.window convertPointFromScreen:e.locationInWindow];
  NSPoint p = [self convertPoint:lw fromView:nil];
  lith_platform_wheel(p.x, self.bounds.size.height - p.y, dx, dy, phase,
                      e.hasPreciseScrollingDeltas, mods_of(e.modifierFlags));
}
// trackpad magnify and rotate are their own input (lith_platform_gesture), in AppKit's terms: magnify's delta
// is the linear step (scale *= 1 + m), rotate's the clockwise degrees (AppKit's rotation is counter-clockwise positive).
static void push_gesture(LithMacView *v, NSEvent *e, uint8_t kind, float delta) {
  NSEventPhase ph = e.phase;
  uint8_t phase = (ph & NSEventPhaseCancelled) ? LithGestureCancel : (ph & NSEventPhaseEnded) ? LithGestureEnd
                  : (ph & NSEventPhaseBegan) ? LithGestureBegin : LithGestureUpdate;
  if (delta == 0.0f && phase == LithGestureUpdate) return;
  NSPoint lw = e.window ? e.locationInWindow : [v.window convertPointFromScreen:e.locationInWindow];
  NSPoint p = [v convertPoint:lw fromView:nil];
  LithPlatformGesture g = {
    .kind = kind, .phase = phase, .modifiers = mods_of(e.modifierFlags),
    .x_pt = (float)p.x, .y_pt = (float)(v.bounds.size.height - p.y), .delta = delta,
    .timestamp_ns = (uint64_t)(e.timestamp * 1e9),
  };
  lith_platform_gesture(&g);
}
- (void)magnifyWithEvent:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
#if defined(LITH_OS_TESTER)
  TESTER_EVENT(e, LITH_INGRESS_MAGNIFY, mods_of(e.modifierFlags));
#endif
  push_gesture(self, e, LithGestureMagnify, (float)e.magnification);
}
- (void)rotateWithEvent:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  push_gesture(self, e, LithGestureRotate, -e.rotation);
}
// Keyboard events are not passed up (otherwise every key press beeps)
- (void)key:(NSEvent *)e down:(BOOL)down {
  LITH_SESSION_SCOPE(self.session);
  [self key:e down:down flags:0 token:0];
}
- (void)key:(NSEvent *)e down:(BOOL)down flags:(uint32_t)flags token:(uint64_t)token {
  LITH_SESSION_SCOPE(self.session);
  uint32_t k = named_key(e.keyCode);
  if (k == 0) k = key_char(e);
  // keyCode 0 is the A key, and 0 says that the physical key is not known
  if (k != 0) lith_platform_input(down ? IN_KEYDOWN : IN_KEYUP, k, mods_of(e.modifierFlags) | flags, (double)token, e.keyCode + 1);
}
// Composing input source (ported from GPUI is_ime_input_source_active): kTISTypeKeyboardInputMode and not ASCII-capable (ASCII-producing ones such as Japanese romaji do not count)
static BOOL ime_input_source_active(void) {
  TISInputSourceRef src = TISCopyCurrentKeyboardInputSource();
  if (src == NULL) return NO;
  CFTypeRef type = TISGetInputSourceProperty(src, kTISPropertyInputSourceType);
  BOOL mode = type != NULL && CFEqual(type, kTISTypeKeyboardInputMode);
  CFBooleanRef ascii = (CFBooleanRef)TISGetInputSourceProperty(src, kTISPropertyInputSourceIsASCIICapable);
  BOOL capable = ascii != NULL && CFBooleanGetValue(ascii);
  CFRelease(src);
  return mode && !capable;
}
static uint32_t key_flags(NSEvent *e, BOOL queued) {
  NSEventModifierFlags f = e.modifierFlags;
  uint32_t k = 0;
  NSString *ch = e.characters;
  if (ch.length > 0) {
    unichar c = [ch characterAtIndex:0];
    if (!(c < LITH_ASCII_PRINTABLE_MIN || c == LITH_ASCII_DEL || (c >= LITH_APPKIT_FN_KEY_MIN && c <= LITH_APPKIT_FN_KEY_MAX))) k |= KF_PRINTABLE;
  }
  if (f & NSEventModifierFlagShift) k |= KF_SHIFT;
  if (f & NSEventModifierFlagControl) k |= KF_NON_TEXT;
  if (f & NSEventModifierFlagOption) k |= KF_WORD;
  if (f & NSEventModifierFlagCommand) k |= KF_SHORTCUT;
  // Arrow keys and others also carry the Fn bit (NSEventModifierFlagFunction): treat only F1–F12 and similar function keys as Fn, like GPUI's modifiers.function
  if ((f & NSEventModifierFlagFunction) && !(k & KF_PRINTABLE) && named_key(e.keyCode) >= K_F1) k |= KF_FN;
  if (queued) k |= KF_QUEUED;
  if ((k & KF_PRINTABLE) && ime_input_source_active()) k |= KF_IME;
  return k;
}
// What command shortcuts match (keys.rs, command_base): the character of the layout, or, where that is not Latin (Russian, Greek), the US letter at the
// key's place. The app still reads the character of the layout.
static uint32_t key_base(NSEvent *e) {
  static const char places[] = "asdfhgzxcv-bqweryt-------------ou-ip-lj-k----nm"; // by key code (kVK_ANSI_*)
  NSString *s = e.charactersIgnoringModifiers;
  unichar c = s.length > 0 ? [s characterAtIndex:0] : 0;
  if (c > 0 && c < 0x80) return (uint32_t)tolower(c);
  char place = e.keyCode < sizeof places - 1 ? places[e.keyCode] : '-';
  return place != '-' ? (uint32_t)place : (uint32_t)c;
}
// Runs one key by its route: input method (handleEvent:, calling back NSTextInputClient methods) or the command of a Cmd shortcut; replay means TS already received this keydown
// (asked first and replied "unhandled"): if the platform does not want it either, TS only performs the default action
- (void)routeKey:(NSEvent *)e route:(uint32_t)r replay:(BOOL)replay {
  LITH_SESSION_SCOPE(self.session);
  if (r == ROUTE_TS) {
    if (!replay) [self key:e down:YES];
    else [self key:e down:YES flags:KEY_DEFAULT_ONLY token:0];
    return;
  }
  // A dead key has no character yet, so TS cannot be asked about it.
  if (r == ROUTE_ASK_TS && named_key(e.keyCode) == 0 && key_char(e) == 0) r = ROUTE_IME;
  if (r == ROUTE_ASK_TS) {
    if (self.askQueue == nil) self.askQueue = [NSMutableArray array];
    uint64_t token = ++self.askSeq;
    [self.askQueue addObject:@[ @(token), e ]];
    [self key:e down:YES flags:KEY_ASK | (lith_edit_has_marked() ? KEY_COMPOSING : 0) token:token];
    return;
  }
  BOOL composing = lith_edit_has_marked() != 0;
  BOOL consumed = NO;
  lith_edit_begin_key();
  if (r >= ROUTE_COMMAND && r < ROUTE_COMMAND + ROUTE_COMMAND_COUNT) {
    consumed = lith_edit_shortcut(r - ROUTE_COMMAND) != 0;
  } else {
    NSTextInputContext *ic = self.inputContext;
    consumed = ic != nil && [ic handleEvent:e];
  }
  uint32_t res = lith_edit_end_key();
  // 1: the editing core handled it; 0 with the input method swallowing the key (first stroke of a dead key etc.): also counts as handled by the platform; 2 or not wanted by the input method: a plain keydown for TS (Enter submit, Tab, Esc …)
  BOOL platform = res == LITH_END_KEY_HANDLED || (res == LITH_END_KEY_NONE && consumed);
  composing = composing || lith_edit_has_marked() != 0;
  if (platform) {
    if (!replay) [self key:e down:YES flags:KEY_PLATFORM | (composing ? KEY_COMPOSING : 0) token:0];
  } else {
    [self key:e down:YES flags:replay ? KEY_DEFAULT_ONLY : 0 token:0];
  }
}
- (BOOL)performKeyEquivalent:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  if (lith_back_key(key_base(e), mods_of(e.modifierFlags))) return YES;
  // The keys of the Edit menu go the way of every other key: the program may listen to them, and the edit core has its own undo.
  NSEventModifierFlags mods = e.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagShift);
  uint32_t k = key_base(e);
  if (self.window.firstResponder == self && NSApp.mainMenu != nil &&
      (((mods == NSEventModifierFlagCommand) && k != 0 && k < 0x80 && strchr("zxcva", (int)k)) ||
       (mods == (NSEventModifierFlagCommand | NSEventModifierFlagShift) && k == 'z'))) {
    [self keyDown:e];
    return YES;
  }
  return [super performKeyEquivalent:e];
}
- (void)keyDown:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
#if defined(LITH_OS_TESTER)
  TESTER_EVENT(e, LITH_INGRESS_KEY, mods_of(e.modifierFlags));
#endif
  DROP_REAL(e);
  // Auto-repeat keys are not queued: the one already queued is enough
  if (e.isARepeat && !self.releasing && (self.held.count > 0 || [self waits])) return;
  BOOL chord = (e.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagControl)) != 0;
  uint32_t k = named_key(e.keyCode);
  uint64_t field = chord ? 0 : [self typedField];
  if (chord || k == K_TAB || k == K_ENTER || k == K_ESCAPE) self.typedBarrier = 0;
  __weak LithMacView *weakSelf = self;
  if ([self hold:[self waits] then:for_field(field, ^{ [weakSelf handleKeyDown:e]; })]) return;
  [self handleKeyDown:e];
}
static BOOL moves_caret(uint32_t k) {
  return k == K_LEFT || k == K_RIGHT || k == K_UP || k == K_DOWN || k == K_HOME || k == K_END || k == K_PAGEUP || k == K_PAGEDOWN;
}
// Caret-moving input directly after text not yet in the document: put back at the head of the queue to wait for that text
- (BOOL)behind:(dispatch_block_t)work {
  if (!lith_edit_take_typed()) return NO;
  [self barrier:YES];
  self.typedBarrier = self.focusBarrier;
  self.typedInto = lith_edit_field();
  lith_edit_watch(self.typedBarrier);
  if (self.held == nil) self.held = [NSMutableArray array];
  [self.held insertObject:[work copy] atIndex:0];
  return YES;
}
- (void)handleKeyDown:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  // With a composing input method on, this key may start a composition
  BOOL starts = lith_edit_active() != 0 && !lith_edit_has_marked() && (key_flags(e, NO) & KF_IME) != 0;
  __weak LithMacView *weakSelf = self;
  if ((starts || moves_caret(named_key(e.keyCode))) && [self behind:^{ [weakSelf handleKeyDown:e]; }]) return;
  BOOL field = lith_edit_active() != 0;
  [self dispatchKeyDown:e];
  uint32_t k = named_key(e.keyCode);
  BOOL chord = (e.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagControl)) != 0;
  // On most layouts Option types characters, so it does not count as a shortcut
  if (!field) [self barrier:NO];
  else if (lith_edit_take_unsettled() || chord || k == K_TAB || k == K_ENTER || k == K_ESCAPE) [self barrier:YES];
}
- (void)dispatchKeyDown:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  if (lith_back_key(named_key(e.keyCode) ?: key_base(e), mods_of(e.modifierFlags))) return;
  if (lith_edit_active() == 0) {
    [self key:e down:YES];
    return;
  }
  if (lith_edit_surface_binding(named_key(e.keyCode) ?: key_char(e), mods_of(e.modifierFlags), key_base(e))) {
    [self key:e down:YES flags:KEY_PLATFORM token:0];
    return;
  }
  uint32_t r = lith_edit_route(key_flags(e, self.askQueue.count > 0), key_base(e), 0);
  [self routeKey:e route:r replay:NO];
}
// TS replies to ask-first keys (at event pump, main thread): unhandled ones go to the input method / command
- (void)drainKeyReplies {
  LITH_SESSION_SCOPE(self.session);
  uint64_t token;
  int handled;
  while (lith_edit_key_reply(&token, &handled)) {
    NSEvent *e = nil;
    for (NSUInteger i = 0; i < self.askQueue.count; i++) {
      NSArray *it = self.askQueue[i];
      if ([it[0] unsignedLongLongValue] == token) {
        e = it[1];
        [self.askQueue removeObjectAtIndex:i];
        break;
      }
    }
    if (e == nil || handled) continue;
    if (e.type == NSEventTypeRightMouseDown) {
      // TS did not preventDefault() on contextmenu: fall back to the default Edit NSMenu if applicable.
      // Pop up from the run loop (not inside a main-queue block) so modal tracking does not stall the main queue.
      __weak LithMacView *weakSelf = self;
      CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopCommonModes, ^{
        LithMacView *strongSelf = weakSelf;
        if (!strongSelf || !strongSelf.window.isKeyWindow) return;
        NSMenu *menu = [strongSelf menuForEvent:e];
        if (menu != nil) {
          if ((NSEvent.pressedMouseButtons & (1u << LITH_APPKIT_BTN_RIGHT)) != 0) [strongSelf press:IN_UP event:e];
          [NSMenu popUpContextMenu:menu withEvent:e forView:strongSelf];
          [strongSelf syncReleasedButtons:nil];
        }
      });
      CFRunLoopWakeUp(CFRunLoopGetMain());
      continue;
    }
    uint32_t r = lith_edit_active() != 0 ? lith_edit_route(key_flags(e, NO), key_base(e), 1) : ROUTE_TS;
    [self routeKey:e route:r replay:YES];
    if (lith_edit_take_unsettled()) [self barrier:YES];
  }
  [self releaseHeld];
}

// ───────── NSTextInputClient: all answered synchronously on Main by the registered handler ─────────
static NSRange ns_range2(const uint64_t *r) {
  return NSMakeRange(r[0] >= (uint64_t)NSNotFound ? NSNotFound : (NSUInteger)r[0], (NSUInteger)r[1]);
}
static NSString *plain(id s) {
  return [s isKindOfClass:[NSAttributedString class]] ? [(NSAttributedString *)s string] : (NSString *)s;
}
static uint16_t *units_of(NSString *s, NSUInteger *n) {
  *n = s.length;
  uint16_t *b = malloc((*n > 0 ? *n : 1) * sizeof(uint16_t));
  if (b != NULL && *n > 0) [s getCharacters:b range:NSMakeRange(0, *n)];
  return b;
}
static uint64_t loc64(NSRange r) {
  return r.location == NSNotFound ? (uint64_t)NSNotFound : (uint64_t)r.location;
}
// Rect in window coordinates (top-left origin, points) → screen coordinates (bottom-left origin)
- (NSRect)screenRectFromTopLeft:(const double *)r {
  LITH_SESSION_SCOPE(self.session);
  double H = self.bounds.size.height;
  NSRect v = NSMakeRect(r[0], H - r[1] - r[3], r[2], r[3]);
  NSRect w = [self convertRect:v toView:nil];
  return self.window != nil ? [self.window convertRectToScreen:w] : w;
}
- (BOOL)hasMarkedText {
  LITH_SESSION_SCOPE(self.session);
  return lith_edit_has_marked() != 0;
}
- (NSRange)markedRange {
  LITH_SESSION_SCOPE(self.session);
  uint64_t r[2];
  lith_edit_marked_range(r);
  return ns_range2(r);
}
- (NSRange)selectedRange {
  LITH_SESSION_SCOPE(self.session);
  uint64_t r[2];
  lith_edit_selected_range(r);
  return ns_range2(r);
}
- (void)setMarkedText:(id)string selectedRange:(NSRange)sel replacementRange:(NSRange)repl {
  LITH_SESSION_SCOPE(self.session);
  NSUInteger n;
  uint16_t *b = units_of(plain(string), &n);
  if (b == NULL) return;
  NSMutableData *clauses = nil;
  if ([string isKindOfClass:NSAttributedString.class]) {
    NSAttributedString *marked = string;
    clauses = [NSMutableData data];
    [marked enumerateAttributesInRange:NSMakeRange(0, n) options:0 usingBlock:^(NSDictionary *attrs, NSRange run, BOOL *stop) {
      (void)stop;
      NSNumber *style = attrs[NSUnderlineStyleAttributeName];
      uintptr_t rawStyle = [style isKindOfClass:NSNumber.class] ? (uintptr_t)style.unsignedIntegerValue : 0;
      uint32_t clause[3];
      if (lith_encode_underline_clause(run.location, run.length, rawStyle, attrs[NSMarkedClauseSegmentAttributeName] != nil, clause)) {
        [clauses appendBytes:clause length:sizeof(clause)];
      }
    }];
  }
  lith_edit_set_marked(b, n, loc64(sel), sel.length, loc64(repl), repl.length,
                       clauses.bytes, clauses.length / (3 * sizeof(uint32_t)));
  free(b);
}
- (void)unmarkText {
  LITH_SESSION_SCOPE(self.session);
  lith_edit_unmark();
}
- (NSArray<NSAttributedStringKey> *)validAttributesForMarkedText {
  LITH_SESSION_SCOPE(self.session);
  return @[ NSUnderlineStyleAttributeName, NSUnderlineColorAttributeName, NSMarkedClauseSegmentAttributeName ];
}
- (NSAttributedString *)attributedSubstringForProposedRange:(NSRange)range actualRange:(NSRangePointer)actual {
  LITH_SESSION_SCOPE(self.session);
  if (range.location == NSNotFound || range.length == 0) return nil;
  NSUInteger cap = range.length < 1u << 20 ? range.length : 1u << 20;
  uint16_t *b = malloc(cap * sizeof(uint16_t));
  if (b == NULL) return nil;
  uint64_t act[2];
  intptr_t n = lith_edit_substring(range.location, range.length, b, cap, act);
  if (n < 0) {
    free(b);
    return nil;
  }
  NSString *s = [[NSString alloc] initWithCharacters:b length:(NSUInteger)n];
  free(b);
  if (actual != NULL) *actual = ns_range2(act);
  // With a font attribute: the input method uses it to size the candidate window (font size estimated from the caret height)
  double c[4];
  CGFloat size = lith_edit_caret_rect(c) && c[3] > 4 ? (CGFloat)(c[3] * 0.8) : [NSFont systemFontSize];
  return [[NSAttributedString alloc] initWithString:s attributes:@{NSFontAttributeName : [NSFont systemFontOfSize:size]}];
}
- (void)insertText:(id)string replacementRange:(NSRange)repl {
  LITH_SESSION_SCOPE(self.session);
  NSUInteger n;
  uint16_t *b = units_of(plain(string), &n);
  if (b == NULL) return;
  lith_edit_insert(b, n, loc64(repl), repl.length);
  free(b);
}
- (NSUInteger)characterIndexForPoint:(NSPoint)p {
  LITH_SESSION_SCOPE(self.session);
  NSPoint w = self.window != nil ? [self.window convertPointFromScreen:p] : p;
  NSPoint v = [self convertPoint:w fromView:nil];
  uint64_t i = lith_edit_char_index(v.x, self.bounds.size.height - v.y);
  return i >= (uint64_t)NSNotFound ? NSNotFound : (NSUInteger)i;
}
- (NSRect)firstRectForCharacterRange:(NSRange)range actualRange:(NSRangePointer)actual {
  LITH_SESSION_SCOPE(self.session);
  double r[4];
  uint64_t act[2];
  if (!lith_edit_first_rect(loc64(range), range.length, r, act)) return NSZeroRect;
  if (actual != NULL) *actual = ns_range2(act);
  return [self screenRectFromTopLeft:r];
}
- (void)doCommandBySelector:(SEL)sel {
  LITH_SESSION_SCOPE(self.session);
  // Commands the editing core does not want (single-line Enter, Tab, Esc without composition, unknown selectors) make lith_edit_end_key report 2, and the key goes to TS
  lith_edit_command(sel_getName(sel));
}
// macOS 14: used to position the system input indicator and dictation UI
- (NSRect)documentVisibleRect {
  LITH_SESSION_SCOPE(self.session);
  double r[4];
  return lith_edit_visible_rect(r) ? [self screenRectFromTopLeft:r] : NSZeroRect;
}
- (NSRect)unionRectInVisibleSelectedRange {
  LITH_SESSION_SCOPE(self.session);
  double r[4];
  return lith_edit_caret_rect(r) ? [self screenRectFromTopLeft:r] : NSZeroRect;
}

// ───────── Edit menu actions and context menu ─────────
- (BOOL)validateMenuItem:(NSMenuItem *)item {
  LITH_SESSION_SCOPE(self.session);
  SEL action = item.action;
  uint32_t mask = action == @selector(undo:) ? MENU_UNDO : action == @selector(redo:) ? MENU_REDO
      : action == @selector(cut:) ? MENU_CUT : action == @selector(copy:) ? MENU_COPY
      : action == @selector(paste:) ? MENU_PASTE : action == @selector(selectAll:) ? MENU_SELECT_ALL : 0;
  return !mask || (lith_edit_menu_state() & mask) != 0;
}
- (void)editAction:(const char *)sel {
  LITH_SESSION_SCOPE(self.session);
  // every sel is a literal
  __weak LithMacView *weakSelf = self;
  if ([self hold:[self waits] then:^{ [weakSelf editAction:sel]; }]) return;
  if (lith_edit_active() != 0) {
    lith_edit_command(sel);
    if (lith_edit_take_unsettled()) [self barrier:YES];
    return;
  }
  // "Copy" of static text: given to TS as Cmd+C (dispatches a cancelable copy event); the clipboard is not written here
  if (strcmp(sel, "copy:") == 0) {
    lith_platform_input(IN_KEYDOWN, 'c', LITH_MOD_META, 0, 0);
    lith_platform_input(IN_KEYUP, 'c', LITH_MOD_META, 0, 0);
  }
}
- (void)cut:(id)sender { [self editAction:"cut:"]; }
- (void)copy:(id)sender { [self editAction:"copy:"]; }
- (void)paste:(id)sender { [self editAction:"paste:"]; }
- (void)selectAll:(id)sender { [self editAction:"selectAll:"]; }
- (void)undo:(id)sender { [self editAction:"undo:"]; }
- (void)redo:(id)sender { [self editAction:"redo:"]; }
static NSMenuItem *menu_item(NSString *title, SEL action, NSString *key, BOOL on, id target) {
  NSMenuItem *it = [[NSMenuItem alloc] initWithTitle:title action:action keyEquivalent:key];
  it.target = target;
  it.enabled = on;
  return it;
}
// Enabled by EditCore state: the input's menu with a session, otherwise only static text's "Copy" (with a static selection); no menu when neither (TS contextmenu as usual)
- (NSMenu *)menuForEvent:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
  uint32_t m = lith_edit_menu_state();
  if (m == 0) return nil;
  NSMenu *menu = [[NSMenu alloc] initWithTitle:@""];
  menu.autoenablesItems = NO;
  if (m & MENU_FIELD) {
    [menu addItem:menu_item(@"Undo", @selector(undo:), @"z", (m & MENU_UNDO) != 0, self)];
    [menu addItem:menu_item(@"Redo", @selector(redo:), @"Z", (m & MENU_REDO) != 0, self)];
    [menu addItem:[NSMenuItem separatorItem]];
    [menu addItem:menu_item(@"Cut", @selector(cut:), @"x", (m & MENU_CUT) != 0, self)];
    [menu addItem:menu_item(@"Copy", @selector(copy:), @"c", (m & MENU_COPY) != 0, self)];
    [menu addItem:menu_item(@"Paste", @selector(paste:), @"v", (m & MENU_PASTE) != 0, self)];
    [menu addItem:[NSMenuItem separatorItem]];
    [menu addItem:menu_item(@"Select All", @selector(selectAll:), @"a", (m & MENU_SELECT_ALL) != 0, self)];
  } else {
    [menu addItem:menu_item(@"Copy", @selector(copy:), @"c", (m & MENU_COPY) != 0, self)];
  }
  return menu;
}
- (void)keyUp:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
#if defined(LITH_OS_TESTER)
  TESTER_EVENT(e, LITH_INGRESS_KEY, mods_of(e.modifierFlags));
#endif
  DROP_REAL(e);
  __weak LithMacView *weakSelf = self;
  if ([self hold:NO then:^{ [weakSelf key:e down:NO]; }]) return;
  [self key:e down:NO];
}
// Modifier keys pressed and released on their own (the modifier state of the UI relies on keydown / keyup of modifiers)
- (void)flagsChanged:(NSEvent *)e {
  LITH_SESSION_SCOPE(self.session);
#if defined(LITH_OS_TESTER)
  TESTER_EVENT(e, LITH_INGRESS_KEY, mods_of(e.modifierFlags));
#endif
  DROP_REAL(e);
  [self modifiers:e.modifierFlags];
}
// Behind the keys that wait, like keyUp:, so that the app sees them in the order they happened.
- (void)modifiers:(NSEventModifierFlags)now {
  __weak LithMacView *weakSelf = self;
  if ([self hold:NO then:^{ [weakSelf modifiers:now]; }]) return;
  LITH_SESSION_SCOPE(self.session);
  static const struct {
    NSEventModifierFlags flag;
    uint32_t key;
  } m[] = {{NSEventModifierFlagShift, K_SHIFT}, {NSEventModifierFlagControl, K_CONTROL}, {NSEventModifierFlagOption, K_ALT}, {NSEventModifierFlagCommand, K_META}};
  for (int i = 0; i < 4; i++) {
    BOOL was = (self.lastFlags & m[i].flag) != 0, is = (now & m[i].flag) != 0;
    if (was != is) lith_platform_input(is ? IN_KEYDOWN : IN_KEYUP, m[i].key, mods_of(now), 0, 0);
  }
  self.lastFlags = now;
}
@end

// A binary semaphore coalesces display ticks. No caller holds a mutex while
// waiting, and a suspended clock is measured from its first wake on resume.
@interface LithVsync : NSObject {
 @public
  _Atomic(bool) pending;
  _Atomic(bool) paused;
  _Atomic(uint64_t) lastWake;
  _Atomic(uint64_t) wakeSeq;
  _Atomic(bool) displayTick;
}
@property(strong) dispatch_semaphore_t signal;
@property(atomic) BOOL stop;
@property double cap;
@end
@implementation LithVsync
- (instancetype)init {
  if ((self = [super init])) _signal = dispatch_semaphore_create(0);
  return self;
}
- (void)tick:(CADisplayLink *)link {
#if defined(LITH_OS_TESTER)
  tester_tick();
#endif
  if (atomic_load(&paused)) return;
  atomic_store_explicit(&displayTick, true, memory_order_release);
  if (!atomic_exchange(&pending, true)) dispatch_semaphore_signal(_signal);
}
@end
// Accessibility: the window's focused element is forwarded to the content view (answered by the adapter layer), as accesskit_macos add_focus_forwarder_to_window_class
@interface LithWindow : NSWindow
@end
@implementation LithWindow
- (id)accessibilityFocusedUIElement {
  return [self.contentView accessibilityFocusedUIElement];
}
@end

@class LithCtx;
@interface LithWindowDelegate : NSObject <NSWindowDelegate>
@property(weak) LithCtx *ctx;
@end


@interface LithCtx : NSObject {
 @public
  Probe input;
  LithViewMetrics lastMetrics;
  BOOL hasMetrics;
  _Atomic(uint32_t) stateStatus;
}
@property(strong) NSWindow *window;
@property(strong) NSView *container;
@property(strong) LithMacView *view;
@property(strong) LithWindowDelegate *delegate;
@property(strong) CAMetalLayer *layer;
@property(atomic) double scale;
@property BOOL forcedScale;
@property BOOL customTitleBar;
@property uint8_t targetState;
@property(strong) LithVsync *vsync;
@property(strong) CADisplayLink *link;
@property(strong) NSTimer *probes;
@property(strong) NSTimer *settle;
@property(atomic) double maxFps;
@property(atomic) BOOL visible;
@property BOOL retiring;
@end
@implementation LithCtx
@end
static BOOL closing(LithCtx *c) { return !c || c.retiring; }
static BOOL background_mode(void) {
  const char *how = getenv("LITH_UI_WINDOW");
  return how != NULL && strcmp(how, "background") == 0;
}
static uint8_t window_state_of(NSWindow *win) {
  if (win.isMiniaturized) return 2;
  if ((win.styleMask & NSWindowStyleMaskFullScreen) != 0) return 3;
  return win.isZoomed ? 1 : 0;
}
// What the three buttons of the system take of a title bar that the program draws: nothing in full screen, where the system has a
// bar of its own that comes from the top edge. There is the same space behind the last button as before the first.
static void title_bar_metrics(LithCtx *c, float *left, float *height) {
  NSWindow *win = c.window;
  *left = *height = 0;
  if (!c.customTitleBar || window_state_of(win) == 3) return;
  NSButton *first = [win standardWindowButton:NSWindowCloseButton], *last = [win standardWindowButton:NSWindowZoomButton];
  *left = (float)ceil(NSMinX([first convertRect:first.bounds toView:nil]) + NSMaxX([last convertRect:last.bounds toView:nil]));
  *height = (float)ceil(NSHeight(win.frame) - NSMaxY(win.contentLayoutRect));
}
static void update_rate(LithCtx *c) {
  if (!c.link) return;
  float max = fmin(c.vsync.cap,c.maxFps);
  c.link.preferredFrameRateRange = CAFrameRateRangeMake(fmin(max,max >= 120 ? 80 : 60), max, max);
}
// The size has not changed for a while, and no drag holds it: frames go to the screen by themselves again.
static void settle_size(LithCtx *c) {
  NSDate *then = [NSDate dateWithTimeIntervalSinceNow:0.2];
  if (c.settle.valid) { c.settle.fireDate = then; return; }
  __weak LithCtx *weak = c;
  c.settle = [[NSTimer alloc] initWithFireDate:then interval:0.05 repeats:YES block:^(NSTimer *timer) {
    LithCtx *ctx = weak;
    if (ctx && !ctx.retiring) {
      if (ctx.view.inLiveResize || !LDPTransactional(ctx.layer, NO)) return;
      lith_size_settled(ctx.view.session);
      lith_picture_lost(ctx.view.session);
    }
    [timer invalidate];
  }];
  [NSRunLoop.mainRunLoop addTimer:c.settle forMode:NSRunLoopCommonModes];
}
// The new frame of the window waits for its picture, so that one transaction shows both.
static void follow_size(LithCtx *c) {
  uint64_t seq = c.visible ? lith_size_due(c.view.session) : 0;
  if (!seq) {
    lith_mac_wake_vsync((__bridge void *)c);
    return;
  }
  if (LDPTransactional(c.layer, YES)) LDPShowSize(c.layer, c.view.session, seq);
  else lith_picture_lost(c.view.session);
  settle_size(c);
}
static void publish_metrics(LithCtx *c) {
  if (!c || c.retiring || !c.vsync) return;
  LithMacView *v = c.view;
  NSEdgeInsets safe = v.safeAreaInsets;
  NSSize size = v.bounds.size;
  NSString *scheme = [v.effectiveAppearance bestMatchFromAppearancesWithNames:@[NSAppearanceNameAqua, NSAppearanceNameDarkAqua]];
  NSWorkspace *workspace = NSWorkspace.sharedWorkspace;
  float tbLeft = 0.0f, tbHeight = 0.0f;
  title_bar_metrics(c, &tbLeft, &tbHeight);
  LithViewMetrics metrics = {
      .width=size.width, .height=size.height, .scale=c.scale, .fps=fmin(c.vsync.cap, c.maxFps),
      .safe={safe.top, safe.right, safe.bottom, safe.left}, .textScale=1,
      .dark=[scheme isEqualToString:NSAppearanceNameDarkAqua],
      .highContrast=workspace.accessibilityDisplayShouldIncreaseContrast,
      .reduceMotion=workspace.accessibilityDisplayShouldReduceMotion, .foreground=c.visible,
      .primaryPointer=0, .canHover=true,
      .windowState=c.container ? (uint8_t)0 : window_state_of(c.window),
      .titleBarLeft=tbLeft, .titleBarHeight=tbHeight
  };
  // Ignore trailing struct padding after the last field.
  const size_t bytes = offsetof(LithViewMetrics, titleBarHeight) + sizeof(metrics.titleBarHeight);
  if (c->hasMetrics && memcmp(&c->lastMetrics, &metrics, bytes) == 0) return;
  memcpy(&c->lastMetrics, &metrics, sizeof(metrics));
  c->hasMetrics = YES;
  lith_metrics_view(v.session, metrics);
  // Wakes the renderer, but not before it knows whether Main waits: a picture of the old size would only be in the way.
  follow_size(c);
}
// Publish desired scale only. The drawable and child layer switch on a matching commit.
static void apply_backing(LithCtx *c, double s) {
  if (!(s > 0) || s == c.scale) return;
  c.scale = s;
  publish_metrics(c);
}

// The screen's maximum frame rate (ProMotion is 120); 60 when unavailable
static double screen_fps(NSWindow *w) {
  NSScreen *sc = w.screen != nil ? w.screen : NSScreen.mainScreen;
  NSInteger f = sc != nil ? sc.maximumFramesPerSecond : 0;
  return f > 0 ? (double)f : 60.0;
}

// Main owns only the FIFO of as-yet unclaimed mounts. A live mount is
// addressed by its container and owns no host window delegate.
static char mountKey;
static NSMutableOrderedSet<NSView *> *pendingMounts;
static void retire(LithCtx *c) {
  if (!c || c.retiring) return;
  atomic_store(&c->stateStatus, 0);
  c.retiring = YES;
  c.visible = NO;
  [c.view dropHeld];
  LDPInvalidate(c.layer);
  if (c.container) [c.view removeFromSuperview];
  else [c.window orderOut:nil];
  lith_session_close(c.view.session);
}
int lith_mac_mount(void *container) {
  if (!pthread_main_np() || !container) return 0;
  NSView *v = (__bridge NSView *)container;
  if (!v.window || objc_getAssociatedObject(v, &mountKey) || [pendingMounts containsObject:v]) return 0;
  if (!lith_darwin_register_main()) return 0;
  if (!pendingMounts) pendingMounts = [NSMutableOrderedSet new];
  [pendingMounts addObject:v];
  return 1;
}
int lith_mac_unmount(void *container) {
  if (!pthread_main_np() || !container) return 0;
  NSView *v = (__bridge NSView *)container;
  if ([pendingMounts containsObject:v]) {
    [pendingMounts removeObject:v];
    return 1;
  }
  LithWindowDelegate *delegate = objc_getAssociatedObject(v, &mountKey);
  if (!delegate.ctx || delegate.ctx.retiring) return 0;
  retire(delegate.ctx);
  return 1;
}

// The next step to `targetState`. A window comes out of the Dock or of full screen before anything else, and only zooming is over
// when the call returns: for the others the delegate hears of the end and takes the next step (`stepped:`).
static void step_state(LithCtx *c) {
  NSWindow *win = c.window;
  uint8_t now = window_state_of(win), target = c.targetState;
  if (now != target) {
    if (now == 2) return [win deminiaturize:nil];
    if (now == 3 || target == 3) return [win toggleFullScreen:nil];
    if (target == 2) return [win miniaturize:nil];
    [win zoom:nil];
  }
  atomic_store(&c->stateStatus, 1);
}

@interface LithWindowDelegate (Watched)
- (void)windowDidChangeScreen:(NSNotification *)n;
- (void)windowDidChangeOcclusionState:(NSNotification *)n;
- (void)windowDidBecomeKey:(NSNotification *)n;
- (void)windowDidResignKey:(NSNotification *)n;
@end
// A mounted view does not own its window's delegate: it hears the window through notifications.
static void watch_window(LithWindowDelegate *d, NSWindow *w) {
  NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
  [nc addObserver:d selector:@selector(windowWillClose:) name:NSWindowWillCloseNotification object:w];
  [nc addObserver:d selector:@selector(windowDidChangeBackingProperties:) name:NSWindowDidChangeBackingPropertiesNotification object:w];
  [nc addObserver:d selector:@selector(windowDidChangeScreen:) name:NSWindowDidChangeScreenNotification object:w];
  [nc addObserver:d selector:@selector(windowDidChangeOcclusionState:) name:NSWindowDidChangeOcclusionStateNotification object:w];
  [nc addObserver:d selector:@selector(windowDidBecomeKey:) name:NSWindowDidBecomeKeyNotification object:w];
  [nc addObserver:d selector:@selector(windowDidResignKey:) name:NSWindowDidResignKeyNotification object:w];
}
// The mounted view is in another window now, or in none: what it heard of the old one ends, and the new one says what it is.
static void follow_window(LithCtx *c, NSWindow *w) {
  if (!c || !c.container || c.retiring || w == c.window) return;
  BOOL wasKey = c.window.isKeyWindow;
  [NSNotificationCenter.defaultCenter removeObserver:c.delegate];
  c.window = w;
  if (wasKey != w.isKeyWindow) {
    if (w.isKeyWindow) [c.delegate windowDidBecomeKey:nil];
    else [c.delegate windowDidResignKey:nil];
  }
  if (w) watch_window(c.delegate, w);
  // In no window there is no scale or screen to take over, and nothing is seen.
  [c.delegate windowDidChangeOcclusionState:nil];
  if (w) [c.delegate windowDidChangeScreen:nil];
}

@implementation LithWindowDelegate
- (void)windowWillClose:(NSNotification *)notification { retire(self.ctx); }
- (BOOL)windowShouldClose:(NSWindow *)sender {
  // Keep the layer, display link and window live while the owner decides.
  LithCtx *c = self.ctx;
  if (c && !c.retiring) {
    lith_session_request_close(c.view.session);
    lith_mac_wake_vsync((__bridge void *)c);
  }
  return NO;
}
// Screen or resolution change
- (void)windowDidChangeBackingProperties:(NSNotification *)n {
  LithCtx *c = self.ctx;
  if (c == nil || c.forcedScale) return;
  apply_backing(c, c.window.backingScaleFactor);
}
// Fully covered by another window / visible again: while covered WindowServer does not composite the window, drawables are not returned and nextDrawable waits a full second
- (void)windowDidChangeOcclusionState:(NSNotification *)n {
  LithCtx *c = self.ctx;
  if (c == nil) return;
  BOOL v = (c.window.occlusionState & NSWindowOcclusionStateVisible) != 0;
  if (v != c.visible && lith_ui_debug_backend()) fprintf(stderr, "lith: lapis: window %s\n", v ? "visible" : "occluded");
  if (c.retiring) return;
  if (v != c.visible && c.vsync) atomic_store(&c.vsync->lastWake, 0);
  c.visible = v;
  publish_metrics(c);
  LDPConfigure(c.layer, v, c.layer.presentsWithTransaction);
  if (v) lith_mac_wake_vsync((__bridge void *)c);
}
// Key window (no caret is drawn without keyboard focus)
- (void)windowDidBecomeKey:(NSNotification *)n {
  LithMenuFocus(self.ctx.layer, YES);
  LITH_SESSION_SCOPE(self.ctx.view.session);
  [self.ctx.view hideCursor:self.ctx.view.cursorNone];
  lith_edit_window_key(1);
  lith_a11y_window_focus(1);
}
- (void)windowDidResignKey:(NSNotification *)n {
  LithMenuFocus(self.ctx.layer, NO);
  LITH_SESSION_SCOPE(self.ctx.view.session);
  [self.ctx.view hideCursor:NO];
  lith_edit_window_key(0);
  // A modifier let go in another app is not reported to us. After the keys that were down: they were pressed under it.
  [self.ctx.view modifiers:0];
  [self.ctx.view syncReleasedButtons:nil];
  lith_a11y_window_focus(0);
}
- (void)windowDidChangeScreen:(NSNotification *)n {
  LithCtx *c = self.ctx;
  if (c == nil) return;
  c.maxFps = screen_fps(c.window);
  update_rate(c);
  if (!c.forcedScale) apply_backing(c, c.window.backingScaleFactor);
  publish_metrics(c);
}
// Zooming changes the state after the view has its size.
- (void)windowDidResize:(NSNotification *)n { publish_metrics(self.ctx); }
// A step of `step_state` that AppKit took in its own time has ended.
- (void)stepped:(BOOL)done {
  LithCtx *c = self.ctx;
  if (closing(c)) return;
  // Out of the Dock or out of full screen, AppKit puts the window in front.
  if (background_mode() && c.window.isVisible) [c.window orderBack:nil];
  if (atomic_load(&c->stateStatus) == 3) {
    if (done) step_state(c);
    else atomic_store(&c->stateStatus, 0);
  }
  publish_metrics(c);
  // The program may wait for the end of a change that no metric shows.
  lith_session_wake(c.view.session);
}
- (void)windowDidMiniaturize:(NSNotification *)n { [self stepped:YES]; }
- (void)windowDidDeminiaturize:(NSNotification *)n { [self stepped:YES]; }
- (void)windowDidEnterFullScreen:(NSNotification *)n { [self stepped:YES]; }
- (void)windowDidExitFullScreen:(NSNotification *)n { [self stepped:YES]; }
- (void)windowDidFailToEnterFullScreen:(NSWindow *)window { [self stepped:NO]; }
- (void)windowDidFailToExitFullScreen:(NSWindow *)window { [self stepped:NO]; }
@end

// ───────── Platform functions of text input (Rust → platform, main thread) ─────────
static void te_invalidate(void) {
  LithMacView *v = current_view();
  if (v != nil) [v.inputContext invalidateCharacterCoordinates];
}
static void te_discard(void) {
  LithMacView *v = current_view();
  if (v != nil) [v.inputContext discardMarkedText];
}
#include "word_range.h"
static void te_blink_period(double *on, double *off) {
  NSUserDefaults *d = [NSUserDefaults standardUserDefaults];
  double a = [d doubleForKey:@"NSTextInsertionPointBlinkPeriodOn"], b = [d doubleForKey:@"NSTextInsertionPointBlinkPeriodOff"];
  *on = a > 0 ? a : 500;
  *off = b > 0 ? b : 500;
}
// Pasteboard slots are NULL on macOS so text editing routes through `macos_clipboard::system()`
// and shares its mutex with `@lapisui/clipboard` (NSPasteboard.generalPasteboard is not thread-safe).
static const LithEditPlatform k_edit_platform = {3, te_invalidate, te_discard, NULL, NULL, te_word_range, te_blink_period, NULL};

// ───────── Platform functions of accessibility (Rust → platform, main thread) ─────────
// aria-live: system announcement. assertive interrupts (High), polite queues (Medium)
static void ax_announce(const uint8_t *text, size_t len, int assertive) {
  @autoreleasepool {
    NSString *s = [[NSString alloc] initWithBytes:text length:len encoding:NSUTF8StringEncoding];
    if (s == nil) return;
    id target = current_view() != nil && current_view().window != nil ? (id)current_view().window : (id)NSApp;
    if (target == nil) return;
    NSAccessibilityPostNotificationWithUserInfo(target, NSAccessibilityAnnouncementRequestedNotification, @{
      NSAccessibilityAnnouncementKey : s,
      NSAccessibilityPriorityKey : @(assertive ? NSAccessibilityPriorityHigh : NSAccessibilityPriorityMedium),
    });
  }
}

void lith_mac_drain_replies(void) { [current_view() drainKeyReplies]; }
static void ax_timer(int on) {
  LithMacView *v = current_view();
  [v.axTimer invalidate];
  v.axTimer = nil;
  if (!on || !v) return;
  __weak LithMacView *weak = v;
  v.axTimer = [NSTimer timerWithTimeInterval:0.1 repeats:YES block:^(NSTimer *timer) {
    LithMacView *view = weak;
    if (!view) { [timer invalidate]; return; }
    LITH_SESSION_SCOPE(view.session);
    lith_a11y_drain();
  }];
  [[NSRunLoop mainRunLoop] addTimer:v.axTimer forMode:NSRunLoopCommonModes];
}
static const LithA11yPlatform k_a11y_platform = {1, ax_announce, lith_mac_wake_ax, ax_timer};
static void test_input_step(LithCtx *c, Probe *p);

static void start_probes(LithCtx *c) {
#if !LITH_UI_TEST_PROBES
  return;
#endif
  if (!test_input_on()) return;
  __weak LithCtx *weak = c;
  c.probes = [NSTimer timerWithTimeInterval:1.0/120 repeats:YES block:^(NSTimer *timer) {
    LithCtx *ctx = weak;
    if (!ctx || ctx.retiring) { [timer invalidate]; return; }
    LITH_SESSION_SCOPE(ctx.view.session);
    test_input_step(ctx, &ctx->input);
  }];
  [[NSRunLoop mainRunLoop] addTimer:c.probes forMode:NSRunLoopCommonModes];
}
// Starts the display clock (main thread, after the window is created): the view's CADisplayLink is attached to the RunLoop of the lith-vsync thread. A background window (orderBack) is on screen too,
// so the display link runs without bringing the window forward. Before macOS 14 there is no NSView.displayLink: none is made and the compositor thread sleeps by period (lith_mac_wait_vsync)
static void start_vsync(LithCtx *c, NSView *v) {
  LithVsync *vs = [[LithVsync alloc] init];
  double cap = 120;
  const char *mf = getenv("LITH_UI_MAX_FPS");
  if (mf != NULL && atof(mf) >= 1 && atof(mf) < cap) cap = atof(mf);
  vs.cap = cap;
  c.vsync = vs;
  c.maxFps = screen_fps(c.window);

  if (@available(macOS 14.0, *)) {
    CADisplayLink *l = [v displayLinkWithTarget:vs selector:@selector(tick:)];

    c.link = l;
    update_rate(c);
    NSThread *t = [[NSThread alloc] initWithBlock:^{
      @autoreleasepool {
        [l addToRunLoop:[NSRunLoop currentRunLoop] forMode:NSRunLoopCommonModes];
      }
      while (!vs.stop) {
        @autoreleasepool {
          [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.25]];
        }
      }
    }];
    t.name = @"lith-vsync";
    t.qualityOfService = NSQualityOfServiceUserInteractive;
    [t start];
  }
}

// A mounted surface borrows its container's window. Only its owner may rename or raise it.
static NSWindow *owned_window(LithCtx *c) {
  return closing(c) || c.container ? nil : c.window;
}

int lith_mac_set_title(void *ctx, const uint8_t *bytes, size_t len) {
  NSWindow *win = owned_window((__bridge LithCtx *)ctx);
  if (!win) return 0;
  NSString *title = [[NSString alloc] initWithBytes:bytes length:len encoding:NSUTF8StringEncoding];
  if (!title) return 0;
  win.title = title;
  [NSApp changeWindowsItem:win title:title filename:NO];
  return 1;
}

static BOOL bring_forward(NSWindow *win) {
  if (win.isMiniaturized) [win deminiaturize:nil];
  [win makeKeyAndOrderFront:nil];
  [NSApp activate];
  return NSApp.isActive;
}

static int activate_window(LithCtx *c, bool user_action, BOOL (^front)(NSWindow *), dispatch_block_t attention) {
  NSWindow *win = owned_window(c);
  if (!win) return 0;
  // Activation is cooperative. AppKit cancels an outstanding attention request when the app becomes active.
  if (!user_action || !front(win)) attention();
  return 1;
}

int lith_mac_activate(void *ctx, bool user_action) {
  return activate_window((__bridge LithCtx *)ctx, user_action, ^BOOL(NSWindow *win) {
    return bring_forward(win);
  }, ^{
    [NSApp requestUserAttention:NSInformationalRequest];
  });
}

uint32_t lith_mac_state_status(void *ctx) { return atomic_load(&((__bridge LithCtx *)ctx)->stateStatus); }

// 0 refused, 1 done, 3 under way: `lith_mac_state_status` says how it ends.
uint32_t lith_mac_set_state(void *ctx, uint8_t target) {
  LithCtx *c = (__bridge LithCtx *)ctx;
  if (!owned_window(c) || target > 3) return 0;
  c.targetState = target;
  // A change that is under way goes on to the new state from where it ends.
  if (atomic_exchange(&c->stateStatus, 3) != 3) step_state(c);
  publish_metrics(c);
  return atomic_load(&c->stateStatus);
}

int lith_mac_resize(void *ctx, int w, int h) {
  LithCtx *c = (__bridge LithCtx *)ctx;
  NSWindow *win = owned_window(c);
  if (!win || w <= 0 || h <= 0) return 0;
  if (window_state_of(win) >= 2) return 1;
  NSRect oldFrame = win.frame;
  NSRect newFrame = [win frameRectForContentRect:NSMakeRect(0, 0, w, h)];
  newFrame.origin.x = oldFrame.origin.x;
  newFrame.origin.y = NSMaxY(oldFrame) - NSHeight(newFrame);
  [win setFrame:newFrame display:win.isVisible];
  publish_metrics(c);
  return 1;
}

// What the user chose in the settings of the Dock for a double click on a title bar.
static void title_bar_double_click(LithCtx *c, NSString *action) {
  NSWindow *win = c.window;
  if ([action isEqualToString:@"None"] || window_state_of(win) == 3) return;
  if ([action isEqualToString:@"Minimize"]) [win miniaturize:nil];
  else [win zoom:nil];
  publish_metrics(c);
}

// 0: the title bar is the system's, or the program asks for a menu of the window, which macOS does not have.
int lith_mac_title_bar(void *ctx, uint32_t ask) {
  LithCtx *c = (__bridge LithCtx *)ctx;
  if (!owned_window(c) || !c.customTitleBar || ask != 0) return 0;
  LithMacView *v = c.view;
  NSEvent *press = v.lastLeftDown;
  v.lastLeftDown = nil;
  const uint32_t primary = 1u << LITH_BTN_PRIMARY;
  const BOOL held = (v.downButtons & primary) != 0;
  if (held) {
    // AppKit keeps the release of a button that drags the window.
    v.downButtons &= ~primary;
    LITH_SESSION_SCOPE(v.session);
    lith_platform_input(IN_CANCEL, LITH_BTN_PRIMARY, 0, -1, -1);
  }
  // A quick second click may be over before the program asks; a drag needs the button.
  if (press.clickCount >= 2) title_bar_double_click(c, [NSUserDefaults.standardUserDefaults stringForKey:@"AppleActionOnDoubleClick"]);
  else if (press && held) [c.window performWindowDragWithEvent:press];
  return 1;
}

void *lith_mac_open(int w, int h, uint32_t clear, bool custom_title_bar, int *error) {
  if (w <= 0 || h <= 0) { *error = LITH_OPEN_ERR_EMPTY_SIZE; return NULL; }
  if (![NSThread isMainThread]) { *error = LITH_OPEN_ERR_NOT_MAIN_THREAD; return NULL; }
  @autoreleasepool {
    id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
    if (dev == nil) { *error = LITH_OPEN_ERR_NO_METAL; return NULL; }
    [NSApplication sharedApplication];

    NSView *container = pendingMounts.firstObject;
    if (container && !container.window) { *error = LITH_OPEN_ERR_WINDOW_ALLOC; return NULL; }
    if (!container && !NSApp.isRunning) [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    // No display (headless host, no logged-in graphical session): the window would never be composited, so report failure
    if (NSScreen.screens.count == 0) { *error = LITH_OPEN_ERR_NO_DISPLAY; return NULL; }
    LithCtx *c = [[LithCtx alloc] init];
    c.customTitleBar = !container && custom_title_bar;
    NSRect r = NSMakeRect(0, 0, w, h);
    NSWindowStyleMask mask = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable;
    if (c.customTitleBar) mask |= NSWindowStyleMaskFullSizeContentView;
    NSWindow *win = container.window ?: [[LithWindow alloc] initWithContentRect:r
                                                styleMask:mask
                                                  backing:NSBackingStoreBuffered
                                                    defer:NO];
    c.delegate = [[LithWindowDelegate alloc] init];
    LithMacView *v = [[LithMacView alloc] initWithFrame:r];
    v.wantsLayer = YES;
    v.surface = c;
    v.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    v.layer.masksToBounds = YES;
    [NSWorkspace.sharedWorkspace.notificationCenter addObserver:v selector:@selector(accessibilityOptionsChanged:)
        name:NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification object:nil];
    c.view = v;
    if (!container) {
      win.releasedWhenClosed = NO;
      win.animationBehavior = NSWindowAnimationBehaviorNone;
      win.collectionBehavior |= NSWindowCollectionBehaviorFullScreenPrimary;
      if (c.customTitleBar) {
        win.titlebarAppearsTransparent = YES;
        win.titleVisibility = NSWindowTitleHidden;
      }
      win.title = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleDisplayName"] ?: NSProcessInfo.processInfo.processName;
      win.delegate = c.delegate;
      win.contentView = v;
      win.acceptsMouseMovedEvents = YES;
      [win makeFirstResponder:v];
    }
    // Retina: the drawable is in device pixels (points × backingScaleFactor) and the compositor thread draws scaled up; LITH_UI_SCALE=<n> forces it (tests use 1)
    double scale = win.backingScaleFactor > 0 ? win.backingScaleFactor : 1.0;
    const char *force = getenv("LITH_UI_SCALE");
    if (force != NULL && atof(force) > 0) {
      scale = atof(force);
      c.forcedScale = YES;
    }

    if (!isfinite(scale) || w * scale > LITH_MAX_DRAWABLE_DIM || h * scale > LITH_MAX_DRAWABLE_DIM) { *error = LITH_OPEN_ERR_EMPTY_SIZE; return NULL; }
    int dw = (int)lround(w * scale), dh = (int)lround(h * scale);
    c.scale = scale;
    // Keep the last committed image pinned at its own point size. AppKit
    // resizes the clipping parent and exposed space shows the app clear color.
    CAMetalLayer *layer = [CAMetalLayer layer];
    layer.frame = v.bounds;
    layer.autoresizingMask = kCALayerMinYMargin;
    layer.contentsGravity = kCAGravityTopLeft;
    [v.layer addSublayer:layer];
    layer.device = dev;
    layer.pixelFormat = MTLPixelFormatBGRA8Unorm;
    layer.framebufferOnly = NO;
    layer.opaque = YES;
    layer.contentsScale = scale;
    layer.drawableSize = CGSizeMake(dw, dh);
    layer.magnificationFilter = kCAFilterNearest;
    c.layer = layer;
    c.window = win;
    c.container = container;
    if (container) {
      [pendingMounts removeObject:container];
      objc_setAssociatedObject(container, &mountKey, c.delegate, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
      watch_window(c.delegate, win);
      v.frame = container.bounds;
      [container addSubview:v];
    } else {
      [win center];
      // LITH_UI_WINDOW=background opens behind other windows, without activating the app: automated runs must not steal focus.
      if (background_mode()) {
        [win orderBack:nil];
      } else {
        [win makeKeyAndOrderFront:nil];
        [NSApp activateIgnoringOtherApps:YES];
      }
    }

#if defined(LITH_OS_TESTER)
    tester_open(v);
#endif
    c.delegate.ctx = c;
    c.visible = !container || (win.occlusionState & NSWindowOcclusionStateVisible) != 0;
    LDPConfigure(layer, c.visible, NO);
    LithEffectsAttach(layer, v);
    LDPClear(layer,clear);
    v.layer.backgroundColor = layer.backgroundColor;
    start_vsync(c,v);
    publish_metrics(c);
    lith_mac_bind_view((__bridge void *)v);
    start_probes(c);
    if (!container) lith_mac_window_ready();

    // Text input: register the platform function table; TS learns through editPlatform() of lith:native:lapis that there is a real platform
    lith_edit_register_platform(&k_edit_platform);
    lith_edit_window_key(win.isKeyWindow ? 1 : 0);
    // Accessibility: the adapter layer is inactive now (no cost without a screen reader) and activates on the first query of the view
    lith_a11y_register_platform(&k_a11y_platform);
    lith_a11y_attach((__bridge void *)v, win.isKeyWindow ? 1 : 0);
    return (__bridge_retained void *)c;
  }
}

// Device pixels per point of the window
double lith_mac_scale(void *ctx) {
  if (ctx == NULL) return 1.0;
  LithCtx *c = (__bridge LithCtx *)ctx;
  return c.scale;
}

// The window's CAMetalLayer (the Metal backend draws straight into its drawable; ownership not transferred; valid until the window closes)
// Whether the window is visible (not fully covered): 1; at 0 the compositor thread does not draw into the drawable
int lith_mac_visible(void *ctx) {
  if (ctx == NULL) return 0;
  LithCtx *c = (__bridge LithCtx *)ctx;
  return c.visible ? 1 : 0;
}

void *lith_mac_layer(void *ctx) {
  if (ctx == NULL) return NULL;
  LithCtx *c = (__bridge LithCtx *)ctx;
  return (__bridge_retained void *)c.layer;
}

// Current frame rate target: min(screen maximum, cap of 120 / LITH_UI_MAX_FPS)
double lith_mac_fps(void *ctx) {
  if (ctx == NULL) return 60;
  LithCtx *c = (__bridge LithCtx *)ctx;
  double f = c.maxFps, cap = c.vsync != nil ? c.vsync.cap : 120;
  return f < cap ? f : cap;
}

uint64_t lith_mac_vsync_wake_seq(void *ctx) {
  if (!ctx) return 0;
  LithCtx *c = (__bridge LithCtx *)ctx;
  LithVsync *clock = c.vsync;
  if (!clock) return 0;
  return atomic_load_explicit(&clock->wakeSeq, memory_order_seq_cst);
}

// 1 paused, 0 a wake raced the pause (render now), -1 no clock to pause (R4).
int lith_mac_try_pause_vsync(void *ctx, uint64_t expected_seq) {
  if (!ctx) return -1;
  LithCtx *c = (__bridge LithCtx *)ctx;
  LithVsync *clock = c.vsync;
  if (!clock) return -1;
  atomic_store_explicit(&clock->paused, true, memory_order_seq_cst);
  if (c.link) c.link.paused = YES;
  // Drain any stale CADisplayLink tick that fired before pause.
  while (dispatch_semaphore_wait(clock.signal, DISPATCH_TIME_NOW) == 0) {}
  atomic_store_explicit(&clock->pending, false, memory_order_seq_cst);
  // Dekker check: if ANY wake_vsync occurred since before frame() drained rings, abort sleep.
  if (atomic_load_explicit(&clock->wakeSeq, memory_order_seq_cst) != expected_seq) {
    atomic_store_explicit(&clock->paused, false, memory_order_seq_cst);
    if (c.link) c.link.paused = NO;
    atomic_store(&clock->lastWake, 0);
    return 0;
  }
  return 1;
}

void lith_mac_wake_vsync(void *ctx) {
  if (!ctx) return;
  LithCtx *c = (__bridge LithCtx *)ctx;
  LithVsync *clock = c.vsync;
  if (!clock) return;
  atomic_fetch_add_explicit(&clock->wakeSeq, 1, memory_order_seq_cst);
  if (atomic_exchange_explicit(&clock->paused, false, memory_order_seq_cst)) {
    if (c.link) c.link.paused = NO;
    atomic_store(&clock->lastWake, 0);
  }
  if (!atomic_exchange_explicit(&clock->pending, true, memory_order_seq_cst)) dispatch_semaphore_signal(clock.signal);
}

int lith_mac_take_vsync_tick(void *ctx) {
  if (!ctx) return 1;
  LithCtx *c = (__bridge LithCtx *)ctx;
  LithVsync *clock = c.vsync;
  if (!clock) return 1;
  return atomic_exchange_explicit(&clock->displayTick, false, memory_order_acq_rel) ? 1 : 0;
}

double lith_mac_wait_vsync(void *ctx, int64_t limit_ns, int *expired) {
  LithCtx *c = (__bridge LithCtx *)ctx;
  LithVsync *clock = c.vsync;
  uint64_t period = 1e9 / lith_mac_fps(ctx);
  if (clock.stop) return 0;
  bool paused = atomic_load_explicit(&clock->paused, memory_order_seq_cst);
  dispatch_time_t timeout = !paused ? dispatch_time(DISPATCH_TIME_NOW, period)
      : limit_ns < 0 ? DISPATCH_TIME_FOREVER : dispatch_time(DISPATCH_TIME_NOW, limit_ns);
  for (;;) {
    if (dispatch_semaphore_wait(clock.signal, timeout) != 0 && paused) {
      // A racing wake owns its signal and pending bit for the next wait.
      *expired = 1;
      return 0;
    }
    atomic_store_explicit(&clock->pending, false, memory_order_seq_cst);
    // A display tick already in flight at pause may have signalled after the drain.
    if (!paused || clock.stop || !atomic_load_explicit(&clock->paused, memory_order_seq_cst)) break;
  }
  uint64_t now = clock_gettime_nsec_np(CLOCK_MONOTONIC);
  uint64_t previous = atomic_exchange(&clock->lastWake, now);
  return clock.stop ? 0 : (previous ? now - previous : period) * 1e-6;
}

void lith_mac_close(void *ctx) {
  if (!ctx) return;
  @autoreleasepool {
    LithCtx *c = (__bridge_transfer LithCtx *)ctx;
    LITH_SESSION_SCOPE(c.view.session);
#if defined(LITH_OS_TESTER)
    tester_close(c.view);
#endif
    if (!c.retiring) LDPInvalidate(c.layer);
    atomic_store(&c->stateStatus, 0);
    c.retiring = YES;
    [c.view dropHeld];
    LithEffectsDetach(c.layer);
    [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:c.view];
    [c.probes invalidate];
    [c.settle invalidate];
    [c.view.axTimer invalidate];
    [c.view hideCursor:NO];
    c.vsync.stop = YES;
    dispatch_semaphore_signal(c.vsync.signal);
    [c.link invalidate];
    lith_edit_register_platform(NULL);
    lith_a11y_detach();
    lith_a11y_register_platform(NULL);
    lith_mac_bind_view(NULL);
    if (c.container) {
      [NSNotificationCenter.defaultCenter removeObserver:c.delegate];
      objc_setAssociatedObject(c.container, &mountKey, nil, OBJC_ASSOCIATION_ASSIGN);
      [c.view removeFromSuperview];
      return;
    }
    c.window.delegate = nil;
    [c.window orderOut:nil];
    [c.window close];
  }
}
// NSAccessibility read-back helpers for lith_mac_a11y_selftest.
static NSString *ax_str(id el, SEL sel) {
  if (![el respondsToSelector:sel]) return @"";
  id v = ((id(*)(id, SEL))objc_msgSend)(el, sel);
  if (v == nil) return @"";
  return [v isKindOfClass:[NSString class]] ? v : [v description];
}
static id ax_find(id root, NSString *name) {
  NSMutableArray *queue = [NSMutableArray arrayWithObject:root];
  while (queue.count) {
    id el = queue[0];
    [queue removeObjectAtIndex:0];
    if (el != root && ([ax_str(el, @selector(accessibilityTitle)) isEqual:name] || [ax_str(el, @selector(accessibilityLabel)) isEqual:name])) return el;
    NSArray *kids = [el respondsToSelector:@selector(accessibilityChildren)] ? [el accessibilityChildren] : nil;
    if (kids) [queue addObjectsFromArray:kids];
  }
  return nil;
}
#if LITH_UI_TEST_PROBES
#include "macos_test_probes.inc.m"
#else
static void test_input_step(LithCtx *c, Probe *p) { (void)c; (void)p; }
#endif

// Tests only (crates/lapis/tests/a11y_mac.rs, needs no display): without opening a window, builds a LithMacView on the main thread connected to the adapter layer and reads it back through the
// NSAccessibility protocol (without a window screen frames cannot be read; only roles, names, values) and presses by name. stage 0 builds the view and queries once (activation, placeholder tree), 1 reads back and presses
// the save button, 2 discards. The result is written as lines of text; returns the bytes written
static void ax_dump_plain(id el, int depth, NSMutableString *out) {
  [out appendFormat:@"%*s%@ title=%@ value=%@\n", depth * 2, "", ax_str(el, @selector(accessibilityRole)),
                    ax_str(el, @selector(accessibilityTitle)).length > 0 ? ax_str(el, @selector(accessibilityTitle)) : ax_str(el, @selector(accessibilityLabel)),
                    ax_str(el, @selector(accessibilityValue))];
  NSArray *kids = [el respondsToSelector:@selector(accessibilityChildren)] ? [el accessibilityChildren] : nil;
  for (id k in kids) ax_dump_plain(k, depth + 1, out);
}
int lith_mac_a11y_selftest(int stage, char *out, int cap) {
  if (![NSThread isMainThread]) return -1;
  @autoreleasepool {
    NSMutableString *log = [NSMutableString string];
    if (stage == 0) {
      LithMacView *probe = [[LithMacView alloc] initWithFrame:NSMakeRect(0, 0, 200, 100)];
      lith_mac_bind_view((__bridge_retained void *)probe);
      lith_a11y_attach((__bridge void *)current_view(), 1);
      NSArray *kids = [current_view() accessibilityChildren];
      [log appendFormat:@"first %lu %@\n", (unsigned long)kids.count, kids.count > 0 ? ax_str(kids[0], @selector(accessibilityRole)) : @"-"];
    } else if (stage == 1) {
      ax_dump_plain(current_view(), 0, log);
      id el = ax_find(current_view(), @"保存");
      [log appendFormat:@"press %d\n", el != nil && [el accessibilityPerformPress] ? 1 : 0];
      id focus = [current_view() accessibilityFocusedUIElement];
      [log appendFormat:@"focused %@ %@\n", ax_str(focus, @selector(accessibilityRole)), ax_str(focus, @selector(accessibilityTitle))];
    } else {
      lith_a11y_detach();
      CFBridgingRelease(lith_mac_view());
      lith_mac_bind_view(NULL);
      [log appendString:@"detached\n"];
    }
    const char *u = log.UTF8String;
    int n = (int)strlen(u);
    if (n > cap) n = cap;
    memcpy(out, u, (size_t)n);
    return n;
  }
}

// Tests only (Rust unit tests in crates/lapis of the platform protocol layer, needs no display): without opening a window, builds a LithMacView and calls its NSTextInputClient
// methods, Cmd shortcut routing and context menu, writing results as lines (the caller has registered the handler and opened a session). Returns the bytes written
int lith_mac_text_input_selftest(char *out, int cap) {
  if (!pthread_main_np()) return -1;
  @autoreleasepool {
    // As lith_mac_open gives each view: one without a surface has lost its window and drops every key. The views do not keep it.
    __attribute__((objc_precise_lifetime)) LithCtx *surface = [[LithCtx alloc] init];
    LithMacView *v = [[LithMacView alloc] initWithFrame:NSMakeRect(0, 0, 200, 100)];
    v.surface = surface;
    NSMutableString *log = [NSMutableString string];
    NSRange r, act = NSMakeRange(0, 0);
    [log appendFormat:@"conforms %d\n", [v conformsToProtocol:@protocol(NSTextInputClient)] ? 1 : 0];
    [v insertText:@"ab" replacementRange:NSMakeRange(NSNotFound, 0)];
    [v setMarkedText:[[NSAttributedString alloc] initWithString:@"ni"] selectedRange:NSMakeRange(2, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
    r = v.markedRange;
    [log appendFormat:@"marked %lu %lu has %d\n", (unsigned long)r.location, (unsigned long)r.length, v.hasMarkedText ? 1 : 0];
    NSRect fr = [v firstRectForCharacterRange:NSMakeRange(2, 2) actualRange:&act];
    [log appendFormat:@"firstRect %.0f %.0f %.0f %.0f actual %lu %lu\n", fr.origin.x, fr.origin.y, fr.size.width, fr.size.height, (unsigned long)act.location, (unsigned long)act.length];
    [log appendFormat:@"charIndex %lu\n", (unsigned long)[v characterIndexForPoint:NSMakePoint(126, 100 - 50)]];
    [v insertText:@"你" replacementRange:NSMakeRange(NSNotFound, 0)];
    NSAttributedString *sub = [v attributedSubstringForProposedRange:NSMakeRange(0, 10) actualRange:&act];
    [log appendFormat:@"substring %@ actual %lu %lu font %d\n", sub.string, (unsigned long)act.location, (unsigned long)act.length, [sub attribute:NSFontAttributeName atIndex:0 effectiveRange:NULL] != nil ? 1 : 0];
    [v insertText:@"e" replacementRange:NSMakeRange(NSNotFound, 0)];
    [v insertText:@"é" replacementRange:NSMakeRange(3, 1)];
    [v doCommandBySelector:@selector(moveLeft:)];
    r = v.selectedRange;
    [log appendFormat:@"after moveLeft %lu %lu\n", (unsigned long)r.location, (unsigned long)r.length];
    NSEvent *cmdA = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:NSEventModifierFlagCommand timestamp:0 windowNumber:0 context:nil characters:@"a" charactersIgnoringModifiers:@"a" isARepeat:NO keyCode:kVK_ANSI_A];
    [v keyDown:cmdA];
    r = v.selectedRange;
    [log appendFormat:@"cmd-a %lu %lu\n", (unsigned long)r.location, (unsigned long)r.length];
    // A Russian layout gives `ф` at A: the same command. A French one has `q` there, which is no command, and `a` at Q. Each key has a view of its
    // own: a view keeps the keys behind a shortcut until the program has answered it, and there is none here.
    for (NSArray *k in @[@[@"ф", @(kVK_ANSI_A)], @[@"q", @(kVK_ANSI_A)], @[@"a", @(kVK_ANSI_Q)]]) {
      LithMacView *one = [[LithMacView alloc] initWithFrame:v.frame];
      one.surface = surface;
      [one doCommandBySelector:@selector(moveLeft:)];
      [one keyDown:[NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:NSEventModifierFlagCommand timestamp:0 windowNumber:0 context:nil characters:k[0] charactersIgnoringModifiers:k[0] isARepeat:NO keyCode:[k[1] unsignedShortValue]]];
      r = one.selectedRange;
      [log appendFormat:@"cmd-%@ at %@ %lu %lu\n", k[0], k[1], (unsigned long)r.location, (unsigned long)r.length];
    }
    NSMenu *menu = [v menuForEvent:cmdA];
    NSMutableString *items = [NSMutableString string];
    for (NSMenuItem *it in menu.itemArray) if (!it.isSeparatorItem) [items appendFormat:@"%@%@ ", it.title, it.enabled ? @"+" : @"-"];
    [log appendFormat:@"menu %@\n", items];
    lith_edit_begin_key();
    [v doCommandBySelector:@selector(insertNewline:)];
    [log appendFormat:@"newline result %u\n", lith_edit_end_key()];
    [v setMarkedText:@"k" selectedRange:NSMakeRange(1, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
    [v unmarkText];
    r = v.markedRange;
    [log appendFormat:@"unmarked %d\n", r.location == NSNotFound ? 1 : 0];
    const char *u = log.UTF8String;
    int n = (int)strlen(u);
    if (n > cap) n = cap;
    memcpy(out, u, (size_t)n);
    return n;
  }
}

// System pointers that exist only from macOS 15 (looked up by name, so older SDKs compile); nil (arrow) when absent
static NSCursor *system_cursor(NSString *name) {
  SEL s = NSSelectorFromString(name);
  if (![NSCursor respondsToSelector:s]) return nil;
  NSCursor *(*get)(id, SEL) = (NSCursor * (*)(id, SEL))[NSCursor methodForSelector:s];
  return get([NSCursor class], s);
}

// Mouse pointer (main thread). Values without a system counterpart take the nearest: wait / progress / help / move / all-scroll use the arrow, cell the crosshair,
// zoom-in / zoom-out the arrow before macOS 15.
@implementation LithMacView (SurfaceEffects)
- (void)lithChrome:(uint32_t)value {
  LithCtx *c = self.surface;
  if (!c || c.container || c.retiring) return;
  NSWindowStyleMask mask = c.window.styleMask & ~(NSWindowStyleMaskResizable | NSWindowStyleMaskFullSizeContentView);
  if (value & LITH_CHROME_RESIZABLE) mask |= NSWindowStyleMaskResizable;
  if (value & LITH_CHROME_TRANSPARENT_TITLEBAR) mask |= NSWindowStyleMaskFullSizeContentView;
  c.window.styleMask = mask;
  c.window.titlebarAppearsTransparent = (value & LITH_CHROME_TRANSPARENT_TITLEBAR) != 0;
  publish_metrics(c);
}
- (void)lithCursor:(uint32_t)kind {
  @autoreleasepool {
    NSCursor *c = nil;
    switch (kind) {
    case LITH_CURSOR_POINTER: c = [NSCursor pointingHandCursor]; break;
    case LITH_CURSOR_TEXT: c = [NSCursor IBeamCursor]; break;
    case LITH_CURSOR_NOT_ALLOWED:
    case LITH_CURSOR_NO_DROP: c = [NSCursor operationNotAllowedCursor]; break;
    case LITH_CURSOR_GRAB: c = [NSCursor openHandCursor]; break;
    case LITH_CURSOR_GRABBING: c = [NSCursor closedHandCursor]; break;
    case LITH_CURSOR_CROSSHAIR:
    case LITH_CURSOR_CELL: c = [NSCursor crosshairCursor]; break;
    case LITH_CURSOR_CONTEXT_MENU: c = [NSCursor contextualMenuCursor]; break;
    case LITH_CURSOR_COPY: c = [NSCursor dragCopyCursor]; break;
    case LITH_CURSOR_ALIAS: c = [NSCursor dragLinkCursor]; break;
    case LITH_CURSOR_COL_RESIZE: c = [NSCursor resizeLeftRightCursor]; break;
    case LITH_CURSOR_ROW_RESIZE: c = [NSCursor resizeUpDownCursor]; break;
    case LITH_CURSOR_ZOOM_IN: c = system_cursor(@"zoomInCursor"); break;
    case LITH_CURSOR_ZOOM_OUT: c = system_cursor(@"zoomOutCursor"); break;
    default: break;
    }
    self.cursor = c;
    self.cursorNone = kind == LITH_CURSOR_NONE;
    if (!self.window.isKeyWindow) return;
    [self hideCursor:self.cursorNone];
    [(c ?: NSCursor.arrowCursor) set];
  }
}
@end

// Main-thread window probe. The caller owns the active editable session.
int lith_mac_editable_window(void) {
  if (!pthread_main_np()) return 0;
  @autoreleasepool {
    [NSApplication sharedApplication];
    NSRect bounds = NSMakeRect(0, 0, 400, 180);
    NSWindow *w = [[NSWindow alloc] initWithContentRect:bounds styleMask:NSWindowStyleMaskTitled
                                              backing:NSBackingStoreBuffered defer:NO];
    w.releasedWhenClosed = NO;
    LithMacView *view = [[LithMacView alloc] initWithFrame:bounds];
    w.contentView = view;
    [w center];
    [w makeKeyAndOrderFront:nil];
    [w makeFirstResponder:view];
    [w display];
    NSRange none = NSMakeRange(NSNotFound, 0);
    [view setMarkedText:@"ni" selectedRange:NSMakeRange(2, 0) replacementRange:none];
    NSRange actual;
    NSRect r = [view firstRectForCharacterRange:view.markedRange actualRange:&actual];
    BOOL ok = w.visible && w.firstResponder == view && view.hasMarkedText &&
              NSEqualRanges(view.markedRange, NSMakeRange(0, 2)) && r.size.height > 0;
    [view insertText:@"你" replacementRange:none];
    [view insertText:@"👩‍💻" replacementRange:none];
    [view doCommandBySelector:@selector(deleteBackward:)];
    [view doCommandBySelector:@selector(insertNewline:)];
    ok = ok && !view.hasMarkedText && NSEqualRanges(view.selectedRange, NSMakeRange(1, 0));
    [w close];
    return ok;
  }
}

#if defined(LITH_OS_TESTER)
uint32_t tester_target_fps(NSView *view) {
  LithCtx *c = ((LithMacView *)view).surface;
  return (uint32_t)llround(fmin(c.vsync.cap, c.maxFps));
}
#endif
