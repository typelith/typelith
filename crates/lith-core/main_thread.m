#include "include/lith_main.h"
#include <CoreFoundation/CoreFoundation.h>
#include <pthread.h>
#include <stdatomic.h>

typedef struct {
  LithEntry entry;
  int argc;
  const char *const *argv;
  int result;
  bool done; // main thread only
  CFRunLoopSourceRef finished;
} Launch;

// Swift calls from the command line need the main queue too. Only a window host can take over the loop.
#ifdef LITH_LAPIS
static _Atomic(const LithMainHost *) main_host;
static atomic_bool running;

bool lith_main_standalone(void) { return atomic_load(&running); }
void lith_main_host(const LithMainHost *host) { atomic_store(&main_host, host); }
#endif

static void finish(void *info) {
  ((Launch *)info)->done = true;
#ifdef LITH_LAPIS
  const LithMainHost *host = atomic_load(&main_host);
  if (host) { host->stop(); return; }
#endif
  CFRunLoopStop(CFRunLoopGetMain());
}

static void *program(void *info) {
  Launch *launch = info;
#ifdef LITH_LAPIS
  pthread_setname_np("lith-ui"); // tools/ui-soak finds the program by this name
#endif
  @autoreleasepool { launch->result = launch->entry(launch->argc, launch->argv); }
  CFRunLoopSourceSignal(launch->finished);
  CFRunLoopWakeUp(CFRunLoopGetMain());
  return NULL;
}

int lith_main_thread(int argc, const char *const *argv, LithEntry entry) {
  if (!pthread_main_np()) return entry(argc, argv);
  @autoreleasepool {
    Launch launch = {.entry = entry, .argc = argc, .argv = argv, .result = 1};
    CFRunLoopSourceContext context = {.info = &launch, .perform = finish};
    launch.finished = CFRunLoopSourceCreate(NULL, 1, &context);
    if (!launch.finished) return 1;
    CFRunLoopAddSource(CFRunLoopGetMain(), launch.finished, kCFRunLoopCommonModes);
#ifdef LITH_LAPIS
    atomic_store(&running, true);
#endif
    pthread_attr_t attributes;
    pthread_t thread;
    int error = pthread_attr_init(&attributes);
    if (!error) {
      error = pthread_attr_setstacksize(&attributes, 8 * 1024 * 1024);
      if (!error) error = pthread_create(&thread, &attributes, program, &launch);
      pthread_attr_destroy(&attributes);
    }
    if (!error) {
      while (!launch.done) {
#ifdef LITH_LAPIS
        const LithMainHost *host = atomic_load(&main_host);
        if (host) { host->turn(); continue; }
#endif
        CFRunLoopRun();
      }
      pthread_join(thread, NULL);
    }
#ifdef LITH_LAPIS
    atomic_store(&running, false);
    const LithMainHost *host = atomic_exchange(&main_host, NULL);
    if (host) host->end();
#endif
    CFRunLoopSourceInvalidate(launch.finished);
    CFRelease(launch.finished);
    return launch.result;
  }
}
