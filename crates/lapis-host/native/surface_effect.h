#pragma once
#import "darwin_presenter.h"

// Exactly one writer per lane. Main owns all consumers and all UI objects.
typedef enum : uint32_t { Cursor, Haptic, ContextMenu, Chrome, StatusBar, MenuBar } SurfaceEffect;
enum { LithSeparator = 1, LithSubmenu = 2, LithDisabled = 4, LithChecked = 8,
       LithDestructive = 16, LithRadio = 32, LithCheckable = 64 };
typedef struct {
    uint64_t id;
    int32_t parent;
    uint32_t flags;
    const uint8_t *title; size_t title_len;
    const uint8_t *shortcut; size_t shortcut_len;
    const uint8_t *icon; size_t icon_len;
} NativeMenuEntry;
typedef void (*LithReply)(void *, uint64_t, uint64_t);
void LithEffectsAttach(CAMetalLayer *layer, id view);
#if !TARGET_OS_IOS
@class NSMenu;
NSMenu *LithMenuBar(CAMetalLayer *layer);
void LithMenuFocus(CAMetalLayer *layer, BOOL key);
#endif
void LithEffectsDetach(CAMetalLayer *layer);
int lith_effect(void *layer, unsigned lane, SurfaceEffect kind, uint32_t value,
                uint64_t request, uint32_t anchor, double x, double y,
                const NativeMenuEntry *items, size_t count, LithReply reply, void *token);
