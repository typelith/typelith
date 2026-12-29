#import "../native/surface_effect.h"
#import <assert.h>
#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#import <objc/message.h>

@interface EffectView : NSObject
@property unsigned changes, cursor;
@end
@implementation EffectView
- (BOOL)isFlipped { return YES; }
- (id)window { return self; }
- (BOOL)isKeyWindow { return YES; }
- (void)lithCursor:(unsigned)value {
    assert(NSThread.isMainThread);
    self.changes++;
    self.cursor = value;
}
@end

// Inspect the real AppKit objects and invoke their installed target without
// entering AppKit's modal tracking loop (this test runs without a display).
static int tracked, selected;
static BOOL inspectMenu(NSMenu *menu, SEL cmd, NSMenuItem *position, NSPoint point, NSView *view) {
    assert(NSThread.isMainThread && point.x == 1 && point.y == 2);
    assert(!menu.autoenablesItems && menu.numberOfItems == 3);
    assert(![menu itemAtIndex:0].enabled && [menu itemAtIndex:1].separatorItem);
    NSMenu *sub = [menu itemAtIndex:2].submenu;
    assert(sub.numberOfItems == 1);
    NSMenuItem *entry = [sub itemAtIndex:0];
    assert(entry.enabled && entry.state == NSControlStateValueOn);
    assert(entry.attributedTitle.length && [entry.title isEqualToString:@"Delete"]);
    assert([entry.keyEquivalent isEqualToString:@"d"] && entry.keyEquivalentModifierMask == NSEventModifierFlagCommand);
    if (++tracked == 1) {
        ((void (*)(id, SEL, id))objc_msgSend)(entry.target, entry.action, entry);
        return YES;
    }
    return NO;
}
static void selection(void *token, uint64_t request, uint64_t item) {
    assert(NSThread.isMainThread && request == 73 && item == (selected ? 0 : 2));
    ++selected;
}
static int replied;
static void reply(void *token, uint64_t request, uint64_t item) {
    assert(NSThread.isMainThread && request == 72 && !item);
    ++replied;
}
// Capture the performer call without requiring a Force Touch trackpad.
static unsigned feedbackCount;
static BOOL reduced;
@interface FeedbackProbe : NSObject <NSHapticFeedbackPerformer>
@end
@implementation FeedbackProbe
- (void)performFeedbackPattern:(NSHapticFeedbackPattern)pattern performanceTime:(NSHapticFeedbackPerformanceTime)time {
    const NSHapticFeedbackPattern expected[] = {
        NSHapticFeedbackPatternGeneric, NSHapticFeedbackPatternAlignment, NSHapticFeedbackPatternLevelChange,
        NSHapticFeedbackPatternLevelChange, NSHapticFeedbackPatternGeneric, NSHapticFeedbackPatternAlignment,
        NSHapticFeedbackPatternLevelChange
    };
    assert(NSThread.isMainThread && time == NSHapticFeedbackPerformanceTimeNow);
    assert(feedbackCount < 7 && expected[feedbackCount] == pattern);
    ++feedbackCount;
}
@end
static id performer(id owner, SEL cmd) { return [FeedbackProbe new]; }
static BOOL motion(id owner, SEL cmd) { return reduced; }
static void checkFeedback(void *raw) {
    Method feedback = class_getClassMethod(NSHapticFeedbackManager.class, @selector(defaultPerformer));
    Method setting = class_getInstanceMethod(NSWorkspace.class, @selector(accessibilityDisplayShouldReduceMotion));
    IMP oldFeedback = method_setImplementation(feedback, (IMP)performer);
    IMP oldMotion = method_setImplementation(setting, (IMP)motion);
    for (unsigned i = 0; i < 7; ++i)
        assert(lith_effect(raw, 0, Haptic, i, 0, 0, 0, 0, NULL, 0, NULL, NULL));
    [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
    assert(feedbackCount == 7);
    reduced = YES;
    assert(lith_effect(raw, 0, Haptic, 6, 0, 0, 0, 0, NULL, 0, NULL, NULL));
    [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    assert(feedbackCount == 7);
    method_setImplementation(feedback, oldFeedback);
    method_setImplementation(setting, oldMotion);
}
static int fired, released;
static void barReply(void *token, uint64_t request, uint64_t item) {
    assert(NSThread.isMainThread && request >= 80 && request <= 82);
    if (!item) ++released;
    else { assert(request == 81 && item == 2); ++fired; }
}
static void checkBar(CAMetalLayer *layer, void *raw, const NativeMenuEntry *items) {
    for (unsigned i = 0; i < 7; ++i)
        assert(lith_effect(raw, 0, Haptic, i, 0, 99, 0, 0, NULL, 0, NULL, NULL));
    assert(!lith_effect(raw, 0, Haptic, 7, 0, 0, 0, 0, NULL, 0, NULL, NULL));
    NativeMenuEntry rows[] = {items[0], items[1], items[2], items[3]};
    rows[2].flags |= 4 << 7; // localized View group
    for (int n = 80; n < 82; ++n)
        assert(lith_effect(raw, 0, MenuBar, 0, n, 0, 0, 0, rows, 4, barReply, NULL));
    [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    NSMenu *bar = LithMenuBar(layer);
    assert(released == 1 && bar.numberOfItems == 6);
    assert([[[bar itemArray] valueForKey:@"title"] isEqual:(@[@"App",@"File",@"Edit",@"More",@"Window",@"Help"])]);
    NSMenu *app = [bar itemAtIndex:0].submenu;
    assert([app itemAtIndex:0].action == @selector(orderFrontStandardAboutPanel:));
    assert([app itemAtIndex:2].action == @selector(terminate:));
    assert([[[app itemAtIndex:2] keyEquivalent] isEqual:@"q"]);
    assert(![[bar itemAtIndex:1].submenu itemAtIndex:0].enabled);
    assert([[bar itemAtIndex:2].submenu itemAtIndex:4].action == @selector(copy:));
    NSMenuItem *entry = [[bar itemAtIndex:3].submenu itemAtIndex:0];
    assert([entry.keyEquivalent isEqual:@"d"] && entry.keyEquivalentModifierMask == NSEventModifierFlagCommand);
    for (int i = 0; i < 2; ++i) ((void (*)(id, SEL, id))objc_msgSend)(entry.target, entry.action, entry);
    assert(fired == 2);
    assert(lith_effect(raw, 0, MenuBar, 0, 82, 0, 0, 0, rows, 4, barReply, NULL));
    [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    ((void (*)(id, SEL, id))objc_msgSend)(entry.target, entry.action, entry);
    assert(fired == 2 && released == 2 && bar == LithMenuBar(layer));
    assert(lith_effect(raw, 0, MenuBar, 0, 0, 0, 0, 0, NULL, 0, NULL, NULL));
    [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    assert(!LithMenuBar(layer) && released == 3);
}
int main(void) {
    @autoreleasepool {
        CAMetalLayer *layer = [CAMetalLayer layer];
        LDPConfigure(layer, YES, NO);
        EffectView *view = [EffectView new];
        LithEffectsAttach(layer, view);
        void *raw = (__bridge void *)layer;
        static const NativeMenuEntry items[] = {
            {1,-1,LithDisabled,(const uint8_t *)"copy",4},
            {0,-1,LithSeparator},
            {0,-1,LithSubmenu,(const uint8_t *)"More",4},
            {2,2,LithDestructive|LithChecked|LithRadio,(const uint8_t *)"Delete",6,(const uint8_t *)"Mod+D",5}
        };
        dispatch_group_t writers = dispatch_group_create();
        for (int i = 0; i < 2; ++i) {
            dispatch_group_async(writers, dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
                NativeMenuEntry deep[] = {items[2],items[2],items[3]};
                deep[1].parent = 0; deep[2].parent = 1;
                assert(!lith_effect(raw, i, ContextMenu, 0, 72, 99, 1, 2, deep, 3, reply, NULL));
                for (int n = 0; n < 64; ++n)
                    assert(lith_effect(raw, i, ContextMenu, 0, 72, 99, 1, 2, items, 4, reply, NULL));
                assert(!lith_effect(raw, i, ContextMenu, 0, 72, 99, 1, 2, items, 4, reply, NULL));
                for (int n = 0; n < 1000; ++n)
                    assert(lith_effect(raw, i, Cursor, n, 0, 0, 0, 0, NULL, 0, NULL, NULL));
            });
        }
        assert(!dispatch_group_wait(writers, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC)));
        assert(!lith_effect(raw, 0, Cursor, 1, 0, 0, 0, 0, NULL, 0, NULL, NULL));
        [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
        assert(replied == 128 && view.changes == 2 && view.cursor == 999);
        LithEffectsDetach(layer);
        LithEffectsAttach(layer, view);
        Method track = class_getInstanceMethod(NSMenu.class, @selector(popUpMenuPositioningItem:atLocation:inView:));
        IMP original = method_setImplementation(track, (IMP)inspectMenu);
        for (int i = 0; i < 2; i++)
            assert(lith_effect(raw, 0, ContextMenu, 0, 73, 0, 1, 2, items, 4, selection, NULL));
        // The menus go up from the run loop: turn it until both have answered; the assert below fails after 5 s.
        NSDate *limit = [NSDate dateWithTimeIntervalSinceNow:5];
        while (selected < 2 && limit.timeIntervalSinceNow > 0)
            [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
        method_setImplementation(track, original);
        assert(tracked == 2 && selected == 2);
        checkFeedback(raw);
        checkBar(layer, raw, items);
        assert(lith_effect(raw, 0, Cursor, 42, 0, 0, 0, 0, NULL, 0, NULL, NULL));
        LDPResign(layer);
        [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
        assert(view.changes == 2);
        LithEffectsDetach(layer);
        assert(!lith_effect(raw, 0, Haptic, 0, 0, 0, 0, 0, NULL, 0, NULL, NULL));
        puts("PASS both lanes, producer exclusion, latest cursor, stale menu cancellation, structured NSMenu selection and dismissal, 7 haptic patterns, reduced motion, bar replacement and detach");
    }
}
