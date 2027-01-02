#pragma once
#include <stdbool.h>
#include <stdint.h>

// Main-confined publishers. All geometry is local to the surface, in points.
typedef struct {
    float width, height, scale, fps, safe[4], textScale;
    bool dark, highContrast, reduceMotion, foreground;
    float keyboardGuide[4];
    bool sampleGuide;
    uint8_t primaryPointer; // 0 fine, 1 coarse, 2 none
    bool canHover;
    uint8_t windowState; // 0 normal, 1 maximized, 2 minimized, 3 fullscreen
    float titleBarLeft, titleBarHeight;
} LithViewMetrics;
typedef struct {
    float begin[4], end[4], durationMs;
    uint32_t curve;
} LithKeyboardFrame;
void lith_metrics_view(void *session, LithViewMetrics view);
void lith_metrics_keyboard(void *session, LithKeyboardFrame frame);
