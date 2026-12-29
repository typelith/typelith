#import "ios_accessibility.h"
#import "session.h"

// src/a11y/ios.rs. Synchronous borrows, UTF-8 lengths are byte counts.
typedef struct { const void *bytes; size_t len; } AXText;
typedef struct {
    uint64_t node;
    AXText label, value, hint;
    double x, y, width, height;
    uint32_t traits, actions;
} AXRow;
_Static_assert(sizeof(AXRow) == 96, "AXRow ABI v1");
enum {
    AXClick = 1, AXFocus = 2, AXIncrement = 4, AXDecrement = 8, AXSetValue = 16,
    AXExpand = 32, AXCollapse = 64, AXMenu = 128, AXUp = 256, AXDown = 512,
    AXLeft = 1024, AXRight = 2048, AXReveal = 4096,
};
extern void *lith_ios_ax_bind(uint32_t version, void *adapter);
extern void lith_ios_ax_activate(void);
extern bool lith_ios_ax_action(uint64_t node, uint32_t bit, AXText value);
extern void lith_a11y_drain(void);

static NSString *string(AXText t) {
    return t.len ? [[NSString alloc] initWithBytes:t.bytes length:t.len encoding:NSUTF8StringEncoding] : nil;
}

@class LithAXElement;
typedef struct { uint64_t node; double x, y, width, height; bool focused; } ScribbleField;
extern ScribbleField lith_ios_scribble_field(size_t index);
extern UIResponder<UITextInput> *lith_ios_focused_editor(void);

static ScribbleField fieldFor(uint64_t node) {
    for (size_t i = 0; ; ++i) {
        ScribbleField field = lith_ios_scribble_field(i);
        if (!field.node || field.node == node) return field;
    }
}

@interface LithAXAdapter : NSObject <UIIndirectScribbleInteractionDelegate>
@property(nonatomic, strong) UIIndirectScribbleInteraction *scribble;
@property(nonatomic) uint64_t focusRequest;
@property(nonatomic, weak) UIView *view;
@property(nonatomic) void *session;
@property(nonatomic, strong) NSDictionary<NSNumber *, LithAXElement *> *elements;
@property(nonatomic, strong) NSTimer *timer;
@property(nonatomic) uint64_t focus;
- (void)statusChanged:(NSNotification *)note;
- (void)stop;
@end

@interface LithAXElement : UIAccessibilityElement
@property(nonatomic, weak) LithAXAdapter *owner;
@property(nonatomic) uint64_t node;
@property(nonatomic) uint32_t actions;
@property(nonatomic, copy) NSString *spokenValue;
- (void)apply:(const AXRow *)row;
@end

@implementation LithAXElement
- (BOOL)perform:(uint32_t)bit value:(NSString *)text {
    LithAXAdapter *owner = self.owner;
    if (!(self.actions & bit) || !owner.view || owner.elements[@(self.node)] != self) return NO;
    NSData *bytes = [text dataUsingEncoding:NSUTF8StringEncoding];
    if (bit == AXSetValue && !bytes) return NO;
    LITH_SESSION_SCOPE(owner.session);
    return lith_ios_ax_action(self.node, bit, (AXText){bytes.bytes ?: "", bytes.length});
}
- (BOOL)accessibilityActivate {
    return [self perform:AXClick value:nil] || [self perform:AXFocus value:nil];
}
- (void)accessibilityIncrement { [self perform:AXIncrement value:nil]; }
- (void)accessibilityDecrement { [self perform:AXDecrement value:nil]; }
- (NSString *)accessibilityValue { return self.spokenValue; }
- (void)setAccessibilityValue:(NSString *)value {
    if (value) [self perform:AXSetValue value:value];
}
- (void)accessibilityElementDidBecomeFocused { [self perform:AXReveal value:nil]; }
- (BOOL)accessibilityScroll:(UIAccessibilityScrollDirection)direction {
    switch (direction) {
        case UIAccessibilityScrollDirectionUp: return [self perform:AXUp value:nil];
        case UIAccessibilityScrollDirectionDown: return [self perform:AXDown value:nil];
        case UIAccessibilityScrollDirectionLeft: return [self perform:AXLeft value:nil];
        case UIAccessibilityScrollDirectionRight: return [self perform:AXRight value:nil];
        default: return NO;
    }
}
- (void)apply:(const AXRow *)row {
    self.accessibilityLabel = string(row->label);
    self.accessibilityHint = string(row->hint);
    self.spokenValue = string(row->value);
    self.accessibilityFrameInContainerSpace = CGRectMake(row->x, row->y, row->width, row->height);
    UIAccessibilityTraits traits = UIAccessibilityTraitNone;
    const UIAccessibilityTraits flags[] = {
        UIAccessibilityTraitButton, UIAccessibilityTraitLink, UIAccessibilityTraitHeader,
        UIAccessibilityTraitImage, UIAccessibilityTraitStaticText, UIAccessibilityTraitAdjustable,
        UIAccessibilityTraitToggleButton, UIAccessibilityTraitSearchField, UIAccessibilityTraitNotEnabled,
        UIAccessibilityTraitSelected,
    };
    for (unsigned i = 0; i < sizeof(flags) / sizeof(*flags); ++i)
        if (row->traits & (1u << i)) traits |= flags[i];
    self.accessibilityTraits = traits;
    if (self.actions == row->actions) return;
    self.actions = row->actions;
    NSMutableArray *custom = [NSMutableArray new];
    __weak LithAXElement *weak = self;
    void (^add)(uint32_t, NSString *) = ^(uint32_t bit, NSString *name) {
        if (!(row->actions & bit)) return;
        [custom addObject:[[UIAccessibilityCustomAction alloc] initWithName:name
            actionHandler:^BOOL(UIAccessibilityCustomAction *action) {
                (void)action;
                return [weak perform:bit value:nil];
            }]];
    };
    add(AXExpand, NSLocalizedString(@"Expand", nil));
    add(AXCollapse, NSLocalizedString(@"Collapse", nil));
    add(AXMenu, NSLocalizedString(@"Show menu", nil));
    if (row->actions & AXSetValue) add(AXFocus, NSLocalizedString(@"Edit", nil));
    self.accessibilityCustomActions = custom;
}
@end

@implementation LithAXAdapter
- (void)indirectScribbleInteraction:(UIIndirectScribbleInteraction *)interaction
              requestElementsInRect:(CGRect)rect completion:(void (^)(NSArray<UIScribbleElementIdentifier> *))completion {
    LITH_SESSION_SCOPE(self.session);
    NSMutableArray *ids = [NSMutableArray array];
    for (size_t i = 0; ; ++i) {
        ScribbleField f = lith_ios_scribble_field(i);
        if (!f.node) break;
        if (CGRectIntersectsRect(rect, CGRectMake(f.x, f.y, f.width, f.height))) [ids addObject:@(f.node)];
    }
    completion(ids);
}
- (CGRect)indirectScribbleInteraction:(UIIndirectScribbleInteraction *)interaction frameForElement:(UIScribbleElementIdentifier)key {
    LITH_SESSION_SCOPE(self.session);
    ScribbleField f = fieldFor([(NSNumber *)key unsignedLongLongValue]);
    return f.node ? CGRectMake(f.x, f.y, f.width, f.height) : CGRectNull;
}
- (BOOL)indirectScribbleInteraction:(UIIndirectScribbleInteraction *)interaction isElementFocused:(UIScribbleElementIdentifier)key {
    LITH_SESSION_SCOPE(self.session);
    return fieldFor([(NSNumber *)key unsignedLongLongValue]).focused && lith_ios_focused_editor() != nil;
}
// Focus crosses T1. Wait for both the committed field and the native first responder.
- (void)resolveField:(uint64_t)node request:(uint64_t)request attempts:(int)left
          completion:(void (^)(UIResponder<UITextInput> *))completion {
    LITH_SESSION_SCOPE(self.session);
    ScribbleField f = fieldFor(node);
    if (!self.view || !f.node || self.focusRequest != request) { completion(nil); return; }
    UIResponder<UITextInput> *editor = f.focused ? lith_ios_focused_editor() : nil;
    if (editor || !left) { completion(editor); return; }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 60), dispatch_get_main_queue(), ^{
        [self resolveField:node request:request attempts:left - 1 completion:completion];
    });
}
- (void)indirectScribbleInteraction:(UIIndirectScribbleInteraction *)interaction
               focusElementIfNeeded:(UIScribbleElementIdentifier)key referencePoint:(CGPoint)point
                         completion:(void (^)(UIResponder<UITextInput> *))completion {
    LITH_SESSION_SCOPE(self.session);
    uint64_t node = [(NSNumber *)key unsignedLongLongValue];
    ScribbleField f = fieldFor(node);
    uint64_t request = ++_focusRequest;
    if (!f.node || (!f.focused && !lith_ios_ax_action(node, AXFocus, (AXText){0}))) { completion(nil); return; }
    [self resolveField:node request:request attempts:30 completion:completion];
}
- (void)statusChanged:(NSNotification *)note {
    if (!UIAccessibilityIsVoiceOverRunning() && !UIAccessibilityIsSwitchControlRunning()) {
        [_timer invalidate];
        self.timer = nil;
        return;
    }
    if (_timer) return;
    LITH_SESSION_SCOPE(self.session);
    lith_ios_ax_activate();
    __weak LithAXAdapter *weak = self;
    self.timer = [NSTimer timerWithTimeInterval:0.1 repeats:YES block:^(NSTimer *timer) {
        LithAXAdapter *owner = weak;
        if (!owner.view) { [timer invalidate]; return; }
        LITH_SESSION_SCOPE(owner.session);
        lith_a11y_drain();
    }];
    [NSRunLoop.mainRunLoop addTimer:_timer forMode:NSRunLoopCommonModes];
}
- (void)stop {
    [NSNotificationCenter.defaultCenter removeObserver:self];
    [_timer invalidate];
    if (_scribble) [self.view removeInteraction:_scribble];
    self.scribble = nil;
    self.view.accessibilityElements = nil;
    self.view.accessibilityViewIsModal = NO;
    self.view = nil;
    self.elements = nil;
}
- (void)dealloc { lith_session_release(_session); }
@end

void lith_ios_ax_attach(UIView *view) {
    if (![view isKindOfClass:UIView.class]) return;
    LithAXAdapter *adapter = [LithAXAdapter new];
    adapter.view = view;
    adapter.session = lith_session_current();
    LithAXAdapter *old = CFBridgingRelease(lith_ios_ax_bind(1, (__bridge_retained void *)adapter));
    [old stop];
    if (old == adapter) return;
    NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
    [nc addObserver:adapter selector:@selector(statusChanged:) name:UIAccessibilityVoiceOverStatusDidChangeNotification object:nil];
    [nc addObserver:adapter selector:@selector(statusChanged:) name:UIAccessibilitySwitchControlStatusDidChangeNotification object:nil];
    adapter.scribble = [[UIIndirectScribbleInteraction alloc] initWithDelegate:adapter];
    [view addInteraction:adapter.scribble];
    lith_ios_ax_activate();
    [adapter statusChanged:nil];
}
void lith_ios_ax_detach(UIView *view) {
    (void)view; // The layer delegate can already be gone. The session still owns the adapter.
    LithAXAdapter *old = CFBridgingRelease(lith_ios_ax_bind(1, NULL));
    [old stop];
}
void lith_ios_ax_wake(void) {
    void *session = lith_session_current();
    dispatch_async(dispatch_get_main_queue(), ^{
        LITH_SESSION_SCOPE(session);
        lith_a11y_drain();
        lith_session_release(session);
    });
}
void lith_ios_ax_announce(void *raw, AXText text, bool assertive) {
    LithAXAdapter *owner = (__bridge LithAXAdapter *)raw;
    if (!owner.view.window.isKeyWindow || !text.len) return;
    NSAttributedString *message = [[NSAttributedString alloc] initWithString:string(text)
        attributes:@{UIAccessibilitySpeechAttributeAnnouncementPriority:
            assertive ? UIAccessibilityPriorityHigh : UIAccessibilityPriorityLow}];
    UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification, message);
}
void lith_ios_ax_publish(void *raw, const AXRow *rows, size_t count, bool modal, uint64_t focus) {
    LithAXAdapter *owner = (__bridge LithAXAdapter *)raw;
    UIView *view = owner.view;
    if (!view) return;
    NSMutableDictionary *next = [NSMutableDictionary dictionaryWithCapacity:count];
    NSMutableArray *ordered = [NSMutableArray arrayWithCapacity:count];
    for (size_t i = 0; i < count; ++i) {
        NSNumber *key = @(rows[i].node);
        LithAXElement *element = owner.elements[key];
        if (!element) {
            element = [[LithAXElement alloc] initWithAccessibilityContainer:view];
            element.node = rows[i].node;
            element.owner = owner;
        }
        [element apply:&rows[i]];
        next[key] = element;
        [ordered addObject:element];
    }
    // UIView implements UIAccessibilityContainer. Its explicit ordering
    // excludes invisible text proxies and keeps real native controls once.
    if (!modal) {
        for (UIView *child in view.subviews) {
            if (!child.hidden && !child.accessibilityElementsHidden &&
                (child.isAccessibilityElement || child.accessibilityElements.count)) [ordered addObject:child];
        }
    }
    BOOL changed = ![ordered isEqualToArray:view.accessibilityElements];
    BOOL moved = owner.focus != focus;
    owner.elements = next;
    owner.focus = focus;
    view.accessibilityViewIsModal = modal;
    if (changed) view.accessibilityElements = ordered;
    if ((changed || moved) && view.window.isKeyWindow)
        UIAccessibilityPostNotification(UIAccessibilityLayoutChangedNotification, moved ? next[@(focus)] : nil);
}
