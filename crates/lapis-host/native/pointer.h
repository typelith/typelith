#pragma once
#include <stdint.h>
#include <stddef.h>

// v1. The session stamps surface_epoch and input_seq on publication.
typedef struct {
    uint64_t surface_epoch, input_seq, timestamp_ns;
    uint32_t pointer_id, press_seq;
    float x_pt, y_pt, pressure, radius_pt;
    uint32_t buttons, modifiers;
    uint16_t phase;
    uint8_t device, flags;
    uint32_t reserved;
} LithPointerSample;
_Static_assert(sizeof(LithPointerSample) == 64, "pointer v1 size");
_Static_assert(offsetof(LithPointerSample, pointer_id) == 24, "pointer v1 id");
_Static_assert(offsetof(LithPointerSample, x_pt) == 32, "pointer v1 position");
_Static_assert(offsetof(LithPointerSample, phase) == 56, "pointer v1 phase");
enum { LithPrimary = 1 };
enum { LithMouse, LithDirect, LithStylus, LithIndirect };
void lith_platform_pointer(LithPointerSample sample);
void lith_platform_wheel(double x, double y, double dx, double dy, uint32_t phase,
                         uint32_t precise, uint32_t modifiers);

// a trackpad gesture sample, in the same ordered input queue. Magnify and rotate are independent streams.
typedef struct {
    uint8_t kind;     // LithGestureMagnify | LithGestureRotate
    uint8_t phase;    // LithGestureBegin .. LithGestureCancel
    uint16_t reserved;
    uint32_t modifiers;
    float x_pt, y_pt;
    float delta;      // magnify: linear step m (scale *= 1 + m); rotate: clockwise degrees
    uint32_t reserved2;
    uint64_t timestamp_ns;
} LithPlatformGesture;
_Static_assert(sizeof(LithPlatformGesture) == 32, "gesture v1 size");
enum { LithGestureMagnify = 1, LithGestureRotate = 2 };
enum { LithGestureBegin = 1, LithGestureUpdate = 2, LithGestureEnd = 3, LithGestureCancel = 4 };
void lith_platform_gesture(const LithPlatformGesture *gesture);
