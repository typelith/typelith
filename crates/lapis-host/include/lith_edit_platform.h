#pragma once
#include <stdint.h>
#include <stddef.h>

// Version 2 separates menu validation from explicit paste actions; 3 reports a clipboard write that failed.
typedef struct LithEditPlatform {
  uint32_t version;  // 3
  void (*invalidate)(void);
  void (*discard_marked)(void);
  size_t (*pasteboard_read)(uint16_t *buf, size_t cap);  // full length; SIZE_MAX when there is no text
  int (*pasteboard_write)(const uint16_t *text, size_t len);  // 0: not taken
  int (*word_range)(const uint16_t *text, size_t len, size_t pos, size_t *start, size_t *end);
  void (*blink_period)(double *on, double *off);
  int (*pasteboard_has_text)(void);
} LithEditPlatform;
void lith_edit_register_platform(const LithEditPlatform *p);
