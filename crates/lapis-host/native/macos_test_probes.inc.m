// Continuous wheel input for tools/darwin/frame-pacing.mjs (LITH_UI_TEST_INPUT=x,y,scrollX,scrollY, LITH_UI_TEST_WHEEL=only).
// Included into macos.m for the `test-probes` Cargo feature, driven by the main-thread timer in start_probes.
static void test_input_step(LithCtx *c, Probe *p) {
  if (p->parsed == 0) {
    const char *e = getenv("LITH_UI_TEST_INPUT");
    p->parsed = (e != NULL && sscanf(e, "%lf,%lf,%lf,%lf", &p->v[0], &p->v[1], &p->v[2], &p->v[3]) == 4) ? 1 : -1;
  }

  if (p->parsed < 0 || c == nil) return;
  uint64_t now = clock_gettime_nsec_np(CLOCK_MONOTONIC);
  // One wheel notch every LITH_UI_TEST_WHEEL_MS (default 100) ms, up and down, reversing every 10 notches.
  if (p->wheel_gap == 0) {
    const char *ms = getenv("LITH_UI_TEST_WHEEL_MS");
    int m = ms != NULL ? atoi(ms) : 100;
    p->wheel_gap = (m > 0 ? (uint64_t)m : 100ull) * 1000000ull;
  }
  if (now - p->wheel_ns >= p->wheel_gap) {
    p->wheel_ns = now;
    NSWindow *w2 = c.window;
    LithMacView *v2 = (LithMacView *)w2.contentView;
    NSPoint sc = NSMakePoint(p->v[2], w2.contentView.bounds.size.height - p->v[3]);
    int dir = ((p->wheel_n++ / 10) & 1) ? 6 : -6;
    CGEventRef ce = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitLine, 1, dir);
    NSPoint sp = [w2 convertPointToScreen:sc];
    CGEventSetLocation(ce, CGPointMake(sp.x, NSScreen.screens[0].frame.size.height - sp.y));
    NSEvent *we = [NSEvent eventWithCGEvent:ce];
    CFRelease(ce);
    [v2 scrollWheel:we];
    if (lith_ui_debug_present() && p->wheel_n % 10 == 1)
      fprintf(stderr, "LAPIS_WHEEL %d\n", p->wheel_n);
  }
}

// Never order the window in. The callbacks record even a refused activation without touching the foreground.
int lith_mac_window_selftest(char *out, int cap) {
  if (!pthread_main_np()) return -1;
  @autoreleasepool {
    [NSApplication sharedApplication];
    NSMenu *previous = NSApp.windowsMenu;
    NSApp.windowsMenu = [[NSMenu alloc] initWithTitle:@"Window"];
    LithCtx *c = [LithCtx new];
    NSWindow *win = [[LithWindow alloc] initWithContentRect:NSMakeRect(0, 0, 240, 120)
        styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
    c.window = win;
    win.releasedWhenClosed = NO;
    void *ctx = (__bridge void *)c;
    NSMutableString *log = [NSMutableString string];
    if (lith_mac_set_title(ctx, (const uint8_t *)"", 0) && win.title.length == 0) [log appendString:@"empty\n"];
    const uint8_t title[] = "会话 ✨";
    if (lith_mac_set_title(ctx, title, sizeof title - 1)) {
      [log appendFormat:@"title %@\nmenu %@\n", win.title, [NSApp.windowsMenu itemWithTitle:win.title].title];
    }
    __block BOOL granted = YES;
    BOOL (^front)(NSWindow *) = ^BOOL(NSWindow *target) {
      [log appendString:target == win ? @"front " : @"wrong window "];
      return granted;
    };
    dispatch_block_t attention = ^{ [log appendString:@"attention "]; };
    int accepted = activate_window(c, false, front, attention);
    [log appendFormat:@"%d\n", accepted];
    accepted = activate_window(c, true, front, attention);
    [log appendFormat:@"%d\n", accepted];
    granted = NO;
    accepted = activate_window(c, true, front, attention);
    [log appendFormat:@"%d\n", accepted];
    c.container = win.contentView;
    [log appendFormat:@"mounted %d %d %@\n", lith_mac_set_title(ctx, NULL, 0), activate_window(c, true, front, attention), win.title];
    c.container = nil;
    c.retiring = YES;
    [log appendFormat:@"retiring %d %d\n", lith_mac_set_title(ctx, NULL, 0), activate_window(c, false, front, attention)];
    [log appendFormat:@"visible %d\n", win.isVisible];
    [win close];
    NSApp.windowsMenu = previous;
    return snprintf(out, cap, "%s", log.UTF8String);
  }
}
