#ifndef LITH_LAPIS_IOS_H
#define LITH_LAPIS_IOS_H

#include <stdint.h>
#ifdef __OBJC__
#import <UIKit/UIKit.h>
#import <QuartzCore/CAMetalLayer.h>
#endif

#ifdef __cplusplus
extern "C" {
#endif

#ifdef __OBJC__
// Surface root for library hosts. Install it as a view, then register its
// canvas layer on Main. A binary host creates this same hierarchy.
UIView *lith_ios_surface_root(CGRect frame);
CAMetalLayer *lith_ios_surface_layer(UIView *root);
#endif

// Embedding ABI v1. Register the layer on Main before calling lith_ts_main
// on a worker. For multiple mounts, use with_view on Main to scope updates,
// input and detach. Returns zero if the layer has no live session.
int lith_ios_with_view(void *layer, void (*perform)(void *), void *payload);
// Main, Surface Kernel hierarchy only. Supply an unattached, full-opacity
// UIView and the complete generational node handle. NULL removes the slot.
// The subtree owns its gesture stream until UIKit ends or cancels it. Disable
// interaction explicitly when a modal should cancel an in-progress gesture.
int lith_ios_platform_view(void *layer, uint64_t node, void *view);
// Associate a surface producer with a node. Zero removes the association.
int lith_ios_external_texture(void *layer, uint64_t node, uint32_t slot);
void lith_ios_register_view(void *ca_metal_layer, double scale, double fps, int visible);
void lith_ios_update_view(double scale, double fps, int visible);
void lith_ios_push_pointer(int kind, double x, double y, int button_or_id);
void lith_ios_push_scroll(double dx, double dy);
void lith_ios_push_key(uint32_t codepoint, int down, uint32_t mods);

#ifdef __cplusplus
}
#endif

#endif
