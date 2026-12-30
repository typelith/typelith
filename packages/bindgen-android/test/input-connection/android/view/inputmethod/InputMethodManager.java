package android.view.inputmethod;

import android.view.View;

public class InputMethodManager {
    public static final int SHOW_IMPLICIT = 1;
    public boolean hideSoftInputFromWindow(Object token, int flags) { return false; }
    public void restartInput(View v) {}
    public boolean showSoftInput(View v, int flags) { return false; }
    public void updateSelection(View v, int a, int b, int c, int d) {}
    public void updateExtractedText(View v, int token, ExtractedText text) {}
    public void updateCursorAnchorInfo(View v, CursorAnchorInfo info) {}
}
