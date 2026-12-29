#pragma once
#import <UIKit/UIKit.h>
#import <QuartzCore/CAMetalLayer.h>

@interface LithSurfaceRootView : UIView
@property(nonatomic,readonly) UIView *canvas;
@property(nonatomic,readonly) UIView *interaction;
@property(nonatomic,readonly) BOOL underlays;
- (instancetype)initWithCanvas:(UIView *)canvas;
- (void)detach;
- (BOOL)bind:(UIView *)view node:(uint64_t)node;
@end

LithSurfaceRootView *LithRoot(CAMetalLayer *layer);
BOOL LithSlotsCurrent(CAMetalLayer *layer, const void *frame);
void LithSlotsAccept(CAMetalLayer *layer, const void *frame, CGFloat scale, uint64_t generation);
