// UIKit / Rust edit session ABI. Offsets are UTF-16 units.
// - UIKit → Rust: each UITextInput method is addressed by session id (active, resident, read-only views); positions are UTF-16 offsets (int64), -1 is invalid (a foreign
//   UITextPosition or nil). All calls are on the UIKit main thread, answer at once and never wait for TS.
// - Rust → UIKit: the LithEditIosPlatform function table (inputDelegate notifications, view effects, scheduling the pump on the main thread); clipboard and word segmentation use
//   the LithEditPlatform shared with macOS (version 3).
#ifndef LITH_EDIT_IOS_H
#define LITH_EDIT_IOS_H

#include <stddef.h>
#include <stdint.h>

// The C part has no nullability annotations (a null pointer means "none", see each function); the ObjC part is inside NS_ASSUME_NONNULL
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wnullability-completeness"

#ifdef __cplusplus
extern "C" {
#endif

// ───────── Rust → platform: function table ─────────

#include "lith_edit_platform.h"

enum {
  LITH_EDIT_NOTIFY_TEXT_WILL = 1,
  LITH_EDIT_NOTIFY_TEXT_DID = 2,
  LITH_EDIT_NOTIFY_SELECTION_WILL = 3,
  LITH_EDIT_NOTIFY_SELECTION_DID = 4,
};
enum {
  LITH_EDIT_EFFECT_OPEN = 1,            // arg: kind (LITH_EDIT_VIEW_* below)
  LITH_EDIT_EFFECT_FOCUS = 2,           // become first responder
  LITH_EDIT_EFFECT_CLOSE = 3,           // arg = 1: remove after the keyboard hides (autofill group)
  LITH_EDIT_EFFECT_TRAITS = 4,          // keyboard traits changed: reloadInputViews
  LITH_EDIT_EFFECT_MARKED_CHANGED = 5,  // composition changed: asynchronously remove and re-add UITextInteraction (works around UIKit hiding the caret)
  LITH_EDIT_EFFECT_RETURN = 6,          // Enter on a single-line field: handed to TS as an Enter keydown
};
enum {
  LITH_EDIT_VIEW_EDITABLE = 1,  // UITextInteraction(.editable), owns the keyboard
  LITH_EDIT_VIEW_RESIDENT = 2,  // unfocused field of an autofill group: stays in the hierarchy, not interactive
  LITH_EDIT_VIEW_STATIC = 3,    // read-only session for static text: UITextInteraction(.nonEditable), no keyboard
};
typedef struct LithEditIosPlatform {
  uint32_t version;  // 1
  void (*notify)(uint64_t sid, uint32_t what);
  void (*effect)(uint64_t sid, uint32_t op, uint32_t arg);
  void (*schedule_pump)(void);  // may be called from any thread: queues DispatchQueue.main.async { lith_edit_ios_pump() }
} LithEditIosPlatform;
void lith_edit_ios_register(const LithEditIosPlatform *p);
// Synchronous, for unguarded lifecycle transfers only. work enters the target session.
void lith_edit_ios_handoff(void (*work)(void *), void *context);

// ───────── UIKit → Rust: UITextInput ─────────

typedef struct LithTextTraits {
  uint32_t keyboard_type;        // UIKeyboardType raw value
  uint32_t return_key;           // UIReturnKeyType
  uint32_t autocapitalization;   // UITextAutocapitalizationType
  uint32_t autocorrection;       // UITextAutocorrectionType
  uint32_t spell_checking;       // UITextSpellCheckingType
  uint32_t smart_quotes;         // UITextSmartQuotesType
  uint32_t smart_dashes;         // UITextSmartDashesType
  uint32_t smart_insert_delete;  // UITextSmartInsertDeleteType
  uint32_t content_type;         // lapis-edit ios::content_type number (0 = unset)
  uint32_t flags;                // 1 secure entry, 2 multiline, 4 enablesReturnKeyAutomatically
} LithTextTraits;

uint64_t lith_edit_ios_active(void);
// Main-thread snapshot. revision tracks text edits, not caret motion.
typedef struct LithEditSnapshot {
  uint32_t version, size;
  uint64_t revision;
  int64_t length, selection_start, selection_end;
  int64_t marked_start, marked_end;  // -1 when there is no composition
  int64_t affinity, kind, read_only;
} LithEditSnapshot;
int lith_edit_ios_snapshot(uint64_t sid, LithEditSnapshot *out);
// Returns the full length (grow buf and call again if it exceeds cap); -1 for an invalid range or no session
intptr_t lith_edit_ios_text(uint64_t sid, int64_t s, int64_t e, uint16_t *buf, size_t cap);
void lith_edit_ios_insert(uint64_t sid, const uint16_t *text, size_t n);
void lith_edit_ios_delete_backward(uint64_t sid);
void lith_edit_ios_replace(uint64_t sid, int64_t s, int64_t e, const uint16_t *text, size_t n);
void lith_edit_ios_set_selection(uint64_t sid, int64_t s, int64_t e, uint32_t affinity);
// clauses: nclauses (start, end, current) triples, relative to the composition start
void lith_edit_ios_set_marked(uint64_t sid, const uint16_t *text, size_t n, uint64_t sel_loc, uint64_t sel_len, const uint32_t *clauses,
                              size_t nclauses);
void lith_edit_ios_unmark(uint64_t sid);
void lith_edit_ios_set_text(uint64_t sid, const uint16_t *text, size_t n);
int lith_edit_ios_should_change(uint64_t sid, const uint16_t *text, size_t n);
// dir < 0: position(from:offset:); otherwise the UITextLayoutDirection raw value. Returns the position or -1
int lith_edit_ios_rtl(uint64_t sid, int64_t pos);
int64_t lith_edit_ios_position(uint64_t sid, int64_t pos, int64_t dir, int64_t offset);
int64_t lith_edit_ios_position_within(uint64_t sid, int64_t s, int64_t e, int64_t dir);
int lith_edit_ios_extend(uint64_t sid, int64_t pos, int64_t dir, int64_t *out2);
// View coordinates [x, y, w, h]
int lith_edit_ios_first_rect(uint64_t sid, int64_t s, int64_t e, double *out4);
int lith_edit_ios_caret_rect(uint64_t sid, int64_t pos, double *out4);
// 6 doubles per piece [x, y, w, h, flags(1 containsStart | 2 containsEnd), writingDirection]; returns the total piece count
size_t lith_edit_ios_selection_rects(uint64_t sid, int64_t s, int64_t e, double *out, size_t cap);
// within_s < 0: unrestricted range. out2: position, affinity
int lith_edit_ios_closest(uint64_t sid, double x, double y, int64_t within_s, int64_t within_e, int64_t *out2);
int lith_edit_ios_char_range_at(uint64_t sid, double x, double y, int64_t *out2);
int lith_edit_ios_hit(uint64_t sid, double x, double y);
// DOM named navigation key, UTF-8 NUL-terminated. Same modifiers as the pointer ABI.
int lith_edit_ios_navigation(uint64_t sid, const char *key, uint32_t mods);
int lith_edit_ios_can_perform(uint64_t sid, const char *action);
int lith_edit_ios_perform(uint64_t sid, const char *action);
int lith_edit_ios_can_become_first_responder(uint64_t sid);
void lith_edit_ios_resigned(uint64_t sid);
int lith_edit_ios_traits(uint64_t sid, LithTextTraits *out);
size_t lith_edit_ios_password_rules(uint64_t sid, uint16_t *buf, size_t cap);
void lith_edit_ios_pump(void);
// A key sent to TS may move focus: later typing waits until TS has processed it (text_edit/order_ios.rs)
void lith_edit_ios_barrier(void);
// Session and view placement of the text slot; out: 13 doubles [surface clip x y w h, unscaled bounds origin x y, scaled content w h, offset x y, scale x y, hidden]
int lith_edit_ios_layout(const void *frameGeometry, uint64_t *sid, uint64_t *revision, double *layout);
int lith_edit_ios_accept(const void *frameGeometry, uint64_t sid, uint64_t revision);

#ifdef __cplusplus
}
#endif

#ifdef __OBJC__
#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

/// Password fields: session views all inherit this very small ObjC base class. While a subclass is in secure entry it
/// returns YES from -lapisProxiesTextField; it then poses as a UITextField (isKindOfClass:) and forwards selectors it does not know to a hidden UITextField
/// (as Flutter's FlutterSecureTextInputView and CMP's CMPTextInputView do). The system's password autofill and "save password" recognize password fields this way.
@interface LapisSecureTextInputView : UIView
/// Subclass override: return YES in secure entry
- (BOOL)lapisProxiesTextField;
/// The hidden UITextField (built only when lapisProxiesTextField is YES)
- (nullable UITextField *)lapisProxyTextField;
@end

NS_ASSUME_NONNULL_END
#endif

#pragma clang diagnostic pop

#endif
