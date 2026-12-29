#pragma once
#import <CoreFoundation/CoreFoundation.h>
// Word boundaries from CFStringTokenizer (current locale, with dictionaries for CJK)
static inline int te_word_range(const uint16_t *text, size_t len, size_t pos, size_t *start, size_t *end) {
  if (len == 0) return 0;
  CFStringRef str = CFStringCreateWithCharactersNoCopy(NULL, text, (CFIndex)len, kCFAllocatorNull);
  if (str == NULL) return 0;
  CFLocaleRef loc = CFLocaleCopyCurrent();
  CFStringTokenizerRef tok = CFStringTokenizerCreate(NULL, str, CFRangeMake(0, (CFIndex)len), kCFStringTokenizerUnitWordBoundary, loc);
  int ok = 0;
  if (tok != NULL) {
    CFIndex p = (CFIndex)(pos < len ? pos : len - 1);
    if (CFStringTokenizerGoToTokenAtIndex(tok, p) != kCFStringTokenizerTokenNone) {
      CFRange r = CFStringTokenizerGetCurrentTokenRange(tok);
      *start = (size_t)r.location;
      *end = (size_t)(r.location + r.length);
      ok = 1;
    }
    CFRelease(tok);
  }
  if (loc != NULL) CFRelease(loc);
  CFRelease(str);
  return ok;
}
