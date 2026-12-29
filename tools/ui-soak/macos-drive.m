// Loaded into the program under test (DYLD_INSERT_LIBRARIES) by macos.mjs, never linked into a product. It drives the program's own
// window with events made inside the process, so the person at the machine keeps mouse, keyboard, clipboard, input method and focus.
// Lines of JSON over descriptor 3: {"id":1,"op":"click","x":..,"y":..} -> {"id":1,...}; once a second {"sample":{...}}.
#import <AppKit/AppKit.h>
#include <dlfcn.h>
#include <execinfo.h>
#include <libproc.h>
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <objc/runtime.h>
#include <pthread.h>
#include <signal.h>
#include <fcntl.h>
#include <stdatomic.h>
#include <sys/syslimits.h>

extern int sandbox_init(const char *profile, uint64_t flags, char **error);

static NSPasteboard *board;
static BOOL covered;
static NSWindowOcclusionState (*real_occlusion)(id, SEL);
static double hang_ms = 2000;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER, out_lock = PTHREAD_MUTEX_INITIALIZER;
static NSMutableArray *busy, *hangs;
static double longest;

/** The `disk-full` step: nothing more goes into the files of the app's data folder. */
static atomic_bool full;
static atomic_int turned_away;
static BOOL refused(int fd) {
  char path[PATH_MAX];
  if (!atomic_load(&full) || fcntl(fd, F_GETPATH, path) || !strstr(path, "/app-data/")) return NO;
  atomic_fetch_add(&turned_away, 1);
  errno = ENOSPC;
  return YES;
}
static ssize_t full_write(int fd, const void *p, size_t n) { return refused(fd) ? -1 : write(fd, p, n); }
static ssize_t full_pwrite(int fd, const void *p, size_t n, off_t at) { return refused(fd) ? -1 : pwrite(fd, p, n, at); }
static int full_ftruncate(int fd, off_t n) { return refused(fd) ? -1 : ftruncate(fd, n); }
#define INTERPOSE(own, real) __attribute__((used, section("__DATA,__interpose"))) static const struct { const void *a, *b; } of_##real = { (const void *)own, (const void *)real };
INTERPOSE(full_write, write)
INTERPOSE(full_pwrite, pwrite)
INTERPOSE(full_ftruncate, ftruncate)

static double now_ms(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1e6; }
static void swap(Class c, SEL sel, id block) {
  Method m = class_getInstanceMethod(c, sel);
  if (m) class_replaceMethod(c, sel, imp_implementationWithBlock(block), method_getTypeEncoding(m));
  else fprintf(stderr, "ui-soak: no %s\n", sel_getName(sel));
}
static void answer(NSDictionary *d) {
  NSMutableData *line = [[NSJSONSerialization dataWithJSONObject:d options:0 error:NULL] mutableCopy];
  [line appendBytes:"\n" length:1];
  pthread_mutex_lock(&out_lock);
  const char *p = line.bytes;
  for (size_t left = line.length; left;) {
    ssize_t n = write(3, p, left);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) _exit(9); // the test has gone
    p += n; left -= (size_t)n;
  }
  pthread_mutex_unlock(&out_lock);
}

// ---- the window
static NSWindow *window(void) {
  for (NSWindow *w in NSApp.windows) if ([w isKindOfClass:NSClassFromString(@"LithWindow")]) return w;
  return nil;
}
static NSPoint at(NSView *v, double x, double y) { return [v convertPoint:NSMakePoint(x, v.isFlipped ? y : v.bounds.size.height - y) toView:nil]; }
static void mouse(NSEventType t, double x, double y, int clicks) {
  NSWindow *w = window(); NSView *v = w.contentView;
  NSEvent *e = [NSEvent mouseEventWithType:t location:at(v, x, y) modifierFlags:0 timestamp:0 windowNumber:w.windowNumber context:nil
                               eventNumber:0 clickCount:clicks pressure:1];
  switch (t) {
  case NSEventTypeLeftMouseDown: [v mouseDown:e]; break;
  case NSEventTypeLeftMouseUp: [v mouseUp:e]; break;
  case NSEventTypeRightMouseDown: [v rightMouseDown:e]; break;
  case NSEventTypeRightMouseUp: [v rightMouseUp:e]; break;
  case NSEventTypeLeftMouseDragged: [v mouseDragged:e]; break;
  default: [v mouseMoved:e];
  }
}
static void wheel(double x, double y, int lines) {
  NSWindow *w = window(); NSView *v = w.contentView;
  NSPoint s = [w convertPointToScreen:at(v, x, y)];
  CGEventRef ce = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitLine, 1, lines);
  CGEventSetLocation(ce, CGPointMake(s.x, NSScreen.screens[0].frame.size.height - s.y));
  [v scrollWheel:[NSEvent eventWithCGEvent:ce]];
  CFRelease(ce);
}
static NSDictionary *keys(void) {
  static NSDictionary *k; static dispatch_once_t once;
  dispatch_once(&once, ^{
    k = @{@"Escape": @[@53, @"\x1b"], @"Return": @[@36, @"\r"], @"Tab": @[@48, @"\t"], @"space": @[@49, @" "], @"BackSpace": @[@51, @"\x7f"],
      @"Delete": @[@117, @"\uF728"], @"Up": @[@126, @"\uF700"], @"Down": @[@125, @"\uF701"], @"Left": @[@123, @"\uF702"], @"Right": @[@124, @"\uF703"],
      @"Home": @[@115, @"\uF729"], @"End": @[@119, @"\uF72B"], @"Page_Up": @[@116, @"\uF72C"], @"Page_Down": @[@121, @"\uF72D"], @"F6": @[@97, @"\uF709"],
      @"Menu": @[@110, @"\uF735"], @"a": @[@0, @"a"], @"z": @[@6, @"z"], @"c": @[@8, @"c"], @"v": @[@9, @"v"], @"x": @[@7, @"x"], @"f": @[@3, @"f"],
      @"n": @[@45, @"n"], @"k": @[@40, @"k"]};
  });
  return k;
}
static void key(NSString *chord) {
  NSWindow *w = window(); NSView *v = w.contentView;
  NSArray *parts = [chord componentsSeparatedByString:@"+"], *k = keys()[parts.lastObject];
  if (!k) return;
  NSEventModifierFlags f = 0;
  if ([parts containsObject:@"ctrl"]) f |= NSEventModifierFlagCommand; // the same shortcut on a Mac
  if ([parts containsObject:@"shift"]) f |= NSEventModifierFlagShift;
  if ([parts containsObject:@"alt"]) f |= NSEventModifierFlagOption;
  NSEvent *(^make)(NSEventType) = ^(NSEventType t) {
    return [NSEvent keyEventWithType:t location:NSZeroPoint modifierFlags:f timestamp:0 windowNumber:w.windowNumber context:nil
                          characters:k[1] charactersIgnoringModifiers:k[1] isARepeat:NO keyCode:[k[0] unsignedShortValue]];
  };
  NSEvent *down = make(NSEventTypeKeyDown);
  if ((f & NSEventModifierFlagCommand) && ([w performKeyEquivalent:down] || [NSApp.mainMenu performKeyEquivalent:down])) return;
  [v keyDown:down];
  [v keyUp:make(NSEventTypeKeyUp)];
}
/** What an input method that lets every key through does with one: the person's own never sees it. */
static BOOL plain_input(NSTextInputContext *c, NSEvent *e) {
  id<NSTextInputClient> to = c.client;
  if (e.type != NSEventTypeKeyDown || (e.modifierFlags & NSEventModifierFlagCommand)) return NO;
  BOOL shift = (e.modifierFlags & NSEventModifierFlagShift) != 0;
  switch (e.keyCode) {
  case 36: [to doCommandBySelector:@selector(insertNewline:)]; break;
  case 48: [to doCommandBySelector:shift ? @selector(insertBacktab:) : @selector(insertTab:)]; break;
  case 51: [to doCommandBySelector:@selector(deleteBackward:)]; break;
  case 117: [to doCommandBySelector:@selector(deleteForward:)]; break;
  case 53: [to doCommandBySelector:@selector(cancelOperation:)]; break;
  case 123: [to doCommandBySelector:@selector(moveLeft:)]; break;
  case 124: [to doCommandBySelector:@selector(moveRight:)]; break;
  case 125: [to doCommandBySelector:@selector(moveDown:)]; break;
  case 126: [to doCommandBySelector:@selector(moveUp:)]; break;
  case 115: [to doCommandBySelector:@selector(scrollToBeginningOfDocument:)]; break;
  case 119: [to doCommandBySelector:@selector(scrollToEndOfDocument:)]; break;
  case 116: [to doCommandBySelector:@selector(pageUp:)]; break;
  case 121: [to doCommandBySelector:@selector(pageDown:)]; break;
  default:
    if ([e.characters characterAtIndex:0] >= 0xF700) return NO;
    [to insertText:e.characters replacementRange:NSMakeRange(NSNotFound, 0)];
  }
  return YES;
}
/** Every text of the accessibility tree. */
static void words(id e, NSMutableArray *a, int depth) {
  if (depth > 60 || a.count > 5000) return;
  for (id s in @[[e respondsToSelector:@selector(accessibilityLabel)] ? [e accessibilityLabel] ?: @"" : @"", [e respondsToSelector:@selector(accessibilityValue)] ? [e accessibilityValue] ?: @"" : @""])
    if ([s isKindOfClass:NSString.class] && [s length]) [a addObject:s];
  if ([e respondsToSelector:@selector(accessibilityChildren)]) for (id c in [e accessibilityChildren]) words(c, a, depth + 1);
}
static void collect(id e, NSView *v, NSMutableArray *into, int depth) {
  if (depth > 60 || into.count > 3000) return;
  NSString *role = [e respondsToSelector:@selector(accessibilityRole)] ? [e accessibilityRole] : nil;
  static NSSet *skip; static dispatch_once_t once;
  dispatch_once(&once, ^{ skip = [NSSet setWithObjects:@"AXGroup", @"AXStaticText", @"AXImage", @"AXScrollArea", @"AXWindow", @"AXUnknown", @"AXWebArea", @"AXList", @"AXHeading", nil]; });
  if (role && ![skip containsObject:role] && [e respondsToSelector:@selector(accessibilityFrame)]) {
    NSRect r = [v convertRect:[v.window convertRectFromScreen:[e accessibilityFrame]] fromView:nil];
    NSString *name = [e respondsToSelector:@selector(accessibilityLabel)] ? [e accessibilityLabel] : nil;
    if (!name.length && [e respondsToSelector:@selector(accessibilityTitle)]) name = [e accessibilityTitle];
    double y = v.isFlipped ? r.origin.y : v.bounds.size.height - NSMaxY(r);
    if (r.size.width > 0 && r.size.height > 0)
      [into addObject:@{@"x": @(r.origin.x), @"y": @(y), @"w": @(r.size.width), @"h": @(r.size.height), @"role": role, @"name": name ?: @""}];
  }
  if ([e respondsToSelector:@selector(accessibilityChildren)]) for (id c in [e accessibilityChildren]) collect(c, v, into, depth + 1);
}

static NSDictionary *perform(NSDictionary *c) {
  NSString *op = c[@"op"];
  double x = [c[@"x"] doubleValue], y = [c[@"y"] doubleValue];
  NSWindow *w = window(); NSView *v = w.contentView;
  if ([op isEqual:@"stats"]) {
    pthread_mutex_lock(&lock);
    NSDictionary *d = @{@"busy": [busy copy], @"hangs": [hangs copy], @"longest": @(longest)};
    [busy removeAllObjects]; [hangs removeAllObjects]; longest = 0;
    pthread_mutex_unlock(&lock);
    return d;
  }
  if (!w) return @{@"window": @NO};
  if ([op isEqual:@"click"]) {
    mouse(NSEventTypeMouseMoved, x, y, 0);
    for (int i = 0, n = MAX(1, [c[@"count"] intValue]); i < n; i++) { mouse(NSEventTypeLeftMouseDown, x, y, i + 1); mouse(NSEventTypeLeftMouseUp, x, y, i + 1); }
  } else if ([op isEqual:@"context"]) {
    mouse(NSEventTypeMouseMoved, x, y, 0); mouse(NSEventTypeRightMouseDown, x, y, 1); mouse(NSEventTypeRightMouseUp, x, y, 1);
  } else if ([op isEqual:@"move"]) mouse(NSEventTypeMouseMoved, x, y, 0);
  else if ([op isEqual:@"down"]) { mouse(NSEventTypeMouseMoved, x, y, 0); mouse(NSEventTypeLeftMouseDown, x, y, 1); }
  else if ([op isEqual:@"drag"]) mouse(NSEventTypeLeftMouseDragged, x, y, 1);
  else if ([op isEqual:@"up"]) mouse(NSEventTypeLeftMouseUp, x, y, 1);
  else if ([op isEqual:@"wheel"]) wheel(x, y, [c[@"dy"] intValue]);
  else if ([op isEqual:@"key"]) key(c[@"key"]);
  else if ([op isEqual:@"type"]) {
    NSString *text = c[@"text"];
    [text enumerateSubstringsInRange:NSMakeRange(0, text.length) options:NSStringEnumerationByComposedCharacterSequences
      usingBlock:^(NSString *s, NSRange r, NSRange er, BOOL *stop) { [(id<NSTextInputClient>)v insertText:s replacementRange:NSMakeRange(NSNotFound, 0)]; }];
  } else if ([op isEqual:@"compose"]) {
    NSString *text = c[@"text"], *finish = c[@"finish"]; id<NSTextInputClient> to = (id)v;
    for (NSUInteger i = 1; i <= text.length; i++) [to setMarkedText:[text substringToIndex:i] selectedRange:NSMakeRange(i, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
    if ([finish isEqual:@"Escape"]) { [to setMarkedText:@"" selectedRange:NSMakeRange(0, 0) replacementRange:NSMakeRange(NSNotFound, 0)]; [to unmarkText]; }
    else [to insertText:[finish isEqual:@"Return"] ? text : @"组字" replacementRange:NSMakeRange(NSNotFound, 0)];
  } else if ([op isEqual:@"resize"]) [w setContentSize:NSMakeSize([c[@"width"] doubleValue], [c[@"height"] doubleValue])];
  else if ([op isEqual:@"full"]) {
    atomic_store(&full, [c[@"on"] boolValue]);
    if (![c[@"on"] boolValue]) fprintf(stderr, "ui-soak: %d writes were turned away\n", atomic_exchange(&turned_away, 0));
  }
  // The window takes itself for the one with the keyboard; the system is not asked, and nobody loses it.
  else if ([op isEqual:@"focus"]) [(id)w.delegate performSelector:[c[@"on"] boolValue] ? @selector(windowDidBecomeKey:) : @selector(windowDidResignKey:) withObject:nil];
  else if ([op isEqual:@"cover"]) {
    covered = [c[@"on"] boolValue];
    [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidChangeOcclusionStateNotification object:w];
  } else if ([op isEqual:@"screen"]) {
    CFDictionaryRef s = CGSessionCopyCurrentDictionary(); NSDictionary *d = CFBridgingRelease(s);
    return @{@"visible": @((real_occlusion(w, @selector(occlusionState)) & NSWindowOcclusionStateVisible) != 0), @"asleep": @(CGDisplayIsAsleep(CGMainDisplayID())), @"locked": d[@"CGSSessionScreenIsLocked"] ?: @NO, @"screens": @(NSScreen.screens.count)};
  } else if ([op isEqual:@"typed"]) {
    NSRange at = [(id<NSTextInputClient>)v selectedRange], real = at;
    NSAttributedString *s = at.location == NSNotFound ? nil : [(id<NSTextInputClient>)v attributedSubstringForProposedRange:NSMakeRange(0, at.location + at.length) actualRange:&real];
    return @{@"at": at.location == NSNotFound ? @-1 : @(at.location), @"text": s.string ?: @""};
  } else if ([op isEqual:@"words"]) {
    NSMutableArray *a = [NSMutableArray array];
    words(v, a, 0);
    return @{@"words": a};
  } else if ([op isEqual:@"tree"]) {
    NSMutableArray *a = [NSMutableArray array];
    collect(v, v, a, 0);
    return @{@"targets": a, @"width": @(v.bounds.size.width), @"height": @(v.bounds.size.height)};
  }
  return @{@"window": @YES, @"width": @(v.bounds.size.width), @"height": @(v.bounds.size.height)};
}

// ---- how long the two threads that answer a person go without an answer
static thread_t find_thread(const char *name) {
  thread_act_array_t list; mach_msg_type_number_t n; thread_t found = 0;
  if (task_threads(mach_task_self(), &list, &n)) return 0;
  for (mach_msg_type_number_t i = 0; i < n; i++) {
    char s[64] = ""; pthread_t p = pthread_from_mach_thread_np(list[i]);
    if (!found && p && !pthread_getname_np(p, s, sizeof s) && !strcmp(s, name)) found = list[i];
    else mach_port_deallocate(mach_task_self(), list[i]);
  }
  vm_deallocate(mach_task_self(), (vm_address_t)list, n * sizeof *list);
  return found;
}
static double cpu_ms(thread_t t) {
  thread_basic_info_data_t i; mach_msg_type_number_t n = THREAD_BASIC_INFO_COUNT;
  if (!t || thread_info(t, THREAD_BASIC_INFO, (thread_info_t)&i, &n)) return -1;
  return (i.user_time.seconds + i.system_time.seconds) * 1e3 + (i.user_time.microseconds + i.system_time.microseconds) / 1e3;
}
/** Where the thread is, while it runs: `soak.mjs --stacks` prints this for every spell over 100 ms. */
static void print_stack(thread_t t, double ms) {
  uintptr_t pc[64]; int n = 0;
  if (thread_suspend(t)) return;
  arm_thread_state64_t s; mach_msg_type_number_t c = ARM_THREAD_STATE64_COUNT;
  if (!thread_get_state(t, ARM_THREAD_STATE64, (thread_state_t)&s, &c)) {
    pc[n++] = arm_thread_state64_get_pc(s); pc[n++] = arm_thread_state64_get_lr(s);
    uintptr_t fp = arm_thread_state64_get_fp(s), sp = arm_thread_state64_get_sp(s);
    while (n < 64 && fp >= sp && fp - sp < (8u << 20) && !(fp & 7)) {
      uintptr_t next = ((uintptr_t *)fp)[0]; pc[n++] = ((uintptr_t *)fp)[1] & 0x7fffffffffff;
      if (next <= fp) break;
      fp = next;
    }
  }
  thread_resume(t);
  NSMutableString *line = [NSMutableString stringWithFormat:@"ui-soak: busy %.0f ms:", ms];
  for (int i = 0; i < n; i++) { Dl_info d; [line appendFormat:@" %s", dladdr((void *)pc[i], &d) && d.dli_sname ? d.dli_sname : "?"]; }
  fprintf(stderr, "%s\n", line.UTF8String);
}
static void spell(double ms, NSString *thread, BOOL over) {
  pthread_mutex_lock(&lock);
  longest = MAX(longest, ms);
  if (over && busy.count < 200000) [busy addObject:@(round(ms * 100) / 100)];
  pthread_mutex_unlock(&lock);
}
static void hang(NSString *thread) {
  pthread_mutex_lock(&lock);
  [hangs addObject:@{@"thread": thread, @"at": @(now_ms())}];
  pthread_mutex_unlock(&lock);
  answer(@{@"hang": thread}); // macos.mjs takes the stacks while it lasts
}
/** `soak.mjs --allocs <KB>`: the stacks of the blocks of that size and more that are still held, every 20 s. */
extern void (*malloc_logger)(uint32_t type, uintptr_t a, uintptr_t b, uintptr_t c, uintptr_t result, uint32_t skip);
enum { SLOTS = 1 << 17 };
static struct { uintptr_t at; size_t size; void *pc[24]; int n; } held_blocks[SLOTS];
static size_t least = 1 << 20;
static uint32_t slot_of(uintptr_t p) { return (uint32_t)((p >> 4) * 2654435761u) & (SLOTS - 1); }
static pthread_mutex_t blocks_lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_key_t logging; // a thread-local of the compiler would itself allocate
static void note(uint32_t type, uintptr_t a, uintptr_t b, uintptr_t c, uintptr_t result, uint32_t skip) {
  if (pthread_getspecific(logging)) return;
  BOOL takes = type & 2, gives = type & 4;
  size_t size = takes ? (gives ? c : b) : 0; uintptr_t old = gives ? b : 0;
  if (takes && size < least && !old) return;
  pthread_setspecific(logging, &logging);
  pthread_mutex_lock(&blocks_lock);
  // Open addressing. 1 marks a slot whose block is gone.
  if (old) for (uint32_t i = slot_of(old), k = 0; k < SLOTS && held_blocks[i].at; i = (i + 1) & (SLOTS - 1), k++) if (held_blocks[i].at == old) { held_blocks[i].at = 1; break; }
  uint32_t room = slot_of(result), k = 0;
  if (takes && size >= least) while (k < SLOTS && held_blocks[room].at > 1) { room = (room + 1) & (SLOTS - 1); k++; }
  if (takes && size >= least && k < SLOTS) { held_blocks[room].at = result; held_blocks[room].size = size; held_blocks[room].n = backtrace(held_blocks[room].pc, 24); }
  pthread_mutex_unlock(&blocks_lock);
  pthread_setspecific(logging, NULL);
}
static void print_blocks(void) {
  pthread_setspecific(logging, &logging);
  NSMutableDictionary<NSString *, NSMutableArray *> *by = [NSMutableDictionary dictionary]; double all = 0;
  pthread_mutex_lock(&blocks_lock);
  for (int i = 0; i < SLOTS; i++) if (held_blocks[i].at > 1) {
    NSMutableString *s = [NSMutableString string]; Dl_info d;
    for (int k = 2; k < held_blocks[i].n; k++) [s appendFormat:@" %s", dladdr(held_blocks[i].pc[k], &d) && d.dli_sname ? d.dli_sname : "?"];
    if (!by[s]) by[s] = [NSMutableArray array];
    [by[s] addObject:@(held_blocks[i].size / 1048576.0)]; all += held_blocks[i].size / 1048576.0;
  }
  pthread_mutex_unlock(&blocks_lock);
  fprintf(stderr, "ui-soak: held blocks of %zu KB and more: %.0f MB\n", least >> 10, all);
  for (NSString *s in by) fprintf(stderr, "ui-soak: held %.0f MB in %lu:%s\n", [[by[s] valueForKeyPath:@"@sum.self"] doubleValue], by[s].count, s.UTF8String);
  pthread_setspecific(logging, NULL);
}
static void *watch(void *arg) {
  pthread_setname_np("ui-soak-watch");
  __block _Atomic double asked = 0;
  double last = now_ms(), ui_last = -1, run = 0, sampled = 0; double shown = 0; double printed = now_ms(); const BOOL stacks = getenv("SOAK_STACKS") != NULL; thread_t ui = 0; BOOL main_hung = NO, ui_hung = NO;
  for (;;) @autoreleasepool {
    usleep(5000);
    double t = now_ms(), dt = t - last; last = t;
    // The main thread: a block sent to it has to come back.
    double sent = asked;
    if (sent == 0) {
      asked = t; main_hung = NO;
      dispatch_async(dispatch_get_main_queue(), ^{ double ms = now_ms() - t; asked = 0; if (ms > 1) spell(ms, @"main", YES); });
    } else if (t - sent > hang_ms && !main_hung) { main_hung = YES; hang(@"main"); }
    // The UI thread: a spell of running without a wait. (One blocked for good answers no resize: macos.mjs asks for that frame.)
    if (!ui) { ui = find_thread("lith-ui"); ui_last = cpu_ms(ui); continue; }
    double c = cpu_ms(ui), used = c - ui_last; ui_last = c;
    if (dt < 100 && used > dt * 0.7) { run += dt; if (stacks && run > 100 && run - shown > 40) { shown = run; print_stack(ui, run); } if (run > hang_ms && !ui_hung) { ui_hung = YES; hang(@"lith-ui"); } }
    else { if (run > 0) spell(run + MAX(used, 0), @"lith-ui", YES); run = shown = 0; ui_hung = NO; }
    if (malloc_logger == note && t - printed > 20000) { printed = t; print_blocks(); }
    if (t - sampled < 1000) continue;
    sampled = t;
    task_vm_info_data_t vm; mach_msg_type_number_t n = TASK_VM_INFO_COUNT; task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&vm, &n);
    struct rusage_info_v2 ru; proc_pid_rusage(getpid(), RUSAGE_INFO_V2, (rusage_info_t *)&ru);
    mach_timebase_info_data_t tb; mach_timebase_info(&tb);
    answer(@{@"sample": @{@"rssKB": @(vm.phys_footprint / 1024), @"cpuMs": @((double)(ru.ri_user_time + ru.ri_system_time) * tb.numer / tb.denom / 1e6),
      @"active": @(NSRunningApplication.currentApplication.active)}});
  }
  return NULL;
}
static void *read_commands(void *arg) {
  pthread_setname_np("ui-soak-read");
  FILE *in = fdopen(dup(3), "r"); char *line = NULL; size_t cap = 0;
  while (getline(&line, &cap, in) > 0) @autoreleasepool {
    NSDictionary *c = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:line length:strlen(line)] options:0 error:NULL];
    dispatch_block_t run = ^{ NSMutableDictionary *r = [perform(c) mutableCopy]; r[@"id"] = c[@"id"]; answer(r); };
    if ([c[@"op"] isEqual:@"stats"]) run(); else dispatch_async(dispatch_get_main_queue(), run);
  }
  _exit(0);
}
/** The stack, and no report of the system's on the person's screen. */
static void crashed(int sig) {
  void *frames[80]; dprintf(2, "fatal signal %d\n", sig);
  backtrace_symbols_fd(frames, backtrace(frames, 80), 2);
  _exit(128 + sig);
}

__attribute__((constructor)) static void start(void) {
  unsetenv("DYLD_INSERT_LIBRARIES");
  const char *home = getenv("SOAK_HOME"), *own = getenv("SOAK_OWN"), *ms = getenv("SOAK_HANG_MS");
  if (!home || !own) { fprintf(stderr, "ui-soak: SOAK_HOME and SOAK_OWN are needed\n"); _exit(9); }
  if (ms) hang_ms = atof(ms);
  char *error = NULL;
  NSString *p = [NSString stringWithFormat:@"(version 1)(allow default)(deny process-exec*)(deny network-outbound (remote ip))"
    "(deny file-write* (subpath \"%s\"))(deny file-read-data (subpath \"%s\"))(allow file-read-data (subpath \"%s\"))(allow file-write* (subpath \"%s\"))"
    "(deny mach-lookup (global-name \"com.apple.pasteboard.1\") (global-name \"com.apple.usernotifications.usernotificationservice\"))", home, home, own, own];
  if (getenv("SOAK_PROFILE")) p = @(getenv("SOAK_PROFILE"));
  if (sandbox_init(p.UTF8String, 0, &error)) { fprintf(stderr, "ui-soak: no sandbox: %s\n", error); _exit(9); }
  busy = [NSMutableArray array]; hangs = [NSMutableArray array];
  // A clipboard in memory: the server of the real one is out of reach.
  static NSMutableDictionary *held; static NSInteger changes; held = [NSMutableDictionary dictionary];
  Class pb = NSPasteboard.class;
  board = class_createInstance(pb, 0);
  swap(object_getClass(pb), @selector(generalPasteboard), ^(id s) { return board; });
  swap(pb, @selector(types), ^(id s) { return held.allKeys; });
  swap(pb, @selector(changeCount), ^(id s) { return changes; });
  swap(pb, @selector(clearContents), ^(id s) { [held removeAllObjects]; return ++changes; });
  swap(pb, @selector(declareTypes:owner:), ^(id s, NSArray *t, id o) { [held removeAllObjects]; return ++changes; });
  swap(pb, @selector(dataForType:), ^(id s, NSString *t) { return held[t]; });
  swap(pb, @selector(setData:forType:), ^(id s, NSData *d, NSString *t) { held[t] = d; return YES; });
  swap(pb, @selector(stringForType:), ^(id s, NSString *t) { return held[t] ? [[NSString alloc] initWithData:held[t] encoding:NSUTF8StringEncoding] : nil; });
  swap(pb, @selector(setString:forType:), ^(id s, NSString *d, NSString *t) { held[t] = [d dataUsingEncoding:NSUTF8StringEncoding]; return YES; });
  swap(pb, @selector(writeObjects:), ^(id s, NSArray *objects) {
    for (id o in objects) {
      if ([o isKindOfClass:NSString.class]) held[NSPasteboardTypeString] = [o dataUsingEncoding:NSUTF8StringEncoding];
      else if ([o isKindOfClass:NSPasteboardItem.class]) for (NSString *t in [o types]) held[t] = [o dataForType:t] ?: NSData.data;
      else fprintf(stderr, "ui-soak: a %s on the clipboard is dropped\n", object_getClassName(o));
    }
    return YES;
  });
  swap(pb, @selector(pasteboardItems), ^(id s) {
    NSPasteboardItem *item = [NSPasteboardItem new];
    for (NSString *t in held) [item setData:held[t] forType:t];
    return held.count ? @[item] : @[];
  });
  swap(pb, @selector(availableTypeFromArray:), ^(id s, NSArray *a) { for (id t in a) if (held[t]) return t; return (id)nil; });
  // Nothing on the person's screen but one window behind theirs.
  Method policy = class_getInstanceMethod(NSApplication.class, @selector(setActivationPolicy:));
  BOOL (*set)(id, SEL, NSInteger) = (void *)method_getImplementation(policy);
  swap(NSApplication.class, @selector(setActivationPolicy:), ^(id s, NSInteger x) { return set(s, @selector(setActivationPolicy:), NSApplicationActivationPolicyAccessory); });
  swap(NSApplication.class, @selector(activateIgnoringOtherApps:), ^(id s, BOOL x) {});
  swap(NSWindow.class, @selector(makeKeyAndOrderFront:), ^(NSWindow *s, id x) { [s orderBack:nil]; });
  swap(NSWindow.class, @selector(performWindowDragWithEvent:), ^(id s, id e) {});
  Method shown = class_getInstanceMethod(NSWindow.class, @selector(occlusionState)); real_occlusion = (void *)method_getImplementation(shown);
  swap(NSWindow.class, @selector(occlusionState), ^(id s) { return covered ? (NSWindowOcclusionState)0 : NSWindowOcclusionStateVisible; });
  swap(NSResponder.class, @selector(noResponderFor:), ^(id s, SEL x) {}); // it beeps
  swap(NSTextInputContext.class, @selector(handleEvent:), ^(NSTextInputContext *s, NSEvent *e) { return plain_input(s, e); });
  swap(object_getClass(NSMenu.class), @selector(popUpContextMenu:withEvent:forView:), ^(id s, id m, id e, id v) {});
  swap(NSMenu.class, @selector(popUpMenuPositioningItem:atLocation:inView:), ^(id s, id i, NSPoint p, id v) { return NO; });
  if (getenv("SOAK_ALLOCS")) { least = (size_t)MAX(1, atoi(getenv("SOAK_ALLOCS"))) << 10; pthread_key_create(&logging, NULL); malloc_logger = note; }
  pthread_t t;
  if (!getenv("SOAK_QUIET")) pthread_create(&t, NULL, watch, NULL); // for timings that nothing else may touch
  pthread_create(&t, NULL, read_commands, NULL);
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), dispatch_get_main_queue(), ^{
    for (int i = 0, s[] = {SIGSEGV, SIGBUS, SIGABRT, SIGILL, SIGTRAP, SIGFPE}; i < 6; i++) {
      struct sigaction old; sigaction(s[i], NULL, &old);
      if (old.sa_handler == SIG_DFL) signal(s[i], crashed);
      else fprintf(stderr, "ui-soak: signal %d has a handler of the program's\n", s[i]);
    }
  });
}
