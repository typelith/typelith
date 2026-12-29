#import "ios_keyboard.h"
#import "lith_edit_ios.h"
#import "session.h"
#import "metrics.h"
#import "word_range.h"

// The menu calls hasStrings only. The text callback is reached by paste:.
static int has_text(void) {
    return UIPasteboard.generalPasteboard.hasStrings;
}
static size_t read_text(uint16_t *buffer, size_t capacity) {
    NSString *text = UIPasteboard.generalPasteboard.string;
    if (!text) return SIZE_MAX;
    if (text.length && text.length <= capacity)
        [text getCharacters:buffer range:NSMakeRange(0, text.length)];
    return text.length;
}
static int write_text(const uint16_t *units, size_t length) {
    UIPasteboard.generalPasteboard.string = [NSString stringWithCharacters:units length:length];
    return 1;  // the property reports nothing
}
static const LithEditPlatform platform = {
    .version=3, .pasteboard_read=read_text, .pasteboard_write=write_text,
    .word_range=te_word_range, .pasteboard_has_text=has_text
};

@interface LithKeyboardObserver : NSObject
@property(weak) UIView *view;
@property void *session;
@property BOOL visible;
@property(strong) NSMutableArray<UIView *> *pending;
@end

static void put_rect(float *out, CGRect r) {
    out[0] = r.origin.x; out[1] = r.origin.y;
    out[2] = r.size.width; out[3] = r.size.height;
}

@implementation LithKeyboardObserver
- (void)dealloc { lith_session_release(_session); }
- (void)shown:(NSNotification *)note {
    if (_view.window.isKeyWindow && (![note.object isKindOfClass:UIScreen.class] ||
        note.object == _view.window.windowScene.screen)) _visible = YES;
}
- (void)hidden:(NSNotification *)note {
    if (note && [note.object isKindOfClass:UIScreen.class] && note.object != _view.window.windowScene.screen) return;
    if (!_visible && !_pending.count) return;
    _visible = NO;
    NSArray *retiring = [_pending copy];
    [_pending removeAllObjects];
    LITH_SESSION_SCOPE(_session);
    for (UIView *view in retiring) [view removeFromSuperview];
}
- (void)changed:(NSNotification *)note {
    UIWindow *window = _view.window;
    UIScreen *screen = window.windowScene.screen;
    if (!screen || !window.isKeyWindow) return;
    if ([note.object isKindOfClass:UIScreen.class] && note.object != screen) return;
    NSDictionary *info = note.userInfo;
    if (!info) return;
    NSValue *begin = info[UIKeyboardFrameBeginUserInfoKey];
    NSValue *end = info[UIKeyboardFrameEndUserInfoKey];
    if (!begin || !end || CGRectEqualToRect(begin.CGRectValue, CGRectZero)) return;
    LithKeyboardFrame frame = {
        .durationMs = 1000.0 * [info[UIKeyboardAnimationDurationUserInfoKey] ?: @0.25 doubleValue],
        .curve = [info[UIKeyboardAnimationCurveUserInfoKey] ?: @7 unsignedIntValue]
    };
    // Keyboard notifications are in screen coordinates. A split view or
    // embedded surface can have a different origin and size than its window.
    CGRect bounds = _view.bounds;
    CGRect a = [_view convertRect:begin.CGRectValue fromCoordinateSpace:screen.coordinateSpace];
    CGRect b = [_view convertRect:end.CGRectValue fromCoordinateSpace:screen.coordinateSpace];
    put_rect(frame.begin, CGRectOffset(a, -bounds.origin.x, -bounds.origin.y));
    put_rect(frame.end, CGRectOffset(b, -bounds.origin.x, -bounds.origin.y));
    lith_metrics_keyboard(_session, frame);
}
- (void)resigned:(NSNotification *)note {
    if (note.object != _view.window) return;
    LithKeyboardFrame frame = {0};
    put_rect(frame.begin, _view.bounds);
    lith_metrics_keyboard(_session, frame);
    [self hidden:nil];
}
@end

NSObject *lith_keyboard_install(UIView *view, void *session) {
    LITH_SESSION_SCOPE(session);
    LithKeyboardObserver *token = [LithKeyboardObserver new];
    token.view = view;
    token.session = lith_session_current();
    token.pending = [NSMutableArray new];
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center addObserver:token selector:@selector(changed:) name:UIKeyboardWillChangeFrameNotification object:nil];
    [center addObserver:token selector:@selector(shown:) name:UIKeyboardDidShowNotification object:nil];
    [center addObserver:token selector:@selector(hidden:) name:UIKeyboardDidHideNotification object:nil];
    [center addObserver:token selector:@selector(resigned:) name:UIWindowDidResignKeyNotification object:nil];
    lith_edit_register_platform(&platform);
    return token;
}

void lith_keyboard_uninstall(NSObject *observer) {
    if (!observer) return;
    LithKeyboardObserver *token = (LithKeyboardObserver *)observer;
    [NSNotificationCenter.defaultCenter removeObserver:token];
    LITH_SESSION_SCOPE(token.session);
    lith_edit_register_platform(NULL);
    [token hidden:nil];
}

void lith_keyboard_defer_removal(NSObject *observer, UIView *container) {
    LithKeyboardObserver *token = (LithKeyboardObserver *)observer;
    if (!token.visible) {
        [container removeFromSuperview];
        return;
    }
    [token.pending addObject:container];
    // Hardware keyboard attachment and an immediate switch to a new field can
    // suppress DidHide entirely. Retire only this closing view in that case.
    __weak LithKeyboardObserver *weakToken = token;
    __weak UIView *weakContainer = container;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        LithKeyboardObserver *observer = weakToken;
        UIView *view = weakContainer;
        if (!view || ![observer.pending containsObject:view]) return;
        LITH_SESSION_SCOPE(observer.session);
        [observer.pending removeObjectIdenticalTo:view];
        [view removeFromSuperview];
    });
}
