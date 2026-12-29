// UIKit owns the protocol objects. The edit engine owns text, selection and geometry.
// Every call into the engine restores the view's session, including reentrant callbacks.
#import <UIKit/UIGestureRecognizerSubclass.h>
#import "ios_edit_view.h"
#import "keys.h"
#import "lith_lapis_ios.h"
#include "pointer.h"
#include "lith_wire.gen.h"
#include "edit_clauses.h"

@interface LapisTextPosition : UITextPosition
@property(nonatomic, weak) LapisIOSEditView *owner;
@property(nonatomic) uint64_t revision;
@property(nonatomic) int64_t offset;
@property(nonatomic) uint32_t affinity;
@end
@implementation LapisTextPosition
@end

static LithEditSnapshot snapshot(LapisIOSEditView *view) {
    LITH_SESSION_SCOPE(view.session);
    LithEditSnapshot s = {0};
    if (view.closing || !lith_edit_ios_snapshot(view.sid, &s) || !LithValidPosition(&s, s.revision, 0))
        return (LithEditSnapshot){0};
    return s;
}

static LapisTextPosition *position(LapisIOSEditView *view, LithEditSnapshot s, int64_t offset, uint32_t affinity) {
    if (!LithValidPosition(&s, s.revision, offset)) return nil;
    LapisTextPosition *p = [LapisTextPosition new];
    p.owner = view;
    p.revision = s.revision;
    p.offset = offset;
    p.affinity = affinity;
    return p;
}

static int64_t offset(LapisIOSEditView *view, LithEditSnapshot s, UITextPosition *p) {
    if (![p isKindOfClass:LapisTextPosition.class]) return -1;
    LapisTextPosition *local = (LapisTextPosition *)p;
    if (local.owner != view || !LithValidPosition(&s, local.revision, local.offset)) return -1;
    return local.offset;
}

@interface LapisTextRange : UITextRange
@property(nonatomic, strong) LapisTextPosition *first;
@property(nonatomic, strong) LapisTextPosition *last;
@end
@implementation LapisTextRange
- (UITextPosition *)start { return self.first; }
- (UITextPosition *)end { return self.last; }
- (BOOL)isEmpty { return self.first.offset == self.last.offset; }
@end

static LapisTextRange *range(LapisIOSEditView *view, LithEditSnapshot s, int64_t a, int64_t b, uint32_t affinity) {
    if (a < 0 || b < 0 || a > s.length || b > s.length || !s.version) return nil;
    LithEditEndpoints ends = LithOrderedEndpoints(a, b, affinity);
    LapisTextRange *r = [LapisTextRange new];
    r.first = position(view, s, ends.start, ends.startAffinity);
    r.last = position(view, s, ends.end, ends.endAffinity);
    return r;
}

static LapisTextRange *bounds(LapisIOSEditView *view, UITextRange *r) {
    if (![r isKindOfClass:LapisTextRange.class]) return nil;
    LapisTextRange *local = (LapisTextRange *)r;
    LithEditSnapshot s = snapshot(view);
    if (offset(view, s, local.first) < 0 || offset(view, s, local.last) < local.first.offset) return nil;
    return local;
}

static CGRect rect(const double *v) { return CGRectMake(v[0], v[1], v[2], v[3]); }

@interface LapisSelectionRect : UITextSelectionRect
@property(nonatomic) CGRect frame;
@property(nonatomic) NSUInteger flags;
@property(nonatomic) NSWritingDirection direction;
@end
@implementation LapisSelectionRect
- (CGRect)rect { return self.frame; }
- (NSWritingDirection)writingDirection { return self.direction; }
- (BOOL)containsStart { return (self.flags & 1) != 0; }
- (BOOL)containsEnd { return (self.flags & 2) != 0; }
- (BOOL)isVertical { return NO; }
@end

@interface LapisIOSEditView ()
- (BOOL)canEditAction:(SEL)action;
- (void)performEditAction:(SEL)action;
- (void)updateAutoScroll;
- (void)stopAutoScroll;
@end

// Passive non-preventing touch observer so edge auto-scroll tracks the finger
// even while UITextInteraction delays or cancels UIView touches* during loupe
// or selection-handle drags.
@interface LithEditTouchTracker : UIGestureRecognizer
@property(nonatomic, weak) LapisIOSEditView *owner;
@property(nonatomic, readonly, nullable) UITouch *primaryTouch;
@end
@implementation LithEditTouchTracker {
    NSMutableOrderedSet<UITouch *> *_touches;
}
- (instancetype)initWithOwner:(LapisIOSEditView *)owner {
    if ((self = [super initWithTarget:nil action:NULL])) {
        _owner = owner;
        _touches = [NSMutableOrderedSet new];
        self.cancelsTouchesInView = NO;
        self.delaysTouchesBegan = NO;
        self.delaysTouchesEnded = NO;
    }
    return self;
}
- (UITouch *)primaryTouch { return _touches.firstObject; }
- (BOOL)canPreventGestureRecognizer:(UIGestureRecognizer *)other { (void)other; return NO; }
- (BOOL)canBePreventedByGestureRecognizer:(UIGestureRecognizer *)other { (void)other; return NO; }
- (void)touchesBegan:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    [super touchesBegan:touches withEvent:event];
    for (UITouch *t in touches) if (t.type == UITouchTypeDirect || t.type == UITouchTypePencil) [_touches addObject:t];
    [self.owner updateAutoScroll];
}
- (void)touchesMoved:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    [super touchesMoved:touches withEvent:event];
    [self.owner updateAutoScroll];
}
- (void)finishTouches:(NSSet<UITouch *> *)touches {
    for (UITouch *t in touches) [_touches removeObject:t];
    if (_touches.count == 0) {
        [self.owner stopAutoScroll];
        self.state = UIGestureRecognizerStateFailed;
    } else {
        [self.owner updateAutoScroll];
    }
}
- (void)touchesEnded:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    [super touchesEnded:touches withEvent:event];
    [self finishTouches:touches];
}
- (void)touchesCancelled:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    [super touchesCancelled:touches withEvent:event];
    [self finishTouches:touches];
}
- (void)reset {
    [super reset];
    [_touches removeAllObjects];
}
@end

@interface LapisAutoScrollProxy : NSObject
@property(nonatomic, weak) LapisIOSEditView *owner;
- (void)tick:(CADisplayLink *)link;
@end
@implementation LapisAutoScrollProxy
- (void)tick:(CADisplayLink *)link {
    LapisIOSEditView *v = self.owner;
    if (!v) [link invalidate];
    else [v updateAutoScroll];
}
@end

@interface LapisUndoManager : NSUndoManager
@property(nonatomic, weak) LapisIOSEditView *owner;
@end
@implementation LapisUndoManager
- (BOOL)canUndo { return [self.owner canEditAction:@selector(undo:)]; }
- (BOOL)canRedo { return [self.owner canEditAction:@selector(redo:)]; }
- (void)undo { [self.owner performEditAction:@selector(undo:)]; }
- (void)redo { [self.owner performEditAction:@selector(redo:)]; }
@end

// NSString.length and the edit protocol both count UTF-16 code units. Do not
// round-trip through UTF-8, which would alter isolated surrogate code units.
static NSData *units(NSString *text) {
    NSMutableData *data = [NSMutableData dataWithLength:text.length * sizeof(unichar)];
    if (text.length) [text getCharacters:data.mutableBytes range:NSMakeRange(0, text.length)];
    return data;
}

@implementation LapisIOSEditView {
    // UIKit's protocol declares a weak property. Keep the delegate alive until
    // the host closes this view, including across programmatic replacements.
    __strong id<UITextInputDelegate> _retainedDelegate;
    LithTextTraits _traits;
    UITextInteraction *_interaction;
    UIScribbleInteraction *_scribble;
    LapisUndoManager *_undo;
    UIView *_emptyInput;
    NSMutableSet<UITouch *> *_forwardedTouches;
    LithEditTouchTracker *_tracker;
    CADisplayLink *_autoScrollLink;
    CFTimeInterval _lastAutoScrollTs;
}
- (id<UITextInputDelegate>)inputDelegate { return _retainedDelegate; }
- (void)setInputDelegate:(id<UITextInputDelegate>)delegate {
    _retainedDelegate = self.closing ? nil : delegate;
}
@synthesize tokenizer = _tokenizer;
@synthesize markedTextStyle = _markedTextStyle;

- (instancetype)initWithFrame:(CGRect)frame {
    if ((self = [super initWithFrame:frame])) {
        _session = lith_session_current();
        self.backgroundColor = UIColor.clearColor;
        self.clipsToBounds = NO;
        self.opaque = NO;
        self.isAccessibilityElement = NO;
        self.multipleTouchEnabled = YES;
        _tokenizer = [[UITextInputStringTokenizer alloc] initWithTextInput:self];
        _undo = [LapisUndoManager new];
        _undo.owner = self;
        _emptyInput = [UIView new];
        _forwardedTouches = [NSMutableSet new];
        _tracker = [[LithEditTouchTracker alloc] initWithOwner:self];
        [self addGestureRecognizer:_tracker];
    }
    return self;
}
- (void)dealloc {
    [_autoScrollLink invalidate];
    _autoScrollLink = nil;
    lith_session_release(_session);
    _session = NULL;
}

- (BOOL)hitsPoint:(CGPoint)p {
    if (self.closing || self.kind == LITH_EDIT_VIEW_RESIDENT) return NO;
    LITH_SESSION_SCOPE(self.session);
    return lith_edit_ios_hit(self.sid, p.x, p.y) != 0;
}
- (void)stopAutoScroll {
    [_autoScrollLink invalidate];
    _autoScrollLink = nil;
    _lastAutoScrollTs = 0;
}
- (void)cancelForwardedTouches {
    [self stopAutoScroll];
    if (_forwardedTouches.count) {
        NSSet<UITouch *> *live = [_forwardedTouches copy];
        [_forwardedTouches removeAllObjects];
        [self.canvas touchesCancelled:live withEvent:nil];
    }
}
- (void)willMoveToWindow:(UIWindow *)newWindow {
    if (self.window && self.window != newWindow) [self cancelForwardedTouches];
    [super willMoveToWindow:newWindow];
}
- (void)touchesBegan:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    if (!self.closing && self.canvas) {
        [_forwardedTouches unionSet:touches];
        [self.canvas touchesBegan:touches withEvent:event];
    }
}
- (void)touchesMoved:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    if ([_forwardedTouches intersectsSet:touches] && self.canvas) {
        [self.canvas touchesMoved:touches withEvent:event];
    }
}
- (void)touchesEnded:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    if ([_forwardedTouches intersectsSet:touches]) {
        [_forwardedTouches minusSet:touches];
        [self.canvas touchesEnded:touches withEvent:event];
    }
}
- (void)touchesCancelled:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    if ([_forwardedTouches intersectsSet:touches]) {
        [_forwardedTouches minusSet:touches];
        [self.canvas touchesCancelled:touches withEvent:event];
    }
    [self updateAutoScroll];
}
- (void)updateAutoScroll {
    if (self.closing || !self.window || !self.canvas) { [self stopAutoScroll]; return; }
    UIScrollView *scroll = [self.superview isKindOfClass:UIScrollView.class] ? (UIScrollView *)self.superview : nil;
    UITouch *touch = _tracker.primaryTouch;
    if (!scroll || scroll.hidden || !touch || [_forwardedTouches containsObject:touch] ||
        touch.phase == UITouchPhaseEnded || touch.phase == UITouchPhaseCancelled) {
        [self stopAutoScroll];
        return;
    }
    BOOL activeSelectionGesture = NO;
    for (UIGestureRecognizer *gr in self.gestureRecognizers) {
        if (gr != _tracker && (gr.state == UIGestureRecognizerStateBegan || gr.state == UIGestureRecognizerStateChanged)) {
            activeSelectionGesture = YES;
            break;
        }
    }
    if (!activeSelectionGesture) { [self stopAutoScroll]; return; }

    UIView *canvas = self.canvas;
    CGRect box = CGRectIntersection([scroll convertRect:scroll.bounds toView:canvas], canvas.bounds);
    if (canvas.window.isKeyWindow && !canvas.keyboardLayoutGuide.usesBottomSafeArea) {
        CGRect kb = canvas.keyboardLayoutGuide.layoutFrame;
        if (kb.size.height > 0 && kb.origin.y > CGRectGetMinY(box) && kb.origin.y < CGRectGetMaxY(box)) {
            box.size.height = kb.origin.y - box.origin.y;
        }
    }
    if (CGRectIsEmpty(box) || box.size.height <= 16.0) { [self stopAutoScroll]; return; }

    CGPoint p = [touch locationInView:canvas];
    CGFloat yZone = MIN(36.0, box.size.height * 0.25);
    CGFloat xZone = MIN(28.0, box.size.width * 0.2);
    double vx = 0.0, vy = 0.0;
    if (p.y < CGRectGetMinY(box) + yZone) {
        CGFloat t = MIN(1.0, (CGRectGetMinY(box) + yZone - p.y) / MAX(1.0, yZone));
        vy = -720.0 * t * t;
    } else if (p.y > CGRectGetMaxY(box) - yZone) {
        CGFloat t = MIN(1.0, (p.y - (CGRectGetMaxY(box) - yZone)) / MAX(1.0, yZone));
        vy = 720.0 * t * t;
    }
    if (p.x < CGRectGetMinX(box) + xZone) {
        CGFloat t = MIN(1.0, (CGRectGetMinX(box) + xZone - p.x) / MAX(1.0, xZone));
        vx = -540.0 * t * t;
    } else if (p.x > CGRectGetMaxX(box) - xZone) {
        CGFloat t = MIN(1.0, (p.x - (CGRectGetMaxX(box) - xZone)) / MAX(1.0, xZone));
        vx = 540.0 * t * t;
    }
    if (vx == 0.0 && vy == 0.0) { [self stopAutoScroll]; return; }

    CFTimeInterval now = CACurrentMediaTime();
    if (!_autoScrollLink) {
        LapisAutoScrollProxy *proxy = [LapisAutoScrollProxy new];
        proxy.owner = self;
        _autoScrollLink = [CADisplayLink displayLinkWithTarget:proxy selector:@selector(tick:)];
        [_autoScrollLink addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
        _lastAutoScrollTs = now;
        return;
    }
    double dt = MIN(0.05, MAX(1.0 / 240.0, now - _lastAutoScrollTs));
    _lastAutoScrollTs = now;
    LITH_SESSION_SCOPE(self.session);
    lith_platform_wheel(p.x, p.y, vx * dt, vy * dt, LITH_WHEEL_DISCRETE, 1, 0);
}

- (BOOL)hasText {
    LITH_SESSION_SCOPE(self.session);
    return snapshot(self).length > 0;
}
- (void)insertText:(NSString *)text {
    LITH_SESSION_SCOPE(self.session);
    NSData *d = units(text);
    lith_edit_ios_insert(self.sid, d.bytes, text.length);
}
- (void)deleteBackward {
    LITH_SESSION_SCOPE(self.session);
    lith_edit_ios_delete_backward(self.sid);
}
- (NSString *)text {
    LITH_SESSION_SCOPE(self.session);
    LithEditSnapshot s = snapshot(self);
    return [self textInRange:range(self, s, 0, s.length, 1)];
}
- (void)setText:(NSString *)text {
    LITH_SESSION_SCOPE(self.session);
    NSData *d = units(text);
    lith_edit_ios_set_text(self.sid, d.bytes, text.length);
}
- (NSString *)textInRange:(UITextRange *)r {
    LITH_SESSION_SCOPE(self.session);
    LapisTextRange *b = bounds(self, r);
    if (!b) return nil;
    int64_t start = b.first.offset, end = b.last.offset;
    unichar local[256];
    NSInteger n = lith_edit_ios_text(self.sid, start, end, local, 256);
    if (n < 0 || n > end - start || (size_t)n > SIZE_MAX / sizeof(unichar)) return nil;
    if (n <= 256) return [NSString stringWithCharacters:local length:n];
    NSMutableData *d = [NSMutableData dataWithLength:n * sizeof(unichar)];
    NSInteger got = lith_edit_ios_text(self.sid, start, end, d.mutableBytes, n);
    return got >= 0 && got <= n ? [NSString stringWithCharacters:d.bytes length:got] : nil;
}
- (void)replaceRange:(UITextRange *)r withText:(NSString *)text {
    LITH_SESSION_SCOPE(self.session);
    LapisTextRange *b = bounds(self, r);
    if (!b) return;
    NSData *d = units(text);
    lith_edit_ios_replace(self.sid, b.first.offset, b.last.offset, d.bytes, text.length);
}
- (BOOL)shouldChangeTextInRange:(UITextRange *)r replacementText:(NSString *)text {
    LITH_SESSION_SCOPE(self.session);
    NSData *d = units(text);
    return bounds(self, r) && lith_edit_ios_should_change(self.sid, d.bytes, text.length);
}
- (UITextRange *)selectedTextRange {
    LITH_SESSION_SCOPE(self.session);
    LithEditSnapshot s = snapshot(self);
    return range(self, s, s.selection_start, s.selection_end, (uint32_t)s.affinity);
}
- (void)setSelectedTextRange:(UITextRange *)r {
    LITH_SESSION_SCOPE(self.session);
    LapisTextRange *b = bounds(self, r);
    if (b) lith_edit_ios_set_selection(self.sid, b.first.offset, b.last.offset, b.first.affinity);
}
- (UITextRange *)markedTextRange {
    LITH_SESSION_SCOPE(self.session);
    LithEditSnapshot s = snapshot(self);
    return range(self, s, s.marked_start, s.marked_end, 1);
}
- (void)mark:(NSString *)text selection:(NSRange)sel clauses:(NSData *)clauses {
    LITH_SESSION_SCOPE(self.session);
    NSData *d = units(text);
    NSUInteger location = sel.location == NSNotFound ? text.length : MIN(sel.location, text.length);
    lith_edit_ios_set_marked(self.sid, d.bytes, text.length, location,
                             MIN(sel.length, text.length - location), clauses.bytes, clauses.length / (3 * sizeof(uint32_t)));
}
- (void)setMarkedText:(NSString *)text selectedRange:(NSRange)sel {
    [self mark:text selection:sel clauses:nil];
}
- (void)setAttributedMarkedText:(NSAttributedString *)text selectedRange:(NSRange)sel {
    NSMutableData *clauses = [NSMutableData data];
    [text enumerateAttribute:NSUnderlineStyleAttributeName inRange:NSMakeRange(0, text.length) options:0
                  usingBlock:^(NSNumber *value, NSRange run, BOOL *stop) {
        (void)stop;
        if (![value isKindOfClass:NSNumber.class]) return;
        uint32_t clause[3];
        if (lith_encode_underline_clause(run.location, run.length, (uintptr_t)value.unsignedIntegerValue, 0, clause)) {
            [clauses appendBytes:clause length:sizeof(clause)];
        }
    }];
    [self mark:text.string selection:sel clauses:clauses];
}
- (void)unmarkText {
    LITH_SESSION_SCOPE(self.session);
    lith_edit_ios_unmark(self.sid);
}

- (UITextPosition *)beginningOfDocument { return position(self, snapshot(self), 0, 1); }
- (UITextPosition *)endOfDocument {
    LITH_SESSION_SCOPE(self.session);
    LithEditSnapshot s = snapshot(self);
    return position(self, s, s.length, 0);
}
- (UITextRange *)textRangeFromPosition:(UITextPosition *)a toPosition:(UITextPosition *)b {
    LithEditSnapshot s = snapshot(self);
    int64_t x = offset(self, s, a), y = offset(self, s, b);
    return x < 0 || y < 0 ? nil : range(self, s, x, y, ((LapisTextPosition *)a).affinity);
}
- (UITextPosition *)positionFromPosition:(UITextPosition *)p offset:(NSInteger)n {
    LITH_SESSION_SCOPE(self.session);
    LithEditSnapshot s = snapshot(self);
    return position(self, s, lith_edit_ios_position(self.sid, offset(self, s, p), -1, n), 1);
}
- (UITextPosition *)positionFromPosition:(UITextPosition *)p inDirection:(UITextLayoutDirection)d offset:(NSInteger)n {
    LITH_SESSION_SCOPE(self.session);
    LithEditSnapshot s = snapshot(self);
    return position(self, s, lith_edit_ios_position(self.sid, offset(self, s, p), d, n), 1);
}
- (NSComparisonResult)comparePosition:(UITextPosition *)a toPosition:(UITextPosition *)b {
    LithEditSnapshot s = snapshot(self);
    int64_t x = offset(self, s, a), y = offset(self, s, b);
    return x < y ? NSOrderedAscending : x > y ? NSOrderedDescending : NSOrderedSame;
}
- (NSInteger)offsetFromPosition:(UITextPosition *)a toPosition:(UITextPosition *)b {
    LithEditSnapshot s = snapshot(self);
    int64_t x = offset(self, s, a), y = offset(self, s, b);
    return x < 0 || y < 0 ? 0 : y - x;
}
- (UITextPosition *)positionWithinRange:(UITextRange *)r farthestInDirection:(UITextLayoutDirection)d {
    LITH_SESSION_SCOPE(self.session);
    LapisTextRange *b = bounds(self, r);
    if (!b) return nil;
    int64_t at = lith_edit_ios_position_within(self.sid, b.first.offset, b.last.offset, d);
    return at == b.first.offset ? b.first : at == b.last.offset ? b.last : nil;
}
- (UITextRange *)characterRangeByExtendingPosition:(UITextPosition *)p inDirection:(UITextLayoutDirection)d {
    LITH_SESSION_SCOPE(self.session);
    int64_t v[2];
    LithEditSnapshot s = snapshot(self);
    return lith_edit_ios_extend(self.sid, offset(self, s, p), d, v) ? range(self, s, v[0], v[1], 1) : nil;
}
- (NSWritingDirection)baseWritingDirectionForPosition:(UITextPosition *)p inDirection:(UITextStorageDirection)d {
    LITH_SESSION_SCOPE(self.session);
    return lith_edit_ios_rtl(self.sid, offset(self, snapshot(self), p))
        ? NSWritingDirectionRightToLeft : NSWritingDirectionLeftToRight;
}
- (void)setBaseWritingDirection:(NSWritingDirection)d forRange:(UITextRange *)r {}
- (UIView *)textInputView { return self; }

- (CGRect)firstRectForRange:(UITextRange *)r {
    LITH_SESSION_SCOPE(self.session);
    LapisTextRange *b = bounds(self, r);
    double v[4];
    return b && lith_edit_ios_first_rect(self.sid, b.first.offset, b.last.offset, v) ? rect(v) : CGRectNull;
}
- (CGRect)caretRectForPosition:(UITextPosition *)p {
    LITH_SESSION_SCOPE(self.session);
    double v[4];
    return lith_edit_ios_caret_rect(self.sid, offset(self, snapshot(self), p), v) ? rect(v) : CGRectZero;
}
- (NSArray<UITextSelectionRect *> *)selectionRectsForRange:(UITextRange *)r {
    LITH_SESSION_SCOPE(self.session);
    LapisTextRange *b = bounds(self, r);
    if (!b) return @[];
    int64_t start = b.first.offset, end = b.last.offset;
    size_t count = lith_edit_ios_selection_rects(self.sid, start, end, NULL, 0);
    if (!count || count > SIZE_MAX / (6 * sizeof(double))) return @[];
    NSMutableData *d = [NSMutableData dataWithLength:count * 6 * sizeof(double)];
    size_t got = lith_edit_ios_selection_rects(self.sid, start, end, d.mutableBytes, count);
    if (got > count) return @[];
    NSMutableArray *result = [NSMutableArray arrayWithCapacity:got];
    const double *v = d.bytes;
    for (size_t i = 0; i < got; ++i, v += 6) {
        LapisSelectionRect *item = [LapisSelectionRect new];
        item.frame = rect(v);
        item.flags = (NSUInteger)v[4];
        item.direction = (NSWritingDirection)v[5];
        [result addObject:item];
    }
    return result;
}
- (UITextPosition *)closestPositionToPoint:(CGPoint)p {
    LITH_SESSION_SCOPE(self.session);
    int64_t v[2];
    return lith_edit_ios_closest(self.sid, p.x, p.y, -1, -1, v) ? position(self, snapshot(self), v[0], v[1]) : nil;
}
- (UITextPosition *)closestPositionToPoint:(CGPoint)p withinRange:(UITextRange *)r {
    LITH_SESSION_SCOPE(self.session);
    LapisTextRange *b = bounds(self, r);
    int64_t v[2];
    return b && lith_edit_ios_closest(self.sid, p.x, p.y, b.first.offset, b.last.offset, v)
        ? position(self, snapshot(self), v[0], v[1]) : nil;
}
- (UITextRange *)characterRangeAtPoint:(CGPoint)p {
    LITH_SESSION_SCOPE(self.session);
    int64_t v[2];
    return lith_edit_ios_char_range_at(self.sid, p.x, p.y, v) ? range(self, snapshot(self), v[0], v[1], 1) : nil;
}

- (BOOL)canBecomeFirstResponder {
    LITH_SESSION_SCOPE(self.session);
    return !self.closing && lith_edit_ios_can_become_first_responder(self.sid);
}
- (void)activateSelection {
    for (id<UIInteraction> interaction in self.interactions) {
        if ([interaction isKindOfClass:UITextSelectionDisplayInteraction.class]) {
            UITextSelectionDisplayInteraction *display = (UITextSelectionDisplayInteraction *)interaction;
            display.activated = NO;
            display.activated = YES;
        }
    }
}
- (void)tintColorDidChange {
    [super tintColorDidChange];
    if (self.isFirstResponder && !self.closing) [self activateSelection];
}
- (BOOL)becomeFirstResponder {
    LITH_SESSION_SCOPE(self.session);
    if (!_interaction || ![self canBecomeFirstResponder] || ![super becomeFirstResponder]) return NO;
    [self activateSelection];
    return YES;
}
- (BOOL)resignFirstResponder {
    LITH_SESSION_SCOPE(self.session);
    lith_edit_ios_unmark(self.sid);
    BOOL ok = [super resignFirstResponder];
    if (ok && !self.closing) lith_edit_ios_resigned(self.sid);
    return ok;
}
- (UIView *)inputView { return self.kind == LITH_EDIT_VIEW_STATIC ? _emptyInput : nil; }
- (NSUndoManager *)undoManager { return _undo; }
- (BOOL)canEditAction:(SEL)action {
    LITH_SESSION_SCOPE(self.session);
    return !self.closing && lith_edit_ios_can_perform(self.sid, sel_getName(action));
}
- (void)performEditAction:(SEL)action {
    LITH_SESSION_SCOPE(self.session);
    if (!self.closing) lith_edit_ios_perform(self.sid, sel_getName(action));
}
- (BOOL)canPerformAction:(SEL)action withSender:(id)sender {
    if (action == @selector(navigate:)) {
        if (self.closing || !self.isFirstResponder) return NO;
        return !self.markedTextRange || ([sender isKindOfClass:UIKeyCommand.class] &&
            [((UIKeyCommand *)sender).input isEqualToString:UIKeyInputEscape]);
    }
    if (action == @selector(cut:) || action == @selector(copy:) || action == @selector(paste:) ||
        action == @selector(select:) || action == @selector(selectAll:) || action == @selector(delete:) ||
        action == @selector(undo:) || action == @selector(redo:)) return [self canEditAction:action];
    return [super canPerformAction:action withSender:sender];
}
- (void)cut:(id)sender { [self performEditAction:_cmd]; }
- (void)copy:(id)sender { [self performEditAction:_cmd]; }
- (void)paste:(id)sender { [self performEditAction:_cmd]; }
- (void)select:(id)sender { [self performEditAction:_cmd]; }
- (void)selectAll:(id)sender { [self performEditAction:_cmd]; }
- (void)delete:(id)sender { [self performEditAction:_cmd]; }
- (void)undo:(id)sender { [self performEditAction:_cmd]; }
- (void)redo:(id)sender { [self performEditAction:_cmd]; }

// UIKit owns text production (including hardware Return), standard edit
// actions and repeat. Navigation is translated once by EditCore's Apple keymap.
// While composing, leave the arrows and Tab to the IME candidate UI.
- (NSArray<UIKeyCommand *> *)keyCommands {
    if (self.closing || self.kind == LITH_EDIT_VIEW_RESIDENT) return @[];
    NSMutableArray<UIKeyCommand *> *commands = [NSMutableArray array];
    void (^bind)(NSString *, UIKeyModifierFlags) = ^(NSString *input, UIKeyModifierFlags mods) {
        UIKeyCommand *key = [UIKeyCommand keyCommandWithInput:input modifierFlags:mods action:@selector(navigate:)];
        key.wantsPriorityOverSystemBehavior = YES;
        [commands addObject:key];
    };
    bind(UIKeyInputEscape, 0);
    if (self.markedTextRange) return commands;
    for (unsigned i = 0; i < 2; i++) {
        UIKeyModifierFlags shift = i ? UIKeyModifierShift : 0;
        bind(@"\t", shift);
        for (NSString *input in @[UIKeyInputLeftArrow, UIKeyInputRightArrow, UIKeyInputUpArrow, UIKeyInputDownArrow]) {
            bind(input, shift);
            bind(input, shift | UIKeyModifierAlternate);
            bind(input, shift | UIKeyModifierCommand);
        }
    }
    return commands;
}
- (void)navigate:(UIKeyCommand *)command {
    LITH_SESSION_SCOPE(self.session);
    if (self.closing || !self.isFirstResponder) return;
    NSString *input = command.input;
    UIKeyModifierFlags flags = command.modifierFlags;
    uint32_t mods = (flags & UIKeyModifierShift ? LITH_MOD_SHIFT : 0) |
                    (flags & UIKeyModifierAlternate ? LITH_MOD_ALT : 0) |
                    (flags & UIKeyModifierCommand ? LITH_MOD_META : 0);
    BOOL escape = [input isEqualToString:UIKeyInputEscape];
    if (!escape && self.markedTextRange) return;
    const char *name = escape ? "Escape" : [input isEqualToString:UIKeyInputLeftArrow] ? "ArrowLeft" :
        [input isEqualToString:UIKeyInputRightArrow] ? "ArrowRight" :
        [input isEqualToString:UIKeyInputUpArrow] ? "ArrowUp" :
        [input isEqualToString:UIKeyInputDownArrow] ? "ArrowDown" : NULL;
    if (name && lith_edit_ios_navigation(self.sid, name, mods)) return;
    if (!escape && ![input isEqualToString:@"\t"]) return;
    uint32_t key = escape ? K_ESCAPE : K_TAB;
    lith_ios_push_key(key, 1, mods);
    lith_ios_push_key(key, 0, mods);
    lith_edit_ios_barrier();
}

- (BOOL)scribbleInteraction:(UIScribbleInteraction *)interaction shouldBeginAtLocation:(CGPoint)p {
    return !self.closing && self.kind == LITH_EDIT_VIEW_EDITABLE && [self hitsPoint:p];
}
- (BOOL)interactionShouldBegin:(UITextInteraction *)interaction atPoint:(CGPoint)p {
    return !self.closing && [self hitsPoint:p];
}
- (id)insertDictationResultPlaceholder { return [NSObject new]; }
- (CGRect)frameForDictationResultPlaceholder:(id)placeholder {
    return [self caretRectForPosition:self.selectedTextRange.end ?: self.beginningOfDocument];
}
- (void)removeDictationResultPlaceholder:(id)placeholder willInsertResult:(BOOL)insert {}

- (void)reloadTraits {
    LITH_SESSION_SCOPE(self.session);
    lith_edit_ios_traits(self.sid, &_traits);
    LithEditSnapshot s = snapshot(self);
    if (s.kind > 0) self.kind = (uint32_t)s.kind;
    BOOL resident = self.kind == LITH_EDIT_VIEW_RESIDENT;
    self.userInteractionEnabled = !resident;
    UITextInteractionMode mode = self.kind == LITH_EDIT_VIEW_STATIC
        ? UITextInteractionModeNonEditable : UITextInteractionModeEditable;
    if (_interaction && (resident || _interaction.textInteractionMode != mode)) {
        [self removeInteraction:_interaction];
        [self removeInteraction:_scribble];
        _interaction = nil;
        _scribble = nil;
    }
    if (resident || _interaction) return;
    _interaction = [UITextInteraction textInteractionForMode:mode];
    _interaction.textInput = self;
    _interaction.delegate = self;
    [self addInteraction:_interaction];
    _scribble = [[UIScribbleInteraction alloc] initWithDelegate:self];
    [self addInteraction:_scribble];
}
- (void)resetInteraction {
    LITH_SESSION_SCOPE(self.session);
    if (self.closing || !self.isFirstResponder || !_interaction) return;
    [UIMenuSystem.mainSystem setNeedsRebuild];
    [self removeInteraction:_interaction];
    [self addInteraction:_interaction];
    [self activateSelection];
}

- (BOOL)lapisProxiesTextField { return self.isSecureTextEntry; }
- (BOOL)isSecureTextEntry { return (_traits.flags & 1) != 0; }
- (UIKeyboardAppearance)keyboardAppearance {
    return self.traitCollection.userInterfaceStyle == UIUserInterfaceStyleDark
        ? UIKeyboardAppearanceDark : UIKeyboardAppearanceLight;
}
- (UITextInlinePredictionType)inlinePredictionType {
    return self.isSecureTextEntry ? UITextInlinePredictionTypeNo : UITextInlinePredictionTypeDefault;
}
- (UIWritingToolsBehavior)writingToolsBehavior API_AVAILABLE(ios(18.0)) {
    return self.isSecureTextEntry ? UIWritingToolsBehaviorNone : UIWritingToolsBehaviorLimited;
}
- (UIWritingToolsResultOptions)allowedWritingToolsResultOptions API_AVAILABLE(ios(18.0)) {
    return UIWritingToolsResultPlainText;
}
- (UITextInputPasswordRules *)passwordRules {
    LITH_SESSION_SCOPE(self.session);
    size_t n = lith_edit_ios_password_rules(self.sid, NULL, 0);
    if (!n || n > SIZE_MAX / sizeof(unichar)) return nil;
    NSMutableData *data = [NSMutableData dataWithLength:n * sizeof(unichar)];
    if (lith_edit_ios_password_rules(self.sid, data.mutableBytes, n) != n) return nil;
    NSString *descriptor = [NSString stringWithCharacters:data.bytes length:n];
    return [UITextInputPasswordRules passwordRulesWithDescriptor:descriptor];
}
- (UITextContentType)textContentType {
    switch (_traits.content_type) {
        case 1: return UITextContentTypeUsername;
        case 2: return UITextContentTypePassword;
        case 3: return UITextContentTypeNewPassword;
        case 4: return UITextContentTypeOneTimeCode;
        case 5: return UITextContentTypeEmailAddress;
        case 6: return UITextContentTypeTelephoneNumber;
        case 7: return UITextContentTypeName;
        case 8: return UITextContentTypeURL;
        case 9: return UITextContentTypePostalCode;
        case 10: return UITextContentTypeFullStreetAddress;
        case 11: return UITextContentTypeCreditCardNumber;
        case 12: return UITextContentTypeGivenName;
        case 13: return UITextContentTypeFamilyName;
        case 14: return UITextContentTypeAddressCity;
        case 15: return UITextContentTypeCountryName;
        case 16: return UITextContentTypeOrganizationName;
        case 17: return UITextContentTypeNickname;
        default: return nil;
    }
}
- (UIKeyboardType)keyboardType { return _traits.keyboard_type; }
- (UIReturnKeyType)returnKeyType { return _traits.return_key; }
- (UITextAutocapitalizationType)autocapitalizationType { return _traits.autocapitalization; }
- (UITextAutocorrectionType)autocorrectionType { return _traits.autocorrection; }
- (UITextSpellCheckingType)spellCheckingType { return _traits.spell_checking; }
- (UITextSmartQuotesType)smartQuotesType { return _traits.smart_quotes; }
- (UITextSmartDashesType)smartDashesType { return _traits.smart_dashes; }
- (UITextSmartInsertDeleteType)smartInsertDeleteType { return _traits.smart_insert_delete; }
@end
