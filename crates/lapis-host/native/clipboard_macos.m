// The general pasteboard for clipboard.rs. Kinds: 0 text, 1 html, 2 png, 3 url. Any thread; the caller serializes.
#import <AppKit/AppKit.h>
#include <stdlib.h>
#include <string.h>

static NSPasteboardType type_of(int kind) {
  return kind == 0 ? NSPasteboardTypeString : kind == 1 ? NSPasteboardTypeHTML : kind == 2 ? NSPasteboardTypePNG : NSPasteboardTypeURL;
}

int lith_mac_clipboard_has(int kind) {
  @autoreleasepool {
    NSArray<NSPasteboardType> *types = NSPasteboard.generalPasteboard.types;
    return [types containsObject:type_of(kind)] || (kind == 2 && [types containsObject:NSPasteboardTypeTIFF]);
  }
}

// The bytes of `kind`, to be freed by the caller; NULL when it is not offered.
uint8_t *lith_mac_clipboard_read(int kind, size_t *len) {
  @autoreleasepool {
    NSPasteboard *board = NSPasteboard.generalPasteboard;
    NSData *data;
    if (kind == 2) {
      data = [board dataForType:NSPasteboardTypePNG];
      // Many programs offer a picture as TIFF only.
      if (!data) {
        NSData *tiff = [board dataForType:NSPasteboardTypeTIFF];
        data = tiff ? [[NSBitmapImageRep imageRepWithData:tiff] representationUsingType:NSBitmapImageFileTypePNG properties:@{}] : nil;
      }
    } else {
      data = [[board stringForType:type_of(kind)] dataUsingEncoding:NSUTF8StringEncoding];
    }
    if (!data) return NULL;
    uint8_t *bytes = malloc(data.length ?: 1);
    if (!bytes) return NULL;
    if (data.length) memcpy(bytes, data.bytes, data.length);
    *len = data.length;
    return bytes;
  }
}

long lith_mac_clipboard_changes(void) {
  @autoreleasepool { return NSPasteboard.generalPasteboard.changeCount; }
}

// Offers the parts that are not NULL; returns the change count of this write, or -1.
long lith_mac_clipboard_write(const uint8_t *const parts[4], const size_t lens[4], int sensitive) {
  @autoreleasepool {
    NSPasteboard *board = NSPasteboard.generalPasteboard;
    NSPasteboardItem *item = [NSPasteboardItem new];
    BOOL any = NO, ok = YES;
    for (int kind = 0; kind < 4; kind++) {
      if (!parts[kind]) continue;
      any = YES;
      ok = [item setData:[NSData dataWithBytes:parts[kind] length:lens[kind]] forType:type_of(kind)] && ok;
    }
    // The convention that clipboard managers follow (nspasteboard.org).
    if (sensitive) [item setData:NSData.data forType:@"org.nspasteboard.ConcealedType"];
    NSInteger count = [board clearContents];
    if (any && !(ok && [board writeObjects:@[ item ]])) return -1;
    return count;
  }
}
