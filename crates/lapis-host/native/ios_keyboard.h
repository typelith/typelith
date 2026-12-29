#pragma once
#import <UIKit/UIKit.h>

NSObject *lith_keyboard_install(UIView *view, void *session);
void lith_keyboard_uninstall(NSObject *token);
void lith_keyboard_defer_removal(NSObject *token, UIView *container);
