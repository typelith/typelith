#pragma once
#include <limits.h>
#include <stddef.h>
#include <stdint.h>
#include "lith_wire.gen.h"

// Shared AppKit / UIKit NSUnderlineStyle -> [start, end, ClauseStyle] triple encoder.
// NSUnderlineStyleThick = 0x02, NSUnderlineStyleDouble = 0x09; pattern bits live in 0x0f00.
static inline int lith_encode_underline_clause(
    size_t location,
    size_t length,
    uintptr_t style,
    int has_clause_segment,
    uint32_t out[3]) {
  uintptr_t line = style & 0xffu;
  if ((!line && !has_clause_segment) || length == 0) return 0;
  if (location > UINT32_MAX || length > UINT32_MAX - location) return 0;
  out[0] = (uint32_t)location;
  out[1] = (uint32_t)(location + length);
  out[2] = (line == 0x02u || line == 0x09u)
               ? (uint32_t)LITH_CLAUSE_TARGET_CONVERTED
               : ((style & 0x0f00u) ? (uint32_t)LITH_CLAUSE_CONVERTED
                                    : (uint32_t)LITH_CLAUSE_RAW);
  return 1;
}
