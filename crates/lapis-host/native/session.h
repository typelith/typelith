#pragma once
#include <stdint.h>
#include <stdbool.h>
#if defined(__APPLE__)
#include <TargetConditionals.h>
#endif
bool lith_back_key(uint32_t key, uint32_t mods);
bool lith_back(int phase, double progress, bool right);
int lith_session_unbound(void);
void *lith_session_current(void);
void lith_session_release(void *session);
void *lith_session_enter(void *session);
void lith_session_leave(void *previous);
void lith_session_request_close(void *session);
void lith_session_close(void *session);
void lith_session_wake(void *session);
#if defined(__APPLE__) && TARGET_OS_OSX
// src/size_sync.rs
uint64_t lith_size_due(void *session);
void lith_size_await(void *session);
void lith_size_drawn(void *session, uint64_t seq);
void lith_size_settled(void *session);
void lith_picture_lost(void *session);
#endif
static inline void LithLeaveSession(void **previous) { lith_session_leave(*previous); }
#define LITH_SESSION_SCOPE(session) \
  __attribute__((cleanup(LithLeaveSession))) void *lithPreviousSession = lith_session_enter(session)
