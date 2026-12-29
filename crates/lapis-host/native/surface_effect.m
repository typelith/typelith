#import "surface_effect.h"
#import <objc/runtime.h>
#import <pthread.h>
#if TARGET_OS_IOS
#import <UIKit/UIKit.h>
#else
#import <AppKit/AppKit.h>
#endif

// Each ring has a single bound writer. Latest-state slots transfer one
// retained reference by exchange. Edges use release/acquire FIFO publication.
enum { Capacity = 64 };
typedef struct {
    _Atomic uint64_t owner, head, tail;
    void *edges[Capacity];
    _Atomic(void *) latest[4];
    _Atomic bool pending;
} Lane;

@interface LithMenuRow : NSObject {
@public
    uint64_t item;
    int32_t parent;
    uint32_t flags;
    NSString *title, *shortcut, *icon;
}
@end
@implementation LithMenuRow
@end

static NSString *menuString(const uint8_t *bytes, size_t length) {
    if (!length) return @"";
    if (!bytes || length > 4096) return nil;
    return [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
}

@interface LithEffectEnvelope : NSObject {
@public
    SurfaceEffect kind;
    uint32_t value, anchor;
    uint64_t epoch, request;
    CGPoint point;
    NSArray<LithMenuRow *> *rows;
    LithReply reply;
    void *token;
}
- (void)finish:(uint64_t)item;
@end
@implementation LithEffectEnvelope
- (void)finish:(uint64_t)item {
    LithReply send = reply;
    reply = NULL;
    if (send) send(token, request, item);
}
@end

@protocol LithEffectTarget
#if TARGET_OS_IOS
- (void)lithStatus:(uint32_t)value;
#else
- (void)lithCursor:(uint32_t)value;
- (void)lithChrome:(uint32_t)value;
- (void)syncReleasedButtons:(id)event;
#endif
@end

@interface LithEffects : NSObject
#if TARGET_OS_IOS
<UIEditMenuInteractionDelegate>
#endif
{
@public
    Lane lanes[2];
    __weak id view;
    DarwinPresenter *surface;
}
@property(strong) LithEffectEnvelope *menu;
#if TARGET_OS_IOS
@property(strong) UIEditMenuInteraction *interaction;
#else
@property(strong) LithEffectEnvelope *bar;
@property(strong) NSMenu *mainMenu;
@property(strong) NSMenu *previous;
// Menus the program shows while one is up wait their turn, as they did when the first held the main queue.
@property(strong) NSMutableArray<LithEffectEnvelope *> *waiting;
@property BOOL popping, serving;
- (void)focus:(BOOL)key;
#endif
- (void)drain:(unsigned)index;
@end

static char effectsKey;
@implementation LithEffects
- (void)selectItem:(uint64_t)item {
    LithEffectEnvelope *e = self.menu;
    self.menu = nil;
    if (e) [e finish:LDPCurrent(surface, e->epoch) ? item : 0];
}
#if TARGET_OS_IOS
- (UIMenu *)editMenuInteraction:(UIEditMenuInteraction *)interaction
          menuForConfiguration:(UIEditMenuConfiguration *)configuration
              suggestedActions:(NSArray<UIMenuElement *> *)suggestedActions {
    LithEffectEnvelope *e = self.menu;
    if (!e || ![(id)configuration.identifier isEqual:@(e->request)]) return nil;
    return [self menuFor:e parent:-1];
}
- (UIMenu *)menuFor:(LithEffectEnvelope *)e parent:(int32_t)parent {
    NSMutableArray *groups = [NSMutableArray array], *actions = [NSMutableArray array];
    __weak LithEffects *owner = self;
    for (NSUInteger i = 0; i < e->rows.count; ++i) {
        LithMenuRow *r = e->rows[i];
        if (r->parent != parent) continue;
        if (r->flags & LithSeparator) {
            if (actions.count) [groups addObject:[UIMenu menuWithTitle:@"" image:nil identifier:nil
                options:UIMenuOptionsDisplayInline children:actions.copy]];
            [actions removeAllObjects];
            continue;
        }
        UIImage *image = r->icon.length ? [UIImage systemImageNamed:r->icon] : nil;
        if (r->flags & LithSubmenu) {
            UIMenu *sub = [self menuFor:e parent:(int32_t)i];
            if (r->flags & LithDisabled) {
                UIAction *disabled = [UIAction actionWithTitle:r->title image:image identifier:nil handler:^(UIAction *a) {}];
                disabled.attributes = UIMenuElementAttributesDisabled;
                [actions addObject:disabled];
            } else [actions addObject:[UIMenu menuWithTitle:r->title image:image identifier:nil options:0 children:sub.children]];
            continue;
        }
        UIAction *action = [UIAction actionWithTitle:r->title image:image identifier:nil handler:^(UIAction *a) {
            LithEffects *target = owner;
            if (target.menu == e) [target selectItem:r->item];
        }];
        if (r->shortcut.length) action.subtitle = r->shortcut;
        action.attributes = (r->flags & LithDisabled ? UIMenuElementAttributesDisabled : 0)
            | (r->flags & LithDestructive ? UIMenuElementAttributesDestructive : 0);
        action.state = r->flags & LithChecked ? UIMenuElementStateOn : UIMenuElementStateOff;
        [actions addObject:action];
    }
    if (actions.count) [groups addObject:[UIMenu menuWithTitle:@"" image:nil identifier:nil
        options:UIMenuOptionsDisplayInline children:actions]];
    return [UIMenu menuWithChildren:groups];
}
- (void)editMenuInteraction:(UIEditMenuInteraction *)interaction
       willDismissMenuForConfiguration:(UIEditMenuConfiguration *)configuration
       animator:(id<UIEditMenuInteractionAnimating>)animator {
    LithEffectEnvelope *e = self.menu;
    if (!e || ![(id)configuration.identifier isEqual:@(e->request)]) return;
    [animator addCompletion:^{ if (e && self.menu == e) [self selectItem:0]; }];
}
#else
- (NSMenu *)menuFor:(LithEffectEnvelope *)e parent:(int32_t)parent {
    NSMenu *menu = [NSMenu new];
    menu.autoenablesItems = NO;
    for (NSUInteger i = 0; i < e->rows.count; ++i) {
        LithMenuRow *r = e->rows[i];
        if (r->parent != parent) continue;
        if (r->flags & LithSeparator) { [menu addItem:NSMenuItem.separatorItem]; continue; }
        NSMenuItem *entry = [menu addItemWithTitle:r->title action:NULL keyEquivalent:@""];
        entry.tag = r->flags & LithSubmenu ? r->flags >> 7 : r->flags;
        entry.enabled = !(r->flags & LithDisabled);
        if (r->icon.length) entry.image = [NSImage imageWithSystemSymbolName:r->icon accessibilityDescription:nil];
        if (r->flags & LithSubmenu) {
            entry.submenu = [self menuFor:e parent:(int32_t)i];
            entry.submenu.title = r->title;
            continue;
        }
        entry.action = e->kind == MenuBar ? @selector(activate:) : @selector(choose:);
        entry.target = self;
        entry.representedObject = @(r->item);
        entry.state = r->flags & LithChecked ? NSControlStateValueOn : NSControlStateValueOff;
        if (r->flags & LithRadio) entry.onStateImage = [NSImage imageWithSystemSymbolName:@"circle.fill" accessibilityDescription:nil];
        if (r->flags & LithDestructive) entry.attributedTitle = [[NSAttributedString alloc]
            initWithString:r->title attributes:@{NSForegroundColorAttributeName:NSColor.systemRedColor}];
        if (r->shortcut.length) {
            NSArray *parts = [r->shortcut.lowercaseString componentsSeparatedByString:@"+"];
            NSString *key = parts.lastObject;
            NSDictionary *named = @{@"backspace":@"\b", @"enter":@"\r", @"escape":@"\033", @"space":@" ", @"tab":@"\t",
                                    @"arrowup":@"\uf700", @"arrowdown":@"\uf701", @"arrowleft":@"\uf702", @"arrowright":@"\uf703", @"delete":@"\uf728"};
            key = named[key] ?: key;
            if (key.length == 1) {
                entry.keyEquivalent = key;
                entry.keyEquivalentModifierMask =
                    (([parts containsObject:@"mod"] || [parts containsObject:@"meta"]) ? NSEventModifierFlagCommand : 0)
                    | ([parts containsObject:@"shift"] ? NSEventModifierFlagShift : 0)
                    | ([parts containsObject:@"ctrl"] ? NSEventModifierFlagControl : 0)
                    | ([parts containsObject:@"alt"] ? NSEventModifierFlagOption : 0);
            } else entry.title = [r->title stringByAppendingFormat:@"   %@", r->shortcut];
        }
    }
    return menu;
}
// Only the key window owns NSApp.mainMenu. Keep selections separate from
// modal popup completion, including when both are tracking at once.
- (void)focus:(BOOL)key {
    if (!self.mainMenu) return;
    if (key && NSApp.mainMenu != self.mainMenu) {
        self.previous = NSApp.mainMenu;
        NSApp.mainMenu = self.mainMenu;
    } else if (!key && NSApp.mainMenu == self.mainMenu) {
        NSApp.mainMenu = self.previous;
        self.previous = nil;
    }
}
- (BOOL)validateMenuItem:(NSMenuItem *)sender {
    // The Edit menu uses AppKit validation for responder-chain commands.
    return !(sender.tag & LithDisabled);
}
- (void)activate:(NSMenuItem *)sender {
    NSMenu *top = sender.menu;
    while (top.supermenu) top = top.supermenu;
    LithEffectEnvelope *e = self.bar;
    if (e && e->reply && top == self.mainMenu && sender.enabled && [(NSView *)view window].isKeyWindow)
        e->reply(e->token, e->request, [sender.representedObject unsignedLongLongValue]);
}
- (NSMenu *)buildBar:(LithEffectEnvelope *)e {
    NSMenu *source = [self menuFor:e parent:-1];
    NSMenu *bar = [NSMenu new];
    bar.autoenablesItems = NO;
    NSArray *names = @[@"App", @"File", @"Edit", @"View", @"Window", @"Help"];
    NSMutableArray *groups = [NSMutableArray array];
    for (NSString *name in names) {
        NSMenuItem *group = [bar addItemWithTitle:name action:NULL keyEquivalent:@""];
        group.submenu = [[NSMenu alloc] initWithTitle:name];
        group.submenu.autoenablesItems = NO;
        [groups addObject:group];
    }
    for (NSMenuItem *item in source.itemArray) {
        [source removeItem:item];
        NSMenuItem *file = groups[1];
        if (!item.submenu) { [file.submenu addItem:item]; continue; }
        NSUInteger index = item.tag ? item.tag - 1 : [names indexOfObject:item.title];
        if (index == NSNotFound) { [bar insertItem:item atIndex:bar.numberOfItems - 1]; continue; }
        NSMenuItem *group = groups[index];
        group.title = item.title;
        group.submenu.title = item.title;
        group.enabled = item.enabled;
        group.image = item.image;
        for (NSMenuItem *child in item.submenu.itemArray) {
            [item.submenu removeItem:child];
            [group.submenu addItem:child];
        }
    }
    NSMenu *app = [bar itemAtIndex:0].submenu;
    NSString *name = NSProcessInfo.processInfo.processName;
    [app insertItemWithTitle:[@"About " stringByAppendingString:name] action:@selector(orderFrontStandardAboutPanel:) keyEquivalent:@"" atIndex:0];
    [app addItem:NSMenuItem.separatorItem];
    [app addItemWithTitle:[@"Quit " stringByAppendingString:name] action:@selector(terminate:) keyEquivalent:@"q"];
    NSMenu *edit = [bar itemAtIndex:2].submenu;
    edit.autoenablesItems = YES;
    if (edit.numberOfItems) [edit addItem:NSMenuItem.separatorItem];
    [edit addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
    [edit addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"Z"];
    [edit addItem:NSMenuItem.separatorItem];
    [edit addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [edit addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [edit addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [edit addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    // Keep the installed menu and its group handles stable across updates.
    // Replace each submenu as a unit so old targets lose their supermenu.
    NSMenu *installed = self.mainMenu;
    if (!installed) return bar;
    while (installed.numberOfItems > bar.numberOfItems)
        [installed removeItemAtIndex:installed.numberOfItems - 1];
    for (NSInteger i = 0; i < bar.numberOfItems; ++i) {
        NSMenuItem *next = [bar itemAtIndex:i];
        NSMenuItem *group = i < installed.numberOfItems ? [installed itemAtIndex:i]
            : [installed addItemWithTitle:next.title action:NULL keyEquivalent:@""];
        NSMenu *submenu = next.submenu;
        next.submenu = nil;
        group.title = next.title;
        group.enabled = next.enabled;
        group.image = next.image;
        group.submenu = submenu;
    }
    return installed;
}
- (void)choose:(NSMenuItem *)sender {
    [self selectItem:[sender.representedObject unsignedLongLongValue]];
}
#endif
- (void)apply:(LithEffectEnvelope *)e {
    id target = view;
#if !TARGET_OS_IOS
    // A bar is window state. Resizes and temporary occlusion do not invalidate it.
    if (target && e->kind == MenuBar) {
        if (!e->rows) [self focus:NO];
        [self.bar finish:0];
        self.bar = e->rows ? e : nil;
        self.mainMenu = self.bar ? [self buildBar:e] : nil;
        [self focus:[(NSView *)target window].isKeyWindow];
        return;
    }
#endif
    if (!target || !LDPCurrent(surface, e->epoch) ||
        (e->anchor && !LDPAnchor(surface, e->anchor))) {
        [e finish:0];
        return;
    }
#if TARGET_OS_IOS
    UIView *v = target;
    UIViewController *controller = v.window.rootViewController;
    // Before the window is key too: the first scheme comes with the first frame.
    if (e->kind == StatusBar && [controller respondsToSelector:@selector(lithStatus:)])
        [(id<LithEffectTarget>)controller lithStatus:e->value];
    if (!v.window.isKeyWindow) { [e finish:0]; return; }
    if (e->kind == Haptic && !UIAccessibilityIsReduceMotionEnabled()) {
        if (!e->value) [[UISelectionFeedbackGenerator new] selectionChanged];
        else if (e->value <= 3) {
            const UIImpactFeedbackStyle impact[] = {UIImpactFeedbackStyleLight, UIImpactFeedbackStyleMedium, UIImpactFeedbackStyleHeavy};
            [[[UIImpactFeedbackGenerator alloc] initWithStyle:impact[e->value - 1]] impactOccurred];
        } else {
            const UINotificationFeedbackType note[] = {UINotificationFeedbackTypeSuccess, UINotificationFeedbackTypeWarning, UINotificationFeedbackTypeError};
            [[UINotificationFeedbackGenerator new] notificationOccurred:note[e->value - 4]];
        }
    }
#else
    NSView *v = target;
    if (e->kind == Chrome) [(id<LithEffectTarget>)v lithChrome:e->value];
    // Kept for when the window is key: TS sends a style once.
    if (e->kind == Cursor) [(id<LithEffectTarget>)v lithCursor:e->value];
    if (!v.window.isKeyWindow) { [e finish:0]; return; }
    if (e->kind == Haptic && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
        const NSHapticFeedbackPattern pattern[] = {
            NSHapticFeedbackPatternGeneric, NSHapticFeedbackPatternAlignment, NSHapticFeedbackPatternLevelChange,
            NSHapticFeedbackPatternLevelChange, NSHapticFeedbackPatternGeneric, NSHapticFeedbackPatternAlignment,
            NSHapticFeedbackPatternLevelChange
        };
        [NSHapticFeedbackManager.defaultPerformer performFeedbackPattern:pattern[e->value]
                                                        performanceTime:NSHapticFeedbackPerformanceTimeNow];
    }
#endif
    if (e->kind != ContextMenu) return;
#if !TARGET_OS_IOS
    if (self.menu || self.popping) {
        if (!self.waiting) self.waiting = [NSMutableArray array];
        [self.waiting addObject:e];
        return;
    }
#endif
    if (self.menu) { [e finish:0]; return; }
    self.menu = e;
#if TARGET_OS_IOS
    if (!self.interaction) {
        self.interaction = [[UIEditMenuInteraction alloc] initWithDelegate:self];
        [v addInteraction:self.interaction];
    }
    [self.interaction presentEditMenuWithConfiguration:
        [UIEditMenuConfiguration configurationWithIdentifier:@(e->request) sourcePoint:e->point]];
#else
    NSMenu *menu = [self menuFor:e parent:-1];
    CGPoint point = e->point;
    if (!v.isFlipped) point.y = v.bounds.size.height - point.y;
    // From the run loop, not from this main-queue block: a modal menu inside one keeps the queue from being served.
    // The menus that waited follow in the same turn of the run loop.
    void (^show)(void) = ^{
        if (self.menu != e) return;
        self.popping = YES;
        [menu popUpMenuPositioningItem:nil atLocation:point inView:v];
        self.popping = NO;
        if ([v respondsToSelector:@selector(syncReleasedButtons:)]) [(id<LithEffectTarget>)v syncReleasedButtons:nil];
        if (self.menu == e) [self selectItem:0];
    };
    if (self.serving) { show(); return; }
    CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopCommonModes, ^{
        self.serving = YES;
        show();
        while (self.waiting.count) {
            LithEffectEnvelope *next = self.waiting.firstObject;
            [self.waiting removeObjectAtIndex:0];
            [self apply:next];
        }
        self.serving = NO;
    });
    CFRunLoopWakeUp(CFRunLoopGetMain());
#endif
}
- (void)drain:(unsigned)index {
    Lane *q = &lanes[index];
    // Clear before consuming. A concurrent publication either participates
    // in this drain or schedules a successor, including during modal loops.
    atomic_exchange(&q->pending, false);
    for (int i = 0; i < 4; i++) {
        void *item = atomic_exchange(&q->latest[i], NULL);
        if (item) [self apply:CFBridgingRelease(item)];
    }
    for (unsigned n = 0; n < Capacity; n++) {
        uint64_t head = atomic_load(&q->head);
        if (head == atomic_load_explicit(&q->tail, memory_order_acquire)) break;
        LithEffectEnvelope *item = CFBridgingRelease(q->edges[head % Capacity]);
        atomic_store_explicit(&q->head, head + 1, memory_order_release);
        [self apply:item];
    }
}
@end

void LithEffectsAttach(CAMetalLayer *layer, id view) {
    LithEffects *effects = [LithEffects new];
    effects->view = view;
    effects->surface = LDPSurface(layer);
    objc_setAssociatedObject(layer, &effectsKey, effects, OBJC_ASSOCIATION_RETAIN);
}
#if !TARGET_OS_IOS
NSMenu *LithMenuBar(CAMetalLayer *layer) {
    LithEffects *effects = objc_getAssociatedObject(layer, &effectsKey);
    return effects.mainMenu;
}
void LithMenuFocus(CAMetalLayer *layer, BOOL key) {
    LithEffects *effects = objc_getAssociatedObject(layer, &effectsKey);
    [effects focus:key];
}
#endif
void LithEffectsDetach(CAMetalLayer *layer) {
    LithEffects *effects = objc_getAssociatedObject(layer, &effectsKey);
    if (!effects) return;
    [effects selectItem:0];
#if !TARGET_OS_IOS
    for (LithEffectEnvelope *e in effects.waiting) [e finish:0];
    effects.waiting = nil;
#endif
#if TARGET_OS_IOS
    if (effects.interaction) [(UIView *)effects->view removeInteraction:effects.interaction];
#else
    [effects focus:NO];
    [effects.bar finish:0];
    effects.bar = nil;
    effects.mainMenu = nil;
#endif
    effects->view = nil;
    objc_setAssociatedObject(layer, &effectsKey, nil, OBJC_ASSOCIATION_ASSIGN);
}

int lith_effect(void *raw, unsigned index, SurfaceEffect kind, uint32_t value,
                uint64_t request, uint32_t anchor, double x, double y,
                const NativeMenuEntry *items, size_t count, LithReply reply, void *token) {
    @autoreleasepool {
        LithEffects *effects = objc_getAssociatedObject((__bridge id)raw, &effectsKey);
        if (!effects || index > 1 || kind > MenuBar || (kind == Haptic && value > 6)) return 0;
#if TARGET_OS_IOS
        if (kind == Chrome || kind == Cursor || kind == MenuBar) return 0;
#else
        if (kind == StatusBar) return 0;
#endif
        uint64_t epoch = LDPAcquire(effects->surface);
        if (!epoch && kind != MenuBar) return 0;
        Lane *q = &effects->lanes[index];
        uint64_t writer, owner = 0;
        if (pthread_threadid_np(NULL, &writer)) return 0;
        if (!atomic_compare_exchange_strong(&q->owner, &owner, writer) && owner != writer) return 0;
        LithEffectEnvelope *e = [LithEffectEnvelope new];
        e->kind = kind;
        e->value = value;
        e->epoch = epoch;
        e->anchor = anchor;
        e->request = request;
        if (kind == MenuBar && !count && (token || reply || request)) return 0;
        if (kind == ContextMenu || (kind == MenuBar && count)) {
            if (!items || !count || count > 128 || !reply || !request || !isfinite(x) || !isfinite(y)) return 0;
            NSMutableArray *rows = [NSMutableArray array];
            NSMutableSet *ids = [NSMutableSet set];
            for (size_t i = 0; i < count; i++) {
                NativeMenuEntry v = items[i];
                uint32_t role = v.flags >> 7;
                if ((role && (kind != MenuBar || role > 6 || !(v.flags & LithSubmenu))) || v.parent < -1 || (v.parent >= 0 &&
                    ((size_t)v.parent >= i || !(items[v.parent].flags & LithSubmenu) || (v.flags & LithSubmenu)))) return 0;
                LithMenuRow *r = [LithMenuRow new];
                r->item = v.id; r->flags = v.flags; r->parent = v.parent;
                r->title = menuString(v.title, v.title_len);
                r->icon = menuString(v.icon, v.icon_len);
                r->shortcut = menuString(v.shortcut, v.shortcut_len);
                if (!r->title || !r->icon || !r->shortcut) return 0;
                if (v.flags & LithSeparator) {
                    if (v.flags != LithSeparator || v.id || r->title.length) return 0;
                } else if (!r->title.length || (v.flags & LithSubmenu ? v.id != 0 : !v.id)) return 0;
                if (v.id && [ids containsObject:@(v.id)]) return 0;
                if (v.id) [ids addObject:@(v.id)];
                [rows addObject:r];
            }
            if (!ids.count) return 0;
            e->point = CGPointMake(x,y);
            e->rows = rows.copy;
            e->reply = reply;
            e->token = token;
        }
        if (kind == Haptic || kind == ContextMenu) {
            uint64_t tail = atomic_load(&q->tail);
            if (tail - atomic_load_explicit(&q->head, memory_order_acquire) == Capacity) return 0;
            q->edges[tail % Capacity] = (__bridge_retained void *)e;
            atomic_store_explicit(&q->tail, tail + 1, memory_order_release);
        } else {
            int slot = kind == Cursor ? 0 : kind == Chrome ? 1 : kind == MenuBar ? 3 : 2;
            void *old = atomic_exchange(&q->latest[slot], (__bridge_retained void *)e);
            if (old) {
                LithEffectEnvelope *prior = CFBridgingRelease(old);
                if (prior->reply) dispatch_async(dispatch_get_main_queue(), ^{ [prior finish:0]; });
            }
        }
        if (!atomic_exchange(&q->pending, true))
            dispatch_async(dispatch_get_main_queue(), ^{ [effects drain:index]; });
        return 1;
    }
}
