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

// An unshown window double that lets lith_mac_window_selftest exercise zoom, async miniaturize/deminiaturize,
// async toggleFullScreen, and performWindowDragWithEvent: without ordering any window onto the desktop.
@interface LithProbeWindow : LithWindow
@property BOOL fakeZoomed;
@property BOOL fakeMini;
@property BOOL fakeFull;
@property(strong) NSEvent *draggedWith;
@property(strong) NSMutableArray<NSString *> *ops;
@end
@implementation LithProbeWindow
- (BOOL)isZoomed { return self.fakeZoomed; }
- (BOOL)isMiniaturized { return self.fakeMini; }
- (NSWindowStyleMask)styleMask {
  NSWindowStyleMask m = [super styleMask];
  return self.fakeFull ? (m | NSWindowStyleMaskFullScreen) : (m & ~NSWindowStyleMaskFullScreen);
}
- (void)zoom:(id)sender {
  [self.ops addObject:@"zoom"];
  self.fakeZoomed = !self.fakeZoomed;
}
- (void)miniaturize:(id)sender {
  [self.ops addObject:@"miniaturize"];
}
- (void)deminiaturize:(id)sender {
  [self.ops addObject:@"deminiaturize"];
}
- (void)toggleFullScreen:(id)sender {
  [self.ops addObject:@"toggleFullScreen"];
}
- (void)performWindowDragWithEvent:(NSEvent *)event {
  self.draggedWith = event;
  [self.ops addObject:@"drag"];
}
@end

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

    // Custom title bar, titleBarArea, resize, async setState, drag and user double-click setting (still never ordered in).
    LithCtx *c2 = [LithCtx new];
    c2.customTitleBar = YES;
    c2.scale = 2.0;
    c2.maxFps = 60.0;
    c2.vsync = [[LithVsync alloc] init];
    c2.vsync.cap = 60.0;
    c2.delegate = [[LithWindowDelegate alloc] init];
    c2.delegate.ctx = c2;
    NSWindowStyleMask mask = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable |
                             NSWindowStyleMaskResizable | NSWindowStyleMaskFullSizeContentView;
    LithProbeWindow *pw = [[LithProbeWindow alloc] initWithContentRect:NSMakeRect(100, 200, 320, 220)
        styleMask:mask backing:NSBackingStoreBuffered defer:YES];
    pw.ops = [NSMutableArray array];
    pw.releasedWhenClosed = NO;
    pw.titlebarAppearsTransparent = YES;
    pw.titleVisibility = NSWindowTitleHidden;
    LithMacView *pv = [[LithMacView alloc] initWithFrame:NSMakeRect(0, 0, 320, 220)];
    pv.surface = c2;
    pw.contentView = pv;
    pw.delegate = c2.delegate;
    c2.window = pw;
    c2.view = pv;
    void *ctx2 = (__bridge void *)c2;

    int buttons = ([pw standardWindowButton:NSWindowCloseButton] != nil && ![pw standardWindowButton:NSWindowCloseButton].isHidden) +
                  ([pw standardWindowButton:NSWindowMiniaturizeButton] != nil && ![pw standardWindowButton:NSWindowMiniaturizeButton].isHidden) +
                  ([pw standardWindowButton:NSWindowZoomButton] != nil && ![pw standardWindowButton:NSWindowZoomButton].isHidden);
    float tbLeft = 0, tbHeight = 0;
    title_bar_metrics(c2, &tbLeft, &tbHeight);
    [log appendFormat:@"custom buttons=%d left>50=%d height>20=%d\n", buttons, tbLeft > 50.0f ? 1 : 0, tbHeight > 20.0f ? 1 : 0];

    // Resize preserves top-left (NSMaxY) and updates content bounds.
    CGFloat topBefore = NSMaxY(pw.frame);
    int rOk = lith_mac_resize(ctx2, 420, 300);
    [log appendFormat:@"resize %d %.0fx%.0f top=%d\n", rOk, NSWidth(pv.bounds), NSHeight(pv.bounds), fabs(NSMaxY(pw.frame) - topBefore) < 0.5 ? 1 : 0];

    // Zoom (maximized) and restore synchronously.
    int s1 = lith_mac_set_state(ctx2, 1);
    int st1 = window_state_of(pw);
    int s0 = lith_mac_set_state(ctx2, 0);
    int st0 = window_state_of(pw);
    [log appendFormat:@"zoom %d:%d restore %d:%d\n", s1, st1, s0, st0];

    // Async miniaturize: stays pending (3) until windowDidMiniaturize: fires, then settles (1).
    int sm = lith_mac_set_state(ctx2, 2);
    uint32_t preMini = lith_mac_state_status(ctx2);
    pw.fakeMini = YES;
    [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidMiniaturizeNotification object:pw];
    [log appendFormat:@"mini %d pre=%u post=%u state=%u\n", sm, preMini, lith_mac_state_status(ctx2), window_state_of(pw)];

    // Chained minimized -> fullscreen: deminiaturizes first (still pending 3), then enters fullscreen (settles 1, titleBarArea = 0).
    int sf = lith_mac_set_state(ctx2, 3);
    pw.fakeMini = NO;
    [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidDeminiaturizeNotification object:pw];
    uint32_t midFull = lith_mac_state_status(ctx2);
    pw.fakeFull = YES;
    [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidEnterFullScreenNotification object:pw];
    float fsLeft = -1, fsHeight = -1;
    title_bar_metrics(c2, &fsLeft, &fsHeight);
    [log appendFormat:@"full %d mid=%u post=%u area=%.0f,%.0f\n", sf, midFull, lith_mac_state_status(ctx2), fsLeft, fsHeight];

    // Chained fullscreen -> maximized: exits fullscreen, zooms in windowDidExitFullScreen:, restores non-zero titleBarArea.
    int sx = lith_mac_set_state(ctx2, 1);
    uint32_t preExit = lith_mac_state_status(ctx2);
    pw.fakeFull = NO;
    [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidExitFullScreenNotification object:pw];
    title_bar_metrics(c2, &tbLeft, &tbHeight);
    [log appendFormat:@"exit-zoom %d pre=%u post=%u state=%u left>50=%d\n", sx, preExit, lith_mac_state_status(ctx2), window_state_of(pw), tbLeft > 50.0f ? 1 : 0];

    // Fullscreen failure settles stateStatus to 0.
    lith_mac_set_state(ctx2, 0);
    lith_mac_set_state(ctx2, 3);
    [c2.delegate windowDidFailToEnterFullScreen:pw];
    [log appendFormat:@"fail-full %u\n", lith_mac_state_status(ctx2)];

    // Title bar menu is unsupported (0); single-click Move invokes performWindowDragWithEvent:; double-click obeys user setting.
    int menuOk = lith_mac_title_bar(ctx2, 1);
    NSEvent *down1 = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDown location:NSMakePoint(90, 280)
        modifierFlags:0 timestamp:1 windowNumber:0 context:nil eventNumber:1 clickCount:1 pressure:1.0];
    pv.lastLeftDown = down1;
    pv.downButtons = (1u << LITH_BTN_PRIMARY);
    int moveOk = lith_mac_title_bar(ctx2, 0);
    BOOL dragged = (pw.draggedWith == down1) && (pv.downButtons == 0);
    [pw.ops removeAllObjects];
    title_bar_double_click(c2, @"Maximize");
    title_bar_double_click(c2, @"Fill");
    title_bar_double_click(c2, @"Minimize");
    title_bar_double_click(c2, @"None");
    [log appendFormat:@"titlebar menu=%d move=%d dragged=%d dbl=%@\n", menuOk, moveOk, dragged ? 1 : 0, [pw.ops componentsJoinedByString:@","]];
    [log appendFormat:@"probe-visible %d\n", pw.isVisible];
    [pw close];

    NSApp.windowsMenu = previous;
    return snprintf(out, cap, "%s", log.UTF8String);
  }
}
