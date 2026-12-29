// Main-only UIKit hierarchy. T0 owns no views, only node IDs and geometry.
#import "ios_platform_view.h"
#import "darwin_presenter.h"

typedef struct {
    uint64_t node;
    double bounds[4], radius, clip[4], rounded[4], clipRadius;
} SlotGeometry;
_Static_assert(sizeof(SlotGeometry) == 120, "platform_view::Geometry ABI");
extern uint64_t lith_slot_bind(uint64_t node, bool attach);
extern uint64_t lith_slot_revision(const void *frame);
extern const void *lith_slot_acquire(const void *frame, uint64_t revision, const SlotGeometry **slots, size_t *count);
extern void lith_slot_release(const void *hits);
extern uint64_t lith_slot_hit(const void *hits, double x, double y);

@interface PlatformViewSlot : UIView
@property(nonatomic,strong) UIView *roundClip;
@property(nonatomic,strong) UIView *box;
@property(nonatomic,strong) UIView *content;
@end
@implementation PlatformViewSlot
- (instancetype)initWithContent:(UIView *)view {
    if ((self = [super initWithFrame:CGRectZero])) {
        _roundClip = [UIView new];
        _box = [UIView new];
        _content = view;
        self.clipsToBounds = _roundClip.clipsToBounds = _box.clipsToBounds = YES;
        self.hidden = YES;
        [self addSubview:_roundClip];
        [_roundClip addSubview:_box];
        [_box addSubview:view];
    }
    return self;
}
static CGRect rect(const double *b, CGFloat scale) {
    return CGRectMake(b[0]/scale,b[1]/scale,(b[2]-b[0])/scale,(b[3]-b[1])/scale);
}
- (void)apply:(const SlotGeometry *)g scale:(CGFloat)scale {
    CGRect clip = rect(g->clip,scale);
    CGRect rounded = g->clipRadius ? rect(g->rounded,scale) : clip;
    CGRect box = rect(g->bounds,scale);
    self.frame = clip;
    _roundClip.frame = CGRectOffset(rounded,-clip.origin.x,-clip.origin.y);
    _roundClip.layer.cornerRadius = g->clipRadius/scale;
    _box.frame = CGRectOffset(box,-rounded.origin.x,-rounded.origin.y);
    _box.layer.cornerRadius = g->radius/scale;
    _content.frame = _box.bounds;
    self.accessibilityFrame = UIAccessibilityConvertFrameToScreenCoordinates(
        CGRectIntersection(clip,CGRectIntersection(rounded,box)), self.superview);
    self.hidden = NO;
}
@end

@interface LithSurfaceRootView ()
@property(nonatomic,strong) NSMutableDictionary<NSNumber *,PlatformViewSlot *> *slots;
@property(nonatomic) uint64_t revision;
@end

@implementation LithSurfaceRootView {
    UIView *_underlay;
    const void *_hits;
    CGFloat _scale;
    uint64_t _generation;
}
- (instancetype)initWithCanvas:(UIView *)canvas {
    if ((self = [super initWithFrame:canvas.frame])) {
        _slots = [NSMutableDictionary dictionary];
        _canvas = canvas;
        _underlay = [UIView new];
        _interaction = [UIView new];
        for (UIView *v in @[_underlay,canvas,_interaction]) {
            v.frame = self.bounds;
            v.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
            [self addSubview:v];
        }
    }
    return self;
}
- (BOOL)underlays { return _slots.count != 0; }
- (void)dealloc { lith_slot_release(_hits); }
- (void)detach {
    lith_slot_release(_hits);
    _hits = NULL;
    for (NSNumber *key in _slots) {
        lith_slot_bind(key.unsignedLongLongValue,false);
        [_slots[key].content removeFromSuperview];
        [_slots[key] removeFromSuperview];
    }
    [_slots removeAllObjects];
}
- (BOOL)bind:(UIView *)view node:(uint64_t)node {
    if (!node || (view && (view.superview || view.alpha != 1 || !CGAffineTransformIsIdentity(view.transform)
        || [self isDescendantOfView:view]))) return NO;
    PlatformViewSlot *old = _slots[@(node)];
    if (!view && !old) return NO;
    uint64_t revision = lith_slot_bind(node,view != nil);
    if (!revision) return NO;
    _revision = revision;
    if (!view && _slots.count == 1) {
        lith_slot_release(_hits);
        _hits = NULL;
    }
    [old.content removeFromSuperview];
    [old removeFromSuperview];
    if (view) {
        PlatformViewSlot *slot = [[PlatformViewSlot alloc] initWithContent:view];
        _slots[@(node)] = slot;
        [_underlay addSubview:slot];
    } else {
        [_slots removeObjectForKey:@(node)];
    }
    return YES;
}
- (void)accept:(const void *)frame scale:(CGFloat)scale generation:(uint64_t)generation {
    const SlotGeometry *slots = NULL;
    size_t count = 0;
    const void *next = lith_slot_acquire(frame,_revision,&slots,&count);
    lith_slot_release(_hits);
    _hits = next;
    _generation = generation;
    _scale = scale;
    NSMutableSet *missing = [NSMutableSet setWithArray:_slots.allKeys];
    for (size_t i=0; i<count; i++) {
        NSNumber *key = @(slots[i].node);
        PlatformViewSlot *slot = _slots[key];
        if (!slot) continue;
        [missing removeObject:key];
        [slot apply:&slots[i] scale:scale];
        [_underlay bringSubviewToFront:slot];
    }
    for (NSNumber *key in missing) _slots[key].hidden = YES;
}
// AccessKit IDs and Lapis node handles are distinct namespaces. Expose
// native containers once, in accepted painter order, without synthesizing
// duplicate semantic elements or surfacing a subtree behind a modal.
- (NSArray *)accessibilityElements {
    if (_canvas.accessibilityViewIsModal) return @[_canvas];
    NSMutableArray *ordered = [NSMutableArray array];
    for (PlatformViewSlot *slot in _underlay.subviews) {
        if (!slot.hidden && !slot.accessibilityElementsHidden) [ordered addObject:slot];
    }
    [ordered addObject:_canvas];
    [ordered addObject:_interaction];
    return ordered;
}
- (UIView *)hitTest:(CGPoint)point withEvent:(UIEvent *)event {
    if (self.hidden || !self.userInteractionEnabled || self.alpha <= 0.01 ||
        ![self pointInside:point withEvent:event]) return nil;
    UIView *editor = [_interaction hitTest:[self convertPoint:point toView:_interaction] withEvent:event];
    if (editor && editor != _interaction) return editor;
    if (_hits && LDPCurrent(LDPSurface((CAMetalLayer *)_canvas.layer),_generation)) {
        uint64_t node = lith_slot_hit(_hits,point.x*_scale,point.y*_scale);
        PlatformViewSlot *slot = _slots[@(node)];
        if (slot && !slot.hidden) {
            UIView *v = slot.content;
            UIView *hit = [v hitTest:[self convertPoint:point toView:v] withEvent:event];
            if (hit) return hit;
        }
    }
    return [_canvas hitTest:[self convertPoint:point toView:_canvas] withEvent:event];
}
@end

LithSurfaceRootView *LithRoot(CAMetalLayer *layer) {
    UIView *canvas = (id)layer.delegate;
    if (![canvas isKindOfClass:UIView.class]) return nil;
    id parent = canvas.superview;
    return [parent isKindOfClass:LithSurfaceRootView.class] ? parent : nil;
}
BOOL LithSlotsCurrent(CAMetalLayer *layer, const void *frame) {
    LithSurfaceRootView *root = LithRoot(layer);
    uint64_t rev = lith_slot_revision(frame);
    return root.underlays ? rev && rev == root.revision : !rev;
}
void LithSlotsAccept(CAMetalLayer *layer, const void *frame, CGFloat scale, uint64_t generation) {
    LithSurfaceRootView *root = LithRoot(layer);
    if (root.underlays) [root accept:frame scale:scale generation:generation];
}
