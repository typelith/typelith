// Run on the same console session as lith dev before claiming physical coverage.
// AppKit may order a window front even when WindowServer has no active display.
#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>

int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    uint32_t active = 0;
    CGError result = CGGetActiveDisplayList(0, NULL, &active);
    NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 400, 180)
                                                 styleMask:NSWindowStyleMaskTitled
                                                   backing:NSBackingStoreBuffered defer:NO];
    window.releasedWhenClosed = NO;
    [window center];
    [window makeKeyAndOrderFront:nil];
    [window display];
    BOOL clipboard = NSPasteboard.generalPasteboard != nil;
    printf("CGError=%d active=%u screens=%lu visible=%d attached=%d pasteboard=%d\n",
           result, active, (unsigned long)NSScreen.screens.count, window.visible,
           window.screen != nil, clipboard);
    BOOL ready = result == kCGErrorSuccess && active && window.visible && window.screen && clipboard;
    [window close];
    return ready ? 0 : 1;
  }
}
