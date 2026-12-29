#pragma once
#import <UIKit/UIKit.h>

// Called on Main within the owning surface's session scope.
void lith_ios_ax_attach(UIView *view);
void lith_ios_ax_detach(UIView *view);
