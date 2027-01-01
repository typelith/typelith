// macOS text (Apple platforms use CoreText): fonts, shaping a whole paragraph into per-UTF-16-unit advances and glyphs, rasterizing glyphs to coverage.
//
// - Fonts (lith_text_font): family + weight (CSS 100..900) + italic + numeric features (font-variant-numeric) → font number. An empty family is the system UI font (SF);
//   "ui-monospace" is the system monospace font (kCTFontUIFontUserFixedPitch; font-mono).
// - Shaping (lith_text_shape, called synchronously on the UI thread): CTLine shapes a whole paragraph (kerning, ligatures, fallback fonts) and the result is spread back by UTF-16 code unit: a cluster's width is on its
//   first unit, the others have width 0 and glyph UINT32_MAX. Fallback fonts (e.g. Chinese falling to PingFang) are registered as "faces", and glyph ids are relative to them.
// - Rasterizing (compositor thread, as in GPUI): face + glyph + point size × scale + sub-pixel step + stroke dilation step → 8-bit coverage (lith_text_raster2);
//   color fonts (emoji) give premultiplied RGBA (lith_text_raster_color). Grayscale antialiasing, no LCD smoothing.
// - App fonts (lith_text_font_data): bytes → the index-th face from CTFontManagerCreateFontDescriptorsFromData (nothing written to disk, no global
//   installation), variable fonts set the weight axis; when the family has no italic / heavy enough face it is synthesized: italic by a shear matrix, bold by a stroke at rasterizing (same horizontal emboldening as the harfrust backend).
// - Threads: font and face tables are locked; CTFont itself may be used across threads.
#import <CoreGraphics/CoreGraphics.h>
#import <CoreText/CoreText.h>
#import <Foundation/Foundation.h>
#include <math.h>
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;

#define MAX_FACES 1024
// Font table (read and written under the lock; grows by doubling, no limit). App fonts (lith_text_font_data) also carry synthetic italic (shear matrix), synthetic bold, and the main face's
// PostScript name (shaping uses it to recognize runs on the main face; only those are emboldened)
typedef struct {
  CTFontDescriptorRef desc;
  uint32_t weight, italic, numeric;
  CFStringRef family;
  uint8_t skew, bold;
  CFStringRef ps;
} Font;
static Font *fonts;
static uint32_t n_fonts, cap_fonts;

// A new entry (call under the lock; zeroed); NULL when out of memory
static Font *new_font(void) {
  if (n_fonts == cap_fonts) {
    uint32_t cap = cap_fonts != 0 ? cap_fonts * 2 : 64;
    Font *grown = realloc(fonts, cap * sizeof(Font));
    if (grown == NULL) return NULL;
    fonts = grown;
    cap_fonts = cap;
  }
  Font *f = &fonts[n_fonts++];
  memset(f, 0, sizeof *f);
  return f;
}
// Shear of synthetic italic: x += tan(14°) × y (same as browsers and the harfrust backend)
static const CGAffineTransform SKEW = {1, 0, 0.24932800284318071, 1, 0, 0};

// Faces: actual fonts met while shaping (the requested or a fallback font), deduplicated by PostScript name; one copy at size 16, copied per size on use
static CTFontRef face_font[MAX_FACES];
static CFStringRef face_name[MAX_FACES];
// Synthetic-bold faces (stroked at rasterizing)
static uint8_t face_bold[MAX_FACES];
static uint32_t n_faces;

// Small cache of (font or face number, size×64) → the CTFont at that size (high hit rate: a UI uses few sizes)
#define SIZED_CACHE 64
static struct {
  uint32_t key;
  uint32_t size64;
  CTFontRef font;
} sized[SIZED_CACHE];
static uint32_t sized_next;

static double ct_weight(uint32_t w) {
  if (w <= 100) return -0.8;
  if (w <= 200) return -0.6;
  if (w <= 300) return -0.4;
  if (w <= 400) return 0.0;
  if (w <= 500) return 0.23;
  if (w <= 600) return 0.3;
  if (w <= 700) return 0.4;
  if (w <= 800) return 0.56;
  return 0.62;
}

// Font numbers start at 1; 0 = failure. family is UTF-8; NULL or empty = system UI font
// numeric: font-variant-numeric (0 normal, 1 tnum, 2 pnum, 3 lnum, 4 onum, 5 zero)
static NSString *numeric_feature(uint32_t numeric) {
  switch (numeric) {
  case 1: return @"tnum";
  case 2: return @"pnum";
  case 3: return @"lnum";
  case 4: return @"onum";
  case 5: return @"zero";
  default: return nil;
  }
}

uint32_t lith_text_font(const char *family, uint32_t weight, uint32_t italic, uint32_t numeric) {
  @autoreleasepool {
    CFStringRef fam = (family != NULL && family[0] != 0) ? CFStringCreateWithCString(NULL, family, kCFStringEncodingUTF8) : NULL;
    pthread_mutex_lock(&mu);
    for (uint32_t i = 0; i < n_fonts; i++) {
      const Font *k = &fonts[i];
      BOOL same = k->weight == weight && k->italic == (italic != 0) && k->numeric == numeric &&
                  ((fam == NULL && k->family == NULL) || (fam != NULL && k->family != NULL && CFEqual(fam, k->family)));
      if (same) {
        pthread_mutex_unlock(&mu);
        if (fam != NULL) CFRelease(fam);
        return i + 1;
      }
    }
    NSDictionary *traits = @{
      (id)kCTFontWeightTrait : @(ct_weight(weight)),
      (id)kCTFontSymbolicTrait : @(italic ? kCTFontItalicTrait : 0),
    };
    NSMutableDictionary *attrs = [NSMutableDictionary dictionaryWithObject:traits forKey:(id)kCTFontTraitsAttribute];
    NSString *feature = numeric_feature(numeric);
    if (feature != nil) {
      attrs[(id)kCTFontFeatureSettingsAttribute] = @[ @{(id)kCTFontOpenTypeFeatureTag : feature, (id)kCTFontOpenTypeFeatureValue : @1} ];
    }
    CTFontDescriptorRef d;
    BOOL ui_mono = fam != NULL && CFEqual(fam, CFSTR("ui-monospace"));
    if (fam != NULL && !ui_mono) {
      attrs[(id)kCTFontFamilyNameAttribute] = (__bridge id)fam;
      d = CTFontDescriptorCreateWithAttributes((__bridge CFDictionaryRef)attrs);
    } else {
      CTFontRef sys = CTFontCreateUIFontForLanguage(ui_mono ? kCTFontUIFontUserFixedPitch : kCTFontUIFontSystem, 16.0, NULL);
      // The fixed-pitch font is a named face (Menlo): traits in a descriptor made from it change nothing, its family has to be asked.
      CTFontSymbolicTraits style = (weight >= 600 ? kCTFontBoldTrait : 0) | (italic ? kCTFontItalicTrait : 0);
      CTFontRef styled = ui_mono && style != 0 ? CTFontCreateCopyWithSymbolicTraits(sys, 16.0, NULL, style, style) : NULL;
      if (styled != NULL) {
        CFRelease(sys);
        sys = styled;
      }
      CTFontDescriptorRef base = CTFontCopyFontDescriptor(sys);
      d = CTFontDescriptorCreateCopyWithAttributes(base, (__bridge CFDictionaryRef)attrs);
      CFRelease(base);
      CFRelease(sys);
    }
    if (d == NULL) {
      pthread_mutex_unlock(&mu);
      if (fam != NULL) CFRelease(fam);
      return 0;
    }
    Font *f = new_font();
    if (f == NULL) {
      pthread_mutex_unlock(&mu);
      CFRelease(d);
      if (fam != NULL) CFRelease(fam);
      return 0;
    }
    uint32_t id = n_fonts - 1;
    f->desc = d;
    f->weight = weight;
    f->italic = italic != 0;
    f->numeric = numeric;
    f->family = fam; // owned by the table
    pthread_mutex_unlock(&mu);
    return id + 1;
  }
}

// key: font number (high bit 0) or 0x80000000 | face number. Call under the lock
static CTFontRef sized_font(uint32_t key, double size) {
  uint32_t s64 = (uint32_t)lround(size * 64.0);
  for (uint32_t i = 0; i < SIZED_CACHE; i++)
    if (sized[i].font != NULL && sized[i].key == key && sized[i].size64 == s64) return sized[i].font;
  CTFontRef f;
  if (key & 0x80000000u) {
    uint32_t face = key & 0x7fffffffu;
    if (face >= n_faces) return NULL;
    f = CTFontCreateCopyWithAttributes(face_font[face], s64 / 64.0, NULL, NULL);
  } else {
    if (key == 0 || key > n_fonts) return NULL;
    f = CTFontCreateWithFontDescriptor(fonts[key - 1].desc, s64 / 64.0, fonts[key - 1].skew ? &SKEW : NULL);
  }
  if (f == NULL) return NULL;
  uint32_t slot = sized_next++ % SIZED_CACHE;
  if (sized[slot].font != NULL) CFRelease(sized[slot].font);
  sized[slot].key = key;
  sized[slot].size64 = s64;
  sized[slot].font = f;
  return f;
}

// Face number (call under the lock): deduplicated by PostScript name, font matrix (synthetic italic) and synthetic bold; UINT32_MAX when full
static uint32_t face_of(CTFontRef f, int bold) {
  CFStringRef name = CTFontCopyPostScriptName(f);
  CGAffineTransform m = CTFontGetMatrix(f);
  for (uint32_t i = 0; i < n_faces; i++) {
    if (CFEqual(face_name[i], name) && face_bold[i] == (bold != 0) && CGAffineTransformEqualToTransform(CTFontGetMatrix(face_font[i]), m)) {
      CFRelease(name);
      return i;
    }
  }
  if (n_faces >= MAX_FACES) {
    CFRelease(name);
    return UINT32_MAX;
  }
  uint32_t i = n_faces++;
  face_name[i] = name;
  face_bold[i] = bold != 0;
  // NULL matrix: keeps the original font's matrix (the synthetic italic shear follows the face)
  face_font[i] = CTFontCreateCopyWithAttributes(f, 16.0, NULL, NULL);
  return i;
}

// App font: the index-th face in the font file bytes (TTF / OTF / TTC) → font number (from 1; 0 = failure). wght < 0 leaves the weight axis unset;
// synth: 1 synthetic italic, 2 synthetic bold; numeric as in lith_text_font. The bytes are copied into CFData; data is not used after the call
uint32_t lith_text_font_data(const uint8_t *data, size_t len, uint32_t index, double wght, uint32_t synth, uint32_t numeric) {
  if (data == NULL || len == 0) return 0;
  @autoreleasepool {
    CFDataRef bytes = CFDataCreate(NULL, data, (CFIndex)len);
    if (bytes == NULL) return 0;
    CFArrayRef descs = CTFontManagerCreateFontDescriptorsFromData(bytes);
    CFRelease(bytes);
    if (descs == NULL) return 0;
    if ((CFIndex)index >= CFArrayGetCount(descs)) {
      CFRelease(descs);
      return 0;
    }
    CTFontDescriptorRef base = (CTFontDescriptorRef)CFArrayGetValueAtIndex(descs, (CFIndex)index);
    NSMutableDictionary *attrs = [NSMutableDictionary dictionary];
    if (wght >= 0) {
      // Tag of the 'wght' axis (0x77676874) → value
      attrs[(id)kCTFontVariationAttribute] = @{@(0x77676874) : @(wght)};
    }
    NSString *feature = numeric_feature(numeric);
    if (feature != nil) {
      attrs[(id)kCTFontFeatureSettingsAttribute] = @[ @{(id)kCTFontOpenTypeFeatureTag : feature, (id)kCTFontOpenTypeFeatureValue : @1} ];
    }
    CTFontDescriptorRef d = attrs.count > 0 ? CTFontDescriptorCreateCopyWithAttributes(base, (__bridge CFDictionaryRef)attrs) : (CTFontDescriptorRef)CFRetain(base);
    CFRelease(descs);
    if (d == NULL) return 0;
    // PostScript name of the main face (shaping recognizes runs on it)
    CTFontRef probe = CTFontCreateWithFontDescriptor(d, 16.0, NULL);
    CFStringRef ps = probe != NULL ? CTFontCopyPostScriptName(probe) : NULL;
    if (probe != NULL) CFRelease(probe);
    if (ps == NULL) {
      CFRelease(d);
      return 0;
    }
    pthread_mutex_lock(&mu);
    Font *f = new_font();
    if (f == NULL) {
      pthread_mutex_unlock(&mu);
      CFRelease(d);
      CFRelease(ps);
      return 0;
    }
    uint32_t id = n_fonts - 1;
    f->desc = d;
    f->numeric = numeric;
    // lith_text_font looks up by family: give this entry a name no request can have, so it is never matched
    f->family = CFSTR("\x01lith-font-data");
    f->skew = (synth & 1) != 0;
    f->bold = (synth & 2) != 0;
    f->ps = ps;
    pthread_mutex_unlock(&mu);
    return id + 1;
  }
}

// Shapes a text: s is n UTF-16 code units. adv / glyph / face have n entries: advance (device pixels), glyph id and face number per unit (following units of a cluster have width 0 and
// glyph UINT32_MAX). Returns the total width; -1 for a bad font number
double lith_text_shape(uint32_t font, double size, const uint16_t *s, uint32_t n, float *adv, uint32_t *glyph, uint32_t *face) {
  for (uint32_t i = 0; i < n; i++) {
    adv[i] = 0;
    glyph[i] = UINT32_MAX;
    face[i] = UINT32_MAX;
  }
  if (n == 0) return 0;
  @autoreleasepool {
    pthread_mutex_lock(&mu);
    CTFontRef f = sized_font(font, size);
    if (f == NULL) {
      pthread_mutex_unlock(&mu);
      return -1;
    }
    CFRetain(f);
    pthread_mutex_unlock(&mu);
    // A tab is blank and four spaces wide wherever it stands, as in text_harfrust; CoreText goes to stops of its own.
    uint16_t *flat = NULL;
    for (uint32_t i = 0; i < n; i++) {
      if (s[i] != 9) continue;
      if (flat == NULL) memcpy(flat = malloc(sizeof(uint16_t) * n), s, sizeof(uint16_t) * n);
      flat[i] = 32;
    }
    CFStringRef str = CFStringCreateWithCharactersNoCopy(NULL, flat != NULL ? flat : s, n, kCFAllocatorNull);
    NSDictionary *attrs = @{(id)kCTFontAttributeName : (__bridge id)f, (id)kCTLigatureAttributeName : @1};
    CFAttributedStringRef as = CFAttributedStringCreate(NULL, str, (__bridge CFDictionaryRef)attrs);
    CTLineRef line = CTLineCreateWithAttributedString(as);
    CFArrayRef runs = CTLineGetGlyphRuns(line);
    CFIndex nr = CFArrayGetCount(runs);
    for (CFIndex r = 0; r < nr; r++) {
      CTRunRef run = (CTRunRef)CFArrayGetValueAtIndex(runs, r);
      CFIndex ng = CTRunGetGlyphCount(run);
      if (ng == 0) continue;
      CTFontRef rf = (CTFontRef)CFDictionaryGetValue(CTRunGetAttributes(run), kCTFontAttributeName);
      pthread_mutex_lock(&mu);
      // Synthetic bold applies only to the main face (fallback fonts have their own weight)
      int bold = 0;
      if (rf != NULL && font >= 1 && font <= n_fonts && fonts[font - 1].bold) {
        CFStringRef rn = CTFontCopyPostScriptName(rf);
        bold = fonts[font - 1].ps != NULL && CFEqual(rn, fonts[font - 1].ps);
        CFRelease(rn);
      }
      uint32_t fc = rf != NULL ? face_of(rf, bold) : UINT32_MAX;
      pthread_mutex_unlock(&mu);
      CGGlyph *gs = malloc(sizeof(CGGlyph) * (size_t)ng);
      CFIndex *idx = malloc(sizeof(CFIndex) * (size_t)ng);
      CGSize *as2 = malloc(sizeof(CGSize) * (size_t)ng);
      CTRunGetGlyphs(run, CFRangeMake(0, ng), gs);
      CTRunGetStringIndices(run, CFRangeMake(0, ng), idx);
      CTRunGetAdvances(run, CFRangeMake(0, ng), as2);
      for (CFIndex g = 0; g < ng; g++) {
        CFIndex u = idx[g];
        if (u < 0 || (uint32_t)u >= n) continue;
        // Several glyphs on one code unit (split glyphs, stacked combining marks): widths add up and the first glyph id is kept
        adv[u] += (float)as2[g].width;
        if (glyph[u] == UINT32_MAX) {
          glyph[u] = gs[g];
          face[u] = fc;
        }
      }
      free(gs);
      free(idx);
      free(as2);
    }
    double w = CTLineGetTypographicBounds(line, NULL, NULL, NULL);
    for (uint32_t i = 0; flat != NULL && i < n; i++) {
      if (s[i] != 9) continue;
      w += adv[i] * 3;
      adv[i] *= 4;
    }
    CFRelease(line);
    CFRelease(as);
    CFRelease(str);
    free(flat);
    CFRelease(f);
    return w;
  }
}

// Vertical font metrics (device pixels): m[0] = ascent, m[1] = descent (positive), m[2] = leading. 0 on success
int32_t lith_text_metrics(uint32_t font, double size, double *m) {
  pthread_mutex_lock(&mu);
  CTFontRef f = sized_font(font, size);
  if (f != NULL) {
    m[0] = CTFontGetAscent(f);
    m[1] = CTFontGetDescent(f);
    m[2] = CTFontGetLeading(f);
  }
  pthread_mutex_unlock(&mu);
  return f != NULL ? 0 : -1;
}

// No stroke dilation when the user turned off font smoothing (defaults write -g AppleFontSmoothing -int 0); unset or non-zero follows the system default (on)
#if TARGET_OS_OSX
static void read_smoothing(void *context) {
  Boolean valid = false;
  CFIndex n = CFPreferencesGetAppIntegerValue(CFSTR("AppleFontSmoothing"), kCFPreferencesAnyApplication, &valid);
  *(int *)context = !valid || n != 0;
}
#endif
static int smoothing_allowed(void) {
#if TARGET_OS_OSX
  static int enabled;
  static dispatch_once_t once;
  dispatch_once_f(&once, &enabled, read_smoothing);
  return enabled;
#else
  return 1;
#endif
}

// Glyph bounds in device pixels (font at point size × scale, x shifted right by shift device pixels): 1 pixel of margin on each side for antialiasing
static void device_box(CTFontRef f, CGGlyph g, double scale, double shift, int32_t *l, int32_t *b, int32_t *w, int32_t *h, int *empty) {
  CGRect r;
  CTFontGetBoundingRectsForGlyphs(f, kCTFontOrientationHorizontal, &g, &r, 1);
  *empty = r.size.width <= 0 || r.size.height <= 0;
  if (*empty) return;
  double x0 = r.origin.x * scale + shift, y0 = r.origin.y * scale;
  double x1 = (r.origin.x + r.size.width) * scale + shift, y1 = (r.origin.y + r.size.height) * scale;
  *l = (int32_t)floor(x0) - 1;
  *b = (int32_t)floor(y0) - 1;
  *w = (int32_t)ceil(x1) + 1 - *l;
  *h = (int32_t)ceil(y1) + 1 - *b;
}

// Rasterizes a monochrome glyph (as GPUI): the font is at point size (the size used for shaping: SF's tracking and optical size vary with point size) and the CTM scales by scale to device pixels;
// x is shifted right by sub/4 device pixel (four sub-pixel positions); level (0..4, by foreground luminance, computed by the compositor thread) is CoreGraphics' stroke dilation step
// (font smoothing, the system's native weight). The bitmap is 8-bit coverage (kCGImageAlphaOnly). box gives [width, height, left, top] (device pixels: left = bitmap left relative to the pen,
// top = bitmap top above the baseline). Returns the byte count (width × height, top to bottom); minus the needed count when cap is too small; INT32_MIN for a bad face; 0 for a blank glyph
static int32_t raster_glyph(uint32_t face, uint32_t glyph, double size, double scale, uint32_t sub, uint32_t level, bool color, uint8_t *out, uint32_t cap, int32_t *box) {
  box[0] = box[1] = box[2] = box[3] = 0;
  if (!(scale > 0)) scale = 1;
  @autoreleasepool {
    pthread_mutex_lock(&mu);
    CTFontRef f = face < n_faces ? sized_font(0x80000000u | face, size) : NULL;
    if (f != NULL) CFRetain(f);
    // Synthetic bold: stroke width = size / 24 (points; half on each side, the same horizontal amount as the harfrust backend)
    double embolden = !color && face < n_faces && face_bold[face] ? size / 24.0 : 0;
    pthread_mutex_unlock(&mu);
    if (f == NULL) return INT32_MIN;
    CGGlyph g = (CGGlyph)glyph;
    double shift = (sub & 3) / 4.0;
    int32_t left, bottom, w, h;
    int empty;
    device_box(f, g, scale, shift, &left, &bottom, &w, &h, &empty);
    if (empty) {
      CFRelease(f);
      return 0;
    }
    if (embolden > 0) {
      int32_t pad = (int32_t)ceil(embolden * scale / 2);
      left -= pad;
      bottom -= pad;
      w += 2 * pad;
      h += 2 * pad;
    }
    int64_t need = (int64_t)w * h * (color ? 4 : 1);
    if (need > INT32_MAX) {
      CFRelease(f);
      return INT32_MIN;
    }
    if ((uint64_t)need > cap) {
      CFRelease(f);
      return -(int32_t)need;
    }
    memset(out, 0, (size_t)need);
    CGColorSpaceRef rgb = color ? CGColorSpaceCreateDeviceRGB() : NULL;
    CGBitmapInfo alpha = (CGBitmapInfo)(color ? kCGImageAlphaPremultipliedLast : kCGImageAlphaOnly);
    CGContextRef cx = CGBitmapContextCreate(out, (size_t)w, (size_t)h, 8, (size_t)w * (color ? 4 : 1), rgb, alpha);
    if (rgb) CGColorSpaceRelease(rgb);
    if (cx == NULL) {
      CFRelease(f);
      return INT32_MIN;
    }
    if (!color) CGContextSetTextDrawingMode(cx, kCGTextFill);
    CGContextSetAllowsAntialiasing(cx, true);
    CGContextSetShouldAntialias(cx, true);
    if (!color) {
      CGContextSetAllowsFontSubpixelPositioning(cx, true);
      CGContextSetShouldSubpixelPositionFonts(cx, true);
      CGContextSetAllowsFontSubpixelQuantization(cx, false);
      CGContextSetShouldSubpixelQuantizeFonts(cx, false);
      if (!smoothing_allowed()) {
        CGContextSetShouldSmoothFonts(cx, false);
        CGContextSetGrayFillColor(cx, 0.0, 1.0);
      } else if (level > 0) {
        CGContextSetShouldSmoothFonts(cx, true);
        CGContextSetGrayFillColor(cx, (level > 4 ? 4 : level) * 0.25, 1.0);
      } else {
        CGContextSetGrayFillColor(cx, 0.0, 1.0);
      }
      if (embolden > 0) {
        CGContextSetTextDrawingMode(cx, kCGTextFillStroke);
        CGContextSetGrayStrokeColor(cx, 0.0, 1.0);
        CGContextSetLineWidth(cx, embolden);
      }
    }
    CGContextTranslateCTM(cx, -left + shift, -bottom);
    CGContextScaleCTM(cx, scale, scale);
    CGPoint pos = CGPointMake(0, 0);
    CTFontDrawGlyphs(f, &g, &pos, 1, cx);
    CGContextFlush(cx);
    CGContextRelease(cx);
    CFRelease(f);
    box[0] = w;
    box[1] = h;
    box[2] = left;
    box[3] = bottom + h;
    return (int32_t)need;
  }
}

int32_t lith_text_raster2(uint32_t face, uint32_t glyph, double size, double scale, uint32_t sub, uint32_t level, uint8_t *out, uint32_t cap, int32_t *box) {
  return raster_glyph(face, glyph, size, scale, sub, level, false, out, cap, box);
}

// The 1× interface (no offset, no emboldening): same as lith_text_raster2(face, glyph, size, 1, 0, 0, …)
int32_t lith_text_raster(uint32_t face, uint32_t glyph, double size, uint8_t *out, uint32_t cap, int32_t *box) {
  return lith_text_raster2(face, glyph, size, 1.0, 0, 0, out, cap, box);
}

// Whether the face is a color font (Apple Color Emoji etc.: kCTFontTraitColorGlyphs). 1 yes, 0 no, -1 bad face
int32_t lith_text_face_is_color(uint32_t face) {
  pthread_mutex_lock(&mu);
  int32_t r = face < n_faces ? ((CTFontGetSymbolicTraits(face_font[face]) & kCTFontTraitColorGlyphs) != 0) : -1;
  pthread_mutex_unlock(&mu);
  return r;
}

// Rasterizes a color glyph (emoji): premultiplied RGBA8 (4 bytes per pixel, R G B A in memory), point size × scale, no offset. box and return value as in lith_text_raster2
// (byte count is width × height × 4)
int32_t lith_text_raster_color(uint32_t face, uint32_t glyph, double size, double scale, uint8_t *out, uint32_t cap, int32_t *box) {
  return raster_glyph(face, glyph, size, scale, 0, 0, true, out, cap, box);
}
