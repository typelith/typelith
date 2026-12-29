package lith.lapis;

import android.view.View;

/** The window of the test: one field, handle 1. */
final class LapisSurfaceView extends View {
    private LapisInput monitored;

    long inputHandle() { return 1; }
    LapisInput monitored() { return monitored; }
    void monitored(LapisInput by) { monitored = by; }
    void updateForm() {}
    void commitForm() {}
    void setPendingImeShow(boolean on) {}
    void showImeNow() {}
}
