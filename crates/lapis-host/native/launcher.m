// The process coordinator exists only for a standalone launch. Window state
// belongs to a session, including when an embedding application owns NSApp.
#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>
#include "../include/lith_lapis_macos.h"
#include "../../lith-core/include/lith_main.h"
#include <pthread.h>
#include <stdlib.h>

typedef struct Request {
  void (*perform)(void *);
  void *payload;
  struct Request *next;
  bool inside; // launcher.rs, Turn
} Request;
typedef struct {
  CFRunLoopSourceRef requests;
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
static Launch *launched(void);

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
  Launch *launch = launched();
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

static void turn(void);
static void finish(void);
static void retire(void);
static const LithMainHost host = {.turn = turn, .stop = finish, .end = retire};

// With `inbox` held. A standalone program gets its launch with the first thing asked of Main; nothing else runs AppKit.
static Launch *launched(void) {
  if (standalone || embedded || !lith_main_standalone()) return standalone;
  static Launch launch;
  launch = (Launch){0};
  CFRunLoopSourceContext context = {.info = &launch, .perform = deliver};
  launch.requests = CFRunLoopSourceCreate(NULL, 0, &context);
  if (!launch.requests) return NULL;
  CFRunLoopAddSource(CFRunLoopGetMain(), launch.requests, kCFRunLoopCommonModes);
  standalone = &launch;
  lith_main_host(&host);
  return standalone;
}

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

@interface LithLaunchDelegate : NSObject <NSApplicationDelegate> {
  NSMutableArray<NSArray<NSString *> *> *pending;
}
@end
@implementation LithLaunchDelegate
- (instancetype)init {
  if ((self = [super init])) {
    pending = [NSMutableArray new];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(takeLaunches:)
                                               name:@"LapisTakeLaunches" object:nil];
  }
  return self;
}

// The system can deliver the launch before there is a reader. Transfer whole launches to the
// program thread, where the app package keeps the acknowledgements of individual consumers.
- (void)enqueueLaunch:(NSArray<NSString *> *)urls {
  @synchronized (pending) { [pending addObject:urls]; }
  [NSNotificationCenter.defaultCenter postNotificationName:@"LapisLaunchAvailable" object:nil];
}

- (void)takeLaunches:(NSNotification *)note {
  // NotificationCenter delivers this synchronously on the reader's thread. No AppKit objects cross.
  NSMutableArray *result = note.object;
  @synchronized (pending) {
    [result addObjectsFromArray:pending];
    [pending removeAllObjects];
  }
}

- (void)applicationWillFinishLaunching:(NSNotification *)note {
  [NSAppleEventManager.sharedAppleEventManager setEventHandler:self andSelector:@selector(getURL:reply:)
                                               forEventClass:kInternetEventClass andEventID:kAEGetURL];
}

- (void)getURL:(NSAppleEventDescriptor *)event reply:(NSAppleEventDescriptor *)reply {
  NSString *url = [event paramDescriptorForKeyword:keyDirectObject].stringValue;
  if (url.length) [self enqueueLaunch:@[url]];
}

- (void)application:(NSApplication *)sender openURLs:(NSArray<NSURL *> *)urls {
  NSMutableArray *batch = [NSMutableArray arrayWithCapacity:urls.count];
  for (NSURL *url in urls) [batch addObject:url.absoluteString];
  [self enqueueLaunch:batch];
}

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

static void turn(void) {
  if (standalone->running) [NSApp run];
  else CFRunLoopRun();
}

static void finish(void) {
  Launch *launch = standalone;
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

static void retire(void) {
  pthread_mutex_lock(&inbox);
  Launch *launch = standalone;
  standalone = NULL;
  pthread_mutex_unlock(&inbox);
  deliver(launch);
  [launch->retry invalidate];
  if (launch->delegate) {
    [NSAppleEventManager.sharedAppleEventManager removeEventHandlerForEventClass:kInternetEventClass andEventID:kAEGetURL];
    [NSNotificationCenter.defaultCenter removeObserver:launch->delegate];
    NSApp.delegate = nil;
  }
  CFRunLoopSourceInvalidate(launch->requests);
  CFRelease(launch->requests);
  *launch = (Launch){0};
}
