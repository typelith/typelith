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
    if (getenv("LITH_UI_PRESENT_TRACE") && p->wheel_n % 10 == 1)
      fprintf(stderr, "LAPIS_WHEEL %d\n", p->wheel_n);
  }
}
