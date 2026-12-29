package android.view.inputmethod;

import android.view.KeyEvent;

public interface InputConnection {
    int GET_EXTRACTED_TEXT_MONITOR = 1;
    boolean beginBatchEdit();
    boolean endBatchEdit();
    void closeConnection();
    boolean setComposingText(CharSequence text, int cursor);
    boolean commitText(CharSequence text, int cursor);
    boolean setComposingRegion(int start, int end);
    boolean finishComposingText();
    boolean deleteSurroundingText(int before, int after);
    boolean deleteSurroundingTextInCodePoints(int before, int after);
    boolean setSelection(int start, int end);
    boolean performEditorAction(int action);
    boolean performContextMenuAction(int id);
    boolean sendKeyEvent(KeyEvent e);
    boolean requestCursorUpdates(int mode);
    CharSequence getTextBeforeCursor(int n, int flags);
    CharSequence getTextAfterCursor(int n, int flags);
    CharSequence getSelectedText(int flags);
    int getCursorCapsMode(int modes);
    ExtractedText getExtractedText(ExtractedTextRequest request, int flags);
}
