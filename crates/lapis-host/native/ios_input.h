#pragma once
#import <UIKit/UIKit.h>
@class LithCtx;
Class lith_ios_edit_class(void);
void lith_ios_install_input(void *session, LithCtx *ctx, UIView *view);
void lith_ios_uninstall_input(void);
LithCtx *lith_ios_context(void *session);
void lith_ios_overlay(BOOL overlay);
