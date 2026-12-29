// Run on Darwin without UIKit or a simulator. Tests the same position and
// range checks the UITextInput methods run before calling into the editor.
#include "ios_edit_view.h"
#include <assert.h>
#include <stdio.h>

int main(void) {
    _Static_assert(sizeof(LithEditSnapshot) == 80, "Rust and UIKit snapshot ABI");
    LithEditSnapshot s = {.version = 1, .size = sizeof s, .revision = 44, .length = 5};
    assert(LithValidPosition(&s, 44, 0));
    assert(LithValidPosition(&s, 44, 5));
    assert(!LithValidPosition(&s, 43, 2));
    assert(!LithValidPosition(&s, 44, -1));
    assert(!LithValidPosition(&s, 44, 6));
    assert(!LithValidPosition(&s, 44, INT64_MAX));
    s.size--;
    assert(!LithValidPosition(&s, 44, 1));
    s.size++;
    s.version++;
    assert(!LithValidPosition(&s, 44, 1));

    LithEditEndpoints r = LithOrderedEndpoints(5, 1, 0);
    assert(r.start == 1 && r.end == 5 && r.startAffinity == 1 && r.endAffinity == 0);
    r = LithOrderedEndpoints(1, 5, 0);
    assert(r.start == 1 && r.end == 5 && r.startAffinity == 1 && r.endAffinity == 0);
    r = LithOrderedEndpoints(3, 3, 0);
    assert(r.start == 3 && r.end == 3 && r.startAffinity == 0);
    r = LithOrderedEndpoints(3, 3, 1);
    assert(r.start == 3 && r.end == 3 && r.startAffinity == 1);
    double frame[] = {100, 30, 60, 20, 6, 4, 100, 45, 12, 5, 2, 1.5, 0};
    LithEditPlacement placement;
    assert(LithEditPlace(frame, &placement));
    assert(placement.width == 50 && placement.height == 30);
    // Scroll clip + transformed local caret minus content offset. Content
    // origin is already included in the offset and must not be added twice.
    assert(frame[0] + placement.centerX + (16 - placement.left - placement.width / 2) * frame[10] - frame[8] == 108);
    assert(frame[1] + placement.centerY + (14 - placement.top - placement.height / 2) * frame[11] - frame[9] == 40);
    frame[10] = 0;
    assert(!LithEditPlace(frame, &placement));
    frame[10] = 1;
    frame[3] = NAN;
    assert(!LithEditPlace(frame, &placement));
    puts("PASS scaled placement with padding and scrolling, invalid frame rejection");
    puts("PASS snapshot validity, stale positions, CJK endpoints and caret affinity");
}
