// Link against native/launcher.m. No window server or permission required.
#import <AppKit/AppKit.h>
#include "../include/lith_lapis_macos.h"
#include <assert.h>
#include <pthread.h>
#include <unistd.h>

int lith_darwin_main(int argc, const char *const *argv, int (*entry)(int,const char *const *));
int lith_mac_post(void (*perform)(void *),void *payload,bool inside);
bool lith_mac_serve(void);

static void check_main(void *payload) {
  assert(pthread_main_np());
  assert(!NSApp);
  ++*(int *)payload;
}

static char order[8];
static dispatch_semaphore_t asked;
static void note(void *letter) { strcat(order, letter); }
// Main waits inside a callback: it answers the editor, and a window, with all that was asked for after it, comes when it is back.
static void wait_inside(void *none) {
  dispatch_semaphore_wait(asked, DISPATCH_TIME_FOREVER);
  assert(!lith_mac_serve() && !strcmp(order, "ab"));
  note("-");
}

static int run(int argc, const char *const *argv) {
  assert(!pthread_main_np());
  assert(!lith_darwin_register_main());
  assert(pthread_get_stacksize_np(pthread_self()) >= 8*1024*1024);
  assert(argc == 2 && !strcmp(argv[1],"--help"));
  int *calls = (int *)argv[0];
  usleep(1000); // Let Main enter the dormant run loop.
  for (int i=0; i<128; ++i) assert(lith_mac_post(check_main, calls, false));
  asked = dispatch_semaphore_create(0);
  order[0] = 0;
  assert(lith_mac_post(wait_inside, NULL, false));
  assert(lith_mac_post(note, "a", true) && lith_mac_post(note, "b", true));
  assert(lith_mac_post(note, "W", false) && lith_mac_post(note, "c", true));
  dispatch_semaphore_signal(asked);
  return 37;
}

int main(void) {
  for (int i=0; i<16; ++i) {
    int calls = 0;
    const char *argv[] = {(char *)&calls,"--help",NULL};
    assert(!lith_mac_post(check_main,&calls,false));
    assert(lith_darwin_main(2,argv,run)==37);
    assert(!NSApp && calls==128 && !strcmp(order, "ab-Wc"));
  }
  // An embedding host owns Main. Its run loop services posted callbacks
  // without being stopped or activating AppKit by the standalone launcher.
  assert(lith_darwin_register_main());
  int embedded = 0;
  assert(lith_mac_post(check_main, &embedded, true));
  CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.05, false);
  assert(embedded == 1 && !NSApp);
  puts("dormant_mac: 16 launches, 2048 callbacks, 0 AppKit initializations");
  return 0;
}
