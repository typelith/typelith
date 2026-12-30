// The main thread of a standalone program on macOS (lith-core/main_thread.m). The process main thread belongs to the platform:
// the program runs on a second thread and the main thread runs its run loop.
#pragma once
#include <stdbool.h>

typedef int (*LithEntry)(int, const char *const *);

// What a UI host does with that run loop. Each is called on the main thread.
typedef struct {
  void (*turn)(void); // runs the loop until something stops it
  void (*stop)(void); // ends the running turn: the program has returned
  void (*end)(void);  // after the program's thread is joined
} LithMainHost;

// Runs the program. Off the main thread it is a plain call.
int lith_main_thread(int argc, const char *const *argv, LithEntry entry);
// True while the main thread runs a program's loop, false in an application that embeds one.
bool lith_main_standalone(void);
// From any thread, at most one host in a run; the next turn of the loop is the host's.
void lith_main_host(const LithMainHost *host);
