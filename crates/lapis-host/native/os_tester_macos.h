#pragma once
#include <stdbool.h>
#include <stdint.h>
@class NSEvent, NSView;
@protocol MTLCommandBuffer;

uint64_t tester_now_ns(void);
void tester_open(NSView *view);
void tester_close(NSView *view);
uint32_t tester_target_fps(NSView *view);

typedef struct {
  uint64_t session, seq;
  uint32_t kind, phase, mods;
  uint64_t birth, recv;
} TesterEvent;
TesterEvent tester_enter(NSEvent *event, uint32_t kind, uint32_t mods);
void tester_leave(TesterEvent *previous);
#define TESTER_EVENT(e, kind, mods) \
  __attribute__((cleanup(tester_leave))) TesterEvent previousEvent = tester_enter(e, kind, mods)

typedef struct {
  uint32_t id;
  uint64_t ticket, start, end, submit, presented;
  bool dropped;
} TesterFrame;
void tester_tick(void);
void tester_completed(id<MTLCommandBuffer> command);
void tester_drawable_begin(void);
void tester_drawable_end(bool acquired);
TesterFrame tester_frame(uint32_t id, uint64_t ticket);
uint64_t tester_reserve(void);
void tester_submit(uint64_t token);
void tester_presented(TesterFrame frame, uint64_t token, double seconds);
