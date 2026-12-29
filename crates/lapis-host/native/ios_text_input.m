#import <UIKit/UIKit.h>
#include "lith_edit_ios.h"

@implementation LapisSecureTextInputView {
  UITextField *_proxy;
  BOOL _deallocating;
}

- (BOOL)lapisProxiesTextField {
  return NO;
}

- (UITextField *)lapisProxyTextField {
  if (_deallocating || ![self lapisProxiesTextField]) return nil;
  if (_proxy == nil) _proxy = [[UITextField alloc] init];
  return _proxy;
}

// -[UIView dealloc] still asks -isKindOfClass: while removing gesture recognizers; the subclass state is already released then and must not be asked (CMP's comment).
- (void)dealloc {
  _deallocating = YES;
}

- (BOOL)isKindOfClass:(Class)aClass {
  if ([super isKindOfClass:aClass]) return YES;
  if (_deallocating) return NO;
  UITextField *proxy = [self lapisProxyTextField];
  return proxy != nil && [proxy isKindOfClass:aClass];
}

- (NSMethodSignature *)methodSignatureForSelector:(SEL)aSelector {
  NSMethodSignature *sig = [super methodSignatureForSelector:aSelector];
  if (sig == nil) sig = [[self lapisProxyTextField] methodSignatureForSelector:aSelector];
  return sig;
}

- (void)forwardInvocation:(NSInvocation *)invocation {
  UITextField *proxy = [self lapisProxyTextField];
  if (proxy != nil && [proxy respondsToSelector:invocation.selector]) {
    [invocation invokeWithTarget:proxy];
  } else {
    [super forwardInvocation:invocation];
  }
}

@end

#import "ios_input.h"
#import "keys.h"
#import "ios_edit_view.h"
#import "ios_platform_view.h"
#import "ios_keyboard.h"
#import "lith_lapis_ios.h"
#import "session.h"

void lith_edit_ios_handoff(void (*work)(void *), void *context) {
    if (NSThread.isMainThread) work(context);
    else dispatch_sync(dispatch_get_main_queue(), ^{ work(context); });
}

// Route editable text and selection handles through UITextInteraction while
// passing embedded rich-text controls and outside regions straight to canvas.
@interface LithEditScrollView : UIScrollView
@property(nonatomic, weak) LapisIOSEditView *editor;
@end
@implementation LithEditScrollView
- (UIView *)hitTest:(CGPoint)point withEvent:(UIEvent *)event {
    LapisIOSEditView *v = self.editor;
    if (!v || v.closing || v.kind == LITH_EDIT_VIEW_RESIDENT || self.hidden ||
        !self.userInteractionEnabled || ![self pointInside:point withEvent:event]) return nil;
    UIView *hit = [super hitTest:point withEvent:event];
    if (!hit || hit == self) return nil;
    if (hit != v && [hit isDescendantOfView:v]) return hit;
    return [v hitsPoint:[self convertPoint:point toView:v]] ? v : nil;
}
@end

@interface LithInputHost : NSObject
@property(weak) LithCtx *context;
@property(weak) UIView *view;
@property(strong) NSObject *keyboard;
@property(strong) NSMutableArray<dispatch_block_t> *delegateCompletions;
@property(strong) NSMutableDictionary<NSNumber *, LapisIOSEditView *> *editors;
@end
@implementation LithInputHost
@end

// Main-confined index for synchronous UIKit callbacks. Keys are retained by
// their LithCtx until uninstall. No editor or view is shared between sessions.
static NSMutableDictionary<NSValue *, LithInputHost *> *hosts(void) {
    static NSMutableDictionary *bySession;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ bySession = [NSMutableDictionary new]; });
    return bySession;
}
static NSValue *sessionKey(void) {
    void *token = lith_session_current();
    NSValue *key = [NSValue valueWithPointer:token];
    lith_session_release(token);
    return key;
}
static LithInputHost *host(void) { return hosts()[sessionKey()]; }
LithCtx *lith_ios_context(void *session) { LithInputHost *h = hosts()[[NSValue valueWithPointer:session]];
    if (!session && hosts().count == 1) h = hosts().allValues.firstObject;
    return h.context; }
UIResponder<UITextInput> *lith_ios_focused_editor(void) {
    LapisIOSEditView *v = host().editors[@(lith_edit_ios_active())];
    return v.isFirstResponder && !v.closing && v.kind == LITH_EDIT_VIEW_EDITABLE ? v : nil;
}
Class lith_ios_edit_class(void) { return LapisIOSEditView.class; }

void lith_ios_apply_layout(uint64_t sid, const double *s) {
    LithInputHost *input = host();
    LapisIOSEditView *v = input.editors[@(sid)];
    UIScrollView *scroll = (UIScrollView *)v.superview;
    if (!v || v.closing || !scroll || v.kind == LITH_EDIT_VIEW_RESIDENT) return;
    LithEditPlacement placement;
    if (!LithEditPlace(s, &placement)) { scroll.hidden = YES; return; }
    // Slots and touch coordinates are surface-local, including embedded hosts.
    scroll.frame = CGRectOffset(CGRectMake(s[0],s[1],s[2],s[3]),
                                input.view.bounds.origin.x, input.view.bounds.origin.y);
    scroll.contentSize = CGSizeMake(s[6],s[7]);
    v.bounds = CGRectMake(placement.left, placement.top, placement.width, placement.height);
    v.transform = CGAffineTransformMakeScale(s[10], s[11]);
    v.center = CGPointMake(placement.centerX, placement.centerY);
    scroll.contentOffset = CGPointMake(s[8],s[9]);
    scroll.hidden = NO;
}
// EditCore nests selectionWill, textWill, textDid, selectionDid. A callback
// can synchronously swap delegates, close its view or start another edit.
// Each did must target exactly the view and delegate that received its will.
static void finishNotification(LithInputHost *h) {
    dispatch_block_t complete = h.delegateCompletions.lastObject;
    if (!complete) return;
    [h.delegateCompletions removeLastObject];
    complete();
}
static void notify(uint64_t sid, uint32_t what) {
    LithInputHost *h = host();
    LapisIOSEditView *v = h.editors[@(sid)];
    id<UITextInputDelegate> delegate = v.inputDelegate;
    switch (what) {
        case LITH_EDIT_NOTIFY_TEXT_WILL: {
            [h.delegateCompletions addObject:^{ [delegate textDidChange:v]; }];
            [delegate textWillChange:v];
            break;
        }
        case LITH_EDIT_NOTIFY_SELECTION_WILL: {
            [h.delegateCompletions addObject:^{ [delegate selectionDidChange:v]; }];
            [delegate selectionWillChange:v];
            break;
        }
        case LITH_EDIT_NOTIFY_TEXT_DID:
        case LITH_EDIT_NOTIFY_SELECTION_DID:
            finishNotification(h);
            break;
    }
}
static void updateOverlay(LithInputHost *h) {
    // Main already knows the new active sid when old and new Traits effects
    // arrive. Its UIKit view can still have the previous resident kind.
    uint64_t active = lith_edit_ios_active();
    BOOL overlay = active && h.editors[@(active)] != nil;
    if (!overlay) {
        for (LapisIOSEditView *v in h.editors.objectEnumerator) {
            if (!v.closing && v.kind == LITH_EDIT_VIEW_STATIC) { overlay = YES; break; }
        }
    }
    lith_ios_overlay(overlay);
}
static void reload(LithInputHost *h, LapisIOSEditView *v) {
    [v reloadTraits];
    BOOL resident = v.kind == LITH_EDIT_VIEW_RESIDENT;
    v.superview.userInteractionEnabled = !resident;
    if (resident) {
        v.superview.frame = CGRectZero;
        v.transform = CGAffineTransformIdentity;
        v.frame = CGRectZero;
        v.superview.hidden = NO;
    }
    updateOverlay(h);
}
static void removeEditor(LithInputHost *h, LapisIOSEditView *v, BOOL defer) {
    if (!v) return;
    v.closing = YES;
    [v cancelForwardedTouches];
    [h.editors removeObjectForKey:@(v.sid)];
    if (v.isFirstResponder) [v resignFirstResponder];
    if (defer) lith_keyboard_defer_removal(h.keyboard, v.superview);
    else [v.superview removeFromSuperview];
    v.inputDelegate = nil;
    updateOverlay(h);
}
static void effect(uint64_t sid, uint32_t op, uint32_t arg) {
    LithInputHost *h = host();
    if (!h.view) return;
    LapisIOSEditView *v = h.editors[@(sid)];
    switch (op) {
        case LITH_EDIT_EFFECT_OPEN: {
            if (v) return;
            v = [[LapisIOSEditView alloc] initWithFrame:CGRectZero];
            v.sid = sid;
            v.kind = arg;
            v.canvas = h.view;
            LithEditScrollView *scroll = [LithEditScrollView new];
            scroll.editor = v;
            scroll.clipsToBounds = YES;
            scroll.backgroundColor = UIColor.clearColor;
            scroll.scrollEnabled = NO;
            scroll.showsVerticalScrollIndicator = NO;
            scroll.showsHorizontalScrollIndicator = NO;
            scroll.delaysContentTouches = NO;
            scroll.canCancelContentTouches = NO;
            scroll.contentInsetAdjustmentBehavior = UIScrollViewContentInsetAdjustmentNever;
            scroll.hidden = YES;
            [scroll addSubview:v];
            UIView *interaction = LithRoot((CAMetalLayer *)h.view.layer).interaction ?: h.view;
            [interaction addSubview:scroll];
            h.editors[@(sid)] = v;
            reload(h, v);
            break;
        }
        case LITH_EDIT_EFFECT_FOCUS:
            reload(h, v);
            [v becomeFirstResponder];
            break;
        case LITH_EDIT_EFFECT_CLOSE:
            removeEditor(h, v, arg && !v.isFirstResponder);
            break;
        case LITH_EDIT_EFFECT_TRAITS:
            reload(h, v);
            if (v.isFirstResponder) [v reloadInputViews];
            break;
        case LITH_EDIT_EFFECT_MARKED_CHANGED: {
            dispatch_async(dispatch_get_main_queue(), ^{
                if (!v.closing && v.isFirstResponder) [v resetInteraction];
            });
            break;
        }
        case LITH_EDIT_EFFECT_RETURN:
            lith_ios_push_key(K_ENTER, 1, 0);
            lith_ios_push_key(K_ENTER, 0, 0);
            lith_edit_ios_barrier(); // later typing waits until TS has processed this return (focus may move)
            break;
    }
}
static void schedule(void) {
    void *session = lith_session_current();
    dispatch_async(dispatch_get_main_queue(), ^{
        LITH_SESSION_SCOPE(session);
        if (host()) lith_edit_ios_pump();
        lith_session_release(session);
    });
}
void lith_ios_install_input(void *session, LithCtx *ctx, UIView *view) {
    LithInputHost *h = [LithInputHost new];
    h.context = ctx;
    h.view = [view isKindOfClass:UIView.class] ? view : nil;
    h.editors = [NSMutableDictionary new];
    h.delegateCompletions = [NSMutableArray new];
    hosts()[sessionKey()] = h;
    if (h.view) {
        h.keyboard = lith_keyboard_install(view, session);
        static const LithEditIosPlatform platform = { 1, notify, effect, schedule };
        lith_edit_ios_register(&platform);
    }
}
void lith_ios_uninstall_input(void) {
    LithInputHost *h = host();
    while (h.delegateCompletions.count) finishNotification(h);
    for (LapisIOSEditView *v in h.editors.allValues) removeEditor(h, v, NO);
    lith_keyboard_uninstall(h.keyboard);
    lith_edit_ios_register(NULL);
    [hosts() removeObjectForKey:sessionKey()];
}
