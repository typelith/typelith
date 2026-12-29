// The process coordinator exists only for a standalone launch. Window state
// belongs to a session, including when an embedding application owns NSApp.
#import <AppKit/AppKit.h>
#include "../include/lith_lapis_macos.h"
#include <pthread.h>
#include <stdlib.h>

typedef int (*Entry)(int, const char *const *);
typedef struct Request {
  void (*perform)(void *);
  void *payload;
  struct Request *next;
  bool inside; // launcher.rs, Turn
} Request;
typedef struct {
  Entry entry;
  int argc;
  const char *const *argv;
  int result;
  CFRunLoopSourceRef requests, finished;
  Request *head, *tail;
  __strong id<NSApplicationDelegate> delegate;
  __strong NSTimer *retry;
  BOOL stopping;
  BOOL running;
} Launch;

// Main owns launch lifetime. Other threads can only append requests under
// this lock. The consumer detaches one request before invoking native code,
// so AppKit can synchronously reenter or run a nested mode.
static pthread_mutex_t inbox = PTHREAD_MUTEX_INITIALIZER;
static Launch *standalone;
static BOOL embedded;

int lith_darwin_register_main(void) {
  if (!pthread_main_np()) return 0;
  pthread_mutex_lock(&inbox);
  embedded = YES;
  pthread_mutex_unlock(&inbox);
  return 1;
}

int lith_mac_post(void (*perform)(void *), void *payload, bool inside) {
  CFRunLoopRef main = CFRunLoopGetMain();
  pthread_mutex_lock(&inbox);
  Launch *launch = standalone;
  if (!launch) {
    BOOL available = embedded;
    pthread_mutex_unlock(&inbox);
    if (!available) return 0;
    CFRunLoopPerformBlock(main, kCFRunLoopCommonModes, ^{
      @autoreleasepool { perform(payload); }
    });
  } else {
    Request *request = malloc(sizeof *request);
    if (!request) {
      pthread_mutex_unlock(&inbox);
      return 0;
    }
    *request = (Request){.perform=perform, .payload=payload, .inside=inside};
    if (launch->tail) launch->tail->next = request;
    else launch->head = request;
    launch->tail = request;
    CFRunLoopSourceSignal(launch->requests);
    pthread_mutex_unlock(&inbox);
  }
  CFRunLoopWakeUp(main);
  return 1;
}

static Request *next(Launch *launch, bool inside) {
  pthread_mutex_lock(&inbox);
  Request *r = launch->head;
  if (inside && r && !r->inside) r = NULL;
  if (r && !(launch->head = r->next)) launch->tail = NULL;
  pthread_mutex_unlock(&inbox);
  return r;
}
static void drain(Launch *launch, bool inside) {
  for (Request *r; (r = next(launch, inside)); free(r)) {
    @autoreleasepool { r->perform(r->payload); }
  }
}
static void deliver(void *info) { drain(info, false); }

// Main, inside a callback of AppKit that waits: what other threads have asked for so far, in its order. False: the rest is for the
// run loop alone.
bool lith_mac_serve(void) {
  pthread_mutex_lock(&inbox);
  Launch *launch = standalone;
  pthread_mutex_unlock(&inbox);
  if (!launch) return false;
  drain(launch, true);
  pthread_mutex_lock(&inbox);
  bool done = !launch->head || launch->head->inside;
  pthread_mutex_unlock(&inbox);
  return done;
}

@interface LithLaunchDelegate : NSObject <NSApplicationDelegate>
@end
@implementation LithLaunchDelegate
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
  // Route Quit through exactly the same session shutdown as the close button.
  for (NSWindow *window in sender.windows) {
    if ([window.delegate respondsToSelector:@selector(windowShouldClose:)])
      [window performClose:nil];
  }
  return NSTerminateCancel;
}
@end

// What every Mac application has when the program sets no menu bar of its own (surface_effect.m puts one in its place, and this one back).
static NSMenu *default_menu(void) {
  BOOL zh = [NSLocale.preferredLanguages.firstObject hasPrefix:@"zh"];
  NSString *name = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleDisplayName"] ?: NSProcessInfo.processInfo.processName;
  NSMenu *(^group)(NSMenu *, NSString *) = ^(NSMenu *bar, NSString *title) {
    NSMenu *menu = [[NSMenu alloc] initWithTitle:title];
    [bar addItemWithTitle:title action:NULL keyEquivalent:@""].submenu = menu;
    return menu;
  };
  NSMenu *bar = [NSMenu new], *app = group(bar, name), *edit = group(bar, zh ? @"编辑" : @"Edit"), *window = group(bar, zh ? @"窗口" : @"Window");
  [app addItemWithTitle:[zh ? @"关于" : @"About " stringByAppendingString:name] action:@selector(orderFrontStandardAboutPanel:) keyEquivalent:@""];
  [app addItem:NSMenuItem.separatorItem];
  [app addItemWithTitle:[zh ? @"隐藏" : @"Hide " stringByAppendingString:name] action:@selector(hide:) keyEquivalent:@"h"];
  [app addItemWithTitle:zh ? @"隐藏其他" : @"Hide Others" action:@selector(hideOtherApplications:) keyEquivalent:@"h"].keyEquivalentModifierMask =
      NSEventModifierFlagCommand | NSEventModifierFlagOption;
  [app addItemWithTitle:zh ? @"全部显示" : @"Show All" action:@selector(unhideAllApplications:) keyEquivalent:@""];
  [app addItem:NSMenuItem.separatorItem];
  [app addItemWithTitle:[zh ? @"退出" : @"Quit " stringByAppendingString:name] action:@selector(terminate:) keyEquivalent:@"q"];
  // The view takes these keys itself, before the menu (performKeyEquivalent: in macos.m).
  [edit addItemWithTitle:zh ? @"撤销" : @"Undo" action:@selector(undo:) keyEquivalent:@"z"];
  [edit addItemWithTitle:zh ? @"重做" : @"Redo" action:@selector(redo:) keyEquivalent:@"Z"];
  [edit addItem:NSMenuItem.separatorItem];
  [edit addItemWithTitle:zh ? @"剪切" : @"Cut" action:@selector(cut:) keyEquivalent:@"x"];
  [edit addItemWithTitle:zh ? @"拷贝" : @"Copy" action:@selector(copy:) keyEquivalent:@"c"];
  [edit addItemWithTitle:zh ? @"粘贴" : @"Paste" action:@selector(paste:) keyEquivalent:@"v"];
  [edit addItemWithTitle:zh ? @"全选" : @"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
  [window addItemWithTitle:zh ? @"关闭窗口" : @"Close Window" action:@selector(performClose:) keyEquivalent:@"w"];
  [window addItemWithTitle:zh ? @"最小化" : @"Minimize" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
  [window addItemWithTitle:zh ? @"缩放" : @"Zoom" action:@selector(performZoom:) keyEquivalent:@""];
  NSApp.windowsMenu = window;
  return bar;
}

// Called only by a successful first window request. Never enter -run from a
// CF callback. Return to the outer launcher first so a modal loop can't
// consume the completion and strand the application.
void lith_mac_window_ready(void) {
  if (standalone && !standalone->running) {
    standalone->running = YES;
    standalone->delegate = [LithLaunchDelegate new];
    NSApp.delegate = standalone->delegate;
    if (!NSApp.mainMenu) NSApp.mainMenu = default_menu();
    CFRunLoopStop(CFRunLoopGetMain());
  }
}

static void stop_app(void) {
  [NSApp stop:nil];
  NSEvent *wake = [NSEvent otherEventWithType:NSEventTypeApplicationDefined
      location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:0
      context:nil subtype:0 data1:0 data2:0];
  [NSApp postEvent:wake atStart:YES];
}

static void finish(void *info) {
  Launch *launch = info;
  launch->stopping = YES;
  if (!launch->running || !NSApp.isRunning) {
    CFRunLoopStop(CFRunLoopGetMain());
    return;
  }
  @autoreleasepool {
    stop_app();
    // A nested NSModalSession may consume stop:. Keep requesting it until
    // the outer -run returns. No pointer into a retired stack escapes.
    launch->retry = [NSTimer timerWithTimeInterval:0.01 repeats:YES block:^(NSTimer *timer) {
      if (standalone && standalone->stopping) stop_app();
      else [timer invalidate];
    }];
    [[NSRunLoop mainRunLoop] addTimer:launch->retry forMode:NSRunLoopCommonModes];
  }
}

static void *worker(void *info) {
  Launch *launch = info;
  pthread_setname_np("lith-ui");
  @autoreleasepool { launch->result = launch->entry(launch->argc, launch->argv); }
  CFRunLoopSourceSignal(launch->finished);
  CFRunLoopWakeUp(CFRunLoopGetMain());
  return NULL;
}

int lith_darwin_main(int argc, const char *const *argv, Entry entry) {
  if (!pthread_main_np() || standalone || !entry) return 1;
  @autoreleasepool {
    Launch launch = {.entry = entry, .argc = argc, .argv = argv, .result = 1};
    CFRunLoopRef main = CFRunLoopGetMain();
    CFRunLoopSourceContext ctx = {.info = &launch, .perform = finish};
    launch.finished = CFRunLoopSourceCreate(NULL, 1, &ctx);
    if (!launch.finished) return 1;
    ctx.perform = deliver;
    launch.requests = CFRunLoopSourceCreate(NULL, 0, &ctx);
    if (!launch.requests) {
      CFRelease(launch.finished);
      return 1;
    }
    CFRunLoopAddSource(main, launch.requests, kCFRunLoopCommonModes);
    CFRunLoopAddSource(main, launch.finished, kCFRunLoopCommonModes);
    pthread_mutex_lock(&inbox);
    standalone = &launch;
    pthread_mutex_unlock(&inbox);
    pthread_attr_t attr;
    pthread_t thread;
    int error = pthread_attr_init(&attr);
    if (!error) {
      error = pthread_attr_setstacksize(&attr, 8 * 1024 * 1024);
      if (!error) error = pthread_create(&thread, &attr, worker, &launch);
      pthread_attr_destroy(&attr);
    }
    if (!error) {
      while (!launch.running && !launch.stopping) CFRunLoopRun();
      while (!launch.stopping) [NSApp run];
      pthread_join(thread, NULL);
    }
    pthread_mutex_lock(&inbox);
    standalone = NULL;
    pthread_mutex_unlock(&inbox);
    deliver(&launch);
    [launch.retry invalidate];
    if (launch.delegate) NSApp.delegate = nil;
    CFRunLoopSourceInvalidate(launch.requests);
    CFRelease(launch.requests);
    CFRunLoopSourceInvalidate(launch.finished);
    CFRelease(launch.finished);
    return launch.result;
  }
}
