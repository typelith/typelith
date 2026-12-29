#pragma once
#import "lith_edit_ios.h"
#import "session.h"
#include <math.h>

static inline int LithValidPosition(const LithEditSnapshot *s, uint64_t revision, int64_t offset) {
    return s->version == 1 && s->size == sizeof(*s) && s->revision == revision &&
           offset >= 0 && offset <= s->length;
}

typedef struct {
    int64_t start, end;
    uint32_t startAffinity, endAffinity;
} LithEditEndpoints;

// Japanese keyboards can pass end before start. Keep affinities attached
// to the sorted endpoints. At a wrap, a caret retains its actual side.
static inline LithEditEndpoints LithOrderedEndpoints(int64_t a, int64_t b, uint32_t affinity) {
    return (LithEditEndpoints){a < b ? a : b, a < b ? b : a, a == b ? affinity : 1, 0};
}

typedef struct {
    double left, top, width, height, centerX, centerY;
} LithEditPlacement;

// Text geometry is expressed relative to the field. Keep padding in the
// bounds origin, since the scroll offset already includes the content origin.
static inline int LithEditPlace(const double *frame, LithEditPlacement *out) {
    for (int i = 0; i < 13; i++) if (!isfinite(frame[i])) return 0;
    if (frame[2] <= 0 || frame[3] <= 0 || frame[6] < 0 || frame[7] < 0 ||
        frame[10] <= 0 || frame[11] <= 0 || frame[12]) return 0;
    *out = (LithEditPlacement){frame[4], frame[5], frame[6] / frame[10], frame[7] / frame[11],
                              frame[6] * 0.5, frame[7] * 0.5};
    return isfinite(out->width) && isfinite(out->height);
}

#ifdef __OBJC__
@interface LapisIOSEditView : LapisSecureTextInputView <UITextInput, UITextInteractionDelegate, UIScribbleInteractionDelegate>
@property(nonatomic) uint64_t sid;
@property(nonatomic) uint32_t kind;
@property(nonatomic) BOOL closing;
@property(nonatomic, readonly) void *session;
@property(nonatomic, weak) UIView *canvas;
- (BOOL)hitsPoint:(CGPoint)p;
- (void)cancelForwardedTouches;
- (void)reloadTraits;
- (void)resetInteraction;
@end
#endif
