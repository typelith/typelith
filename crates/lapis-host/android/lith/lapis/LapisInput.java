package lith.lapis;

import android.graphics.Matrix;
import android.os.Build;
import android.text.TextUtils;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.inputmethod.BaseInputConnection;
import android.view.inputmethod.CursorAnchorInfo;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.ExtractedText;
import android.view.inputmethod.ExtractedTextRequest;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputMethodManager;

/**
 * The soft keyboard's view of a Lapis window: an {@link InputConnection} over the session's
 * text input, which the native kernel answers from the UI thread's copy of the edit core (crates/lapis-host/src/
 * android/ime/). Every edit and query is one native call; this class only adapts the framework's types. The kernel
 * calls {@link #update} on the main Looper when the focused field, its selection, composition or geometry changed.
 * Natives are registered by the kernel's {@code JNI_OnLoad} (RegisterNatives, like {@link LapisNative}); R8 must
 * keep the class, its natives and {@link #update} unrenamed. UI thread only.
 */
final class LapisInput extends BaseInputConnection {
    // int[] of nativeEditor (model.rs `wire`)
    private static final int INPUT_TYPE = 0, IME_OPTIONS = 1, SEL_START = 2, SEL_END = 3, EDITOR_LEN = 4;
    // int[] state of update: ops, selection, composing region
    private static final int OPS = 0, STATE_SEL_START = 1, STATE_SEL_END = 2, COMP_START = 3, COMP_END = 4;
    private static final int HIDE = 1, RESTART = 2, SHOW = 4, SELECTION = 8, ANCHOR = 16;
    // float[] anchor of update (window points)
    private static final int MARKER_X = 0, MARKER_TOP = 1, MARKER_BASELINE = 2, MARKER_BOTTOM = 3, MARKER_FLAGS = 4,
            BOUNDS_COUNT = 5, BOUNDS = 6;
    // int[] of nativeExtracted
    private static final int X_START = 0, X_SEL_START = 1, X_SEL_END = 2, X_FLAGS = 3, EXTRACTED_LEN = 4;
    // nativeText / nativeBatch
    private static final int BEFORE = 0, AFTER = 1, SELECTED = 2;
    private static final int BATCH_BEGIN = 1, BATCH_END = -1;
    // nativeCommand: text_edit::COMMANDS
    private static final int COPY = 0, CUT = 1, PASTE = 2, SELECT_ALL = 3, UNDO = 4, REDO = 5;

    private final LapisSurfaceView view;
    private boolean closed;
    /** The batches this connection has open: the kernel counts those of the window. */
    private int batches;
    private int monitorToken, monitorFlags, monitorMaxChars;

    void clearMonitor() {
        monitorToken = monitorFlags = monitorMaxChars = 0;
    }

    /**
     * A connection is good until the framework closes it. The one that was made last need not be the one in use: a change
     * of the keyboard makes one more, which the framework drops without a word (Android 15).
     */
    private long handle() {
        return closed ? 0 : view.inputHandle();
    }

    /** {@link View#onCheckIsTextEditor}: a field of the window has an editable session. */
    static boolean editing(long ptr) {
        return nativeEditor(ptr, null);
    }

    /** {@link View#onCreateInputConnection}: the focused field's connection, or null (no text editor). */
    static LapisInput create(LapisSurfaceView v, EditorInfo info) {
        int[] e = new int[EDITOR_LEN];
        if (!nativeEditor(v.inputHandle(), e)) {
            info.inputType = 0; // TYPE_NULL
            return null;
        }
        info.inputType = e[INPUT_TYPE];
        info.imeOptions = e[IME_OPTIONS];
        info.initialSelStart = e[SEL_START];
        info.initialSelEnd = e[SEL_END];
        return new LapisInput(v);
    }

    private LapisInput(LapisSurfaceView v) {
        super(v, true);
        view = v;
    }

    // ───── edits ─────

    @Override
    public boolean beginBatchEdit() {
        long ptr = handle();
        if (ptr != 0) batches++;
        return nativeBatch(ptr, BATCH_BEGIN);
    }

    @Override
    public boolean endBatchEdit() {
        if (batches == 0) return false;
        batches--;
        return nativeBatch(handle(), BATCH_END);
    }

    @Override
    public void closeConnection() {
        if (closed) return;
        clearMonitor();
        super.closeConnection(); // finishes the composition through finishComposingText
        while (batches > 0) endBatchEdit(); // a keyboard that is taken away leaves them open
        closed = true;
    }

    @Override
    public boolean setComposingText(CharSequence text, int newCursorPosition) {
        return nativeCompose(handle(), text == null ? "" : text.toString(), newCursorPosition, false);
    }

    @Override
    public boolean commitText(CharSequence text, int newCursorPosition) {
        return nativeCompose(handle(), text == null ? "" : text.toString(), newCursorPosition, true);
    }

    @Override
    public boolean setComposingRegion(int start, int end) {
        return nativeRegion(handle(), start, end);
    }

    @Override
    public boolean finishComposingText() {
        return nativeFinish(handle());
    }

    @Override
    public boolean deleteSurroundingText(int beforeLength, int afterLength) {
        return nativeDelete(handle(), beforeLength, afterLength, false);
    }

    @Override
    public boolean deleteSurroundingTextInCodePoints(int beforeLength, int afterLength) {
        return nativeDelete(handle(), beforeLength, afterLength, true);
    }

    @Override
    public boolean setSelection(int start, int end) {
        return nativeSelect(handle(), start, end);
    }

    @Override
    public boolean performEditorAction(int actionCode) {
        boolean handled = nativeAction(handle(), actionCode);
        if (handled && (actionCode == EditorInfo.IME_ACTION_DONE || actionCode == EditorInfo.IME_ACTION_GO
                || actionCode == EditorInfo.IME_ACTION_SEND)) view.commitForm();
        return handled;
    }

    @Override
    public boolean performContextMenuAction(int id) {
        int op;
        if (id == android.R.id.copy) op = COPY;
        else if (id == android.R.id.cut) op = CUT;
        else if (id == android.R.id.paste) op = PASTE;
        else if (id == android.R.id.selectAll) op = SELECT_ALL;
        else if (id == android.R.id.undo) op = UNDO;
        else if (id == android.R.id.redo) op = REDO;
        else return false;
        return nativeCommand(handle(), op);
    }

    /** Keys the IME sends (Backspace without text before the cursor, Enter, arrows) take the kernel's key route. */
    @Override
    public boolean sendKeyEvent(KeyEvent e) {
        LapisNative.key(handle(), e);
        return true;
    }

    @Override
    public boolean requestCursorUpdates(int cursorUpdateMode) {
        return nativeCursorUpdates(handle(), cursorUpdateMode);
    }

    // ───── queries ─────

    @Override
    public CharSequence getTextBeforeCursor(int length, int flags) {
        return nativeText(handle(), BEFORE, length);
    }

    @Override
    public CharSequence getTextAfterCursor(int length, int flags) {
        return nativeText(handle(), AFTER, length);
    }

    @Override
    public CharSequence getSelectedText(int flags) {
        return nativeText(handle(), SELECTED, 0);
    }

    @Override
    public int getCursorCapsMode(int reqModes) {
        String before = nativeText(handle(), BEFORE, 64);
        return before == null ? 0 : TextUtils.getCapsMode(before, before.length(), reqModes);
    }

    @Override
    public ExtractedText getExtractedText(ExtractedTextRequest request, int flags) {
        int max = request == null ? 0 : request.hintMaxChars;
        ExtractedText result = extract(max);
        if (request != null && result != null && (flags & GET_EXTRACTED_TEXT_MONITOR) != 0) {
            view.monitored(this);
            monitorToken = request.token;
            monitorFlags = flags;
            monitorMaxChars = max;
        }
        return result;
    }

    private ExtractedText extract(int max) {
        int[] o = new int[EXTRACTED_LEN];
        String t = nativeExtracted(handle(), o, max);
        if (t == null) return null;
        ExtractedText x = new ExtractedText();
        x.text = t;
        x.startOffset = o[X_START];
        x.selectionStart = o[X_SEL_START];
        x.selectionEnd = o[X_SEL_END];
        x.flags = o[X_FLAGS];
        x.partialStartOffset = -1;
        x.partialEndOffset = -1;
        return x;
    }

    // ───── kernel → input method (main Looper) ─────



    /** What changed: hide / restart / show the input, then the selection and the cursor anchor (window points). */
    static void update(View owner, int[] s, float[] a, String composing) {
        LapisSurfaceView v = (LapisSurfaceView) owner;
        if (v == null || s == null || s.length <= COMP_END) return;
        v.updateForm();
        int ops = s[OPS];
        LapisInput input = v.monitored();
        if (input != null && (ops & (HIDE | RESTART)) != 0) input.clearMonitor();
        InputMethodManager imm = v.getContext().getSystemService(InputMethodManager.class);
        if (imm == null) return;
        if ((ops & HIDE) != 0) {
            v.setPendingImeShow(false);
            if (Build.VERSION.SDK_INT >= 30) {
                WindowInsetsController c = v.getWindowInsetsController();
                if (c != null) c.hide(WindowInsets.Type.ime());
            }
            imm.hideSoftInputFromWindow(v.getWindowToken(), 0);
        }
        if ((ops & SHOW) != 0) {
            v.setFocusable(true);
            v.setFocusableInTouchMode(true);
            v.requestFocus();
        }
        if ((ops & RESTART) != 0) imm.restartInput(v);
        if ((ops & SHOW) != 0) {
            if (v.hasWindowFocus()) {
                v.setPendingImeShow(false);
                v.showImeNow();
            } else {
                v.setPendingImeShow(true);
            }
        }
        if ((ops & SELECTION) != 0) imm.updateSelection(v, s[STATE_SEL_START], s[STATE_SEL_END], s[COMP_START], s[COMP_END]);
        if ((ops & SELECTION) != 0 && input != null && (input.monitorFlags & GET_EXTRACTED_TEXT_MONITOR) != 0) {
            ExtractedText text = input.extract(input.monitorMaxChars);
            if (text != null) imm.updateExtractedText(v, input.monitorToken, text);
            else input.clearMonitor();
        }
        if ((ops & ANCHOR) != 0 && a != null && a.length >= BOUNDS) imm.updateCursorAnchorInfo(v, anchor(v, s, a, composing));
    }

    private static CursorAnchorInfo anchor(View v, int[] s, float[] a, String composing) {
        CursorAnchorInfo.Builder b = new CursorAnchorInfo.Builder();
        b.setSelectionRange(s[STATE_SEL_START], s[STATE_SEL_END]);
        if (s[COMP_START] >= 0 && composing != null) b.setComposingText(s[COMP_START], composing);
        b.setInsertionMarkerLocation(a[MARKER_X], a[MARKER_TOP], a[MARKER_BASELINE], a[MARKER_BOTTOM], (int) a[MARKER_FLAGS]);
        int n = (int) a[BOUNDS_COUNT];
        for (int i = 0; i < n && BOUNDS + 4 * i + 3 < a.length; i++) {
            int o = BOUNDS + 4 * i;
            b.addCharacterBounds(s[COMP_START] + i, a[o], a[o + 1], a[o + 2], a[o + 3], CursorAnchorInfo.FLAG_HAS_VISIBLE_REGION);
        }
        // window points → screen pixels
        float d = v.getResources().getDisplayMetrics().density;
        int[] location = new int[2];
        v.getLocationOnScreen(location);
        Matrix m = new Matrix();
        m.setScale(d, d);
        m.postTranslate(location[0], location[1]);
        b.setMatrix(m);
        return b.build();
    }

    // ───── natives (crates/lapis-host/src/android/ime/mod.rs) ─────

    static native int[] nativeFields(long ptr);
    static native int[] nativeDescribe(long ptr, int id, String[] strings);
    static native boolean nativeFill(long ptr, int id, String text);
    private static native boolean nativeEditor(long ptr, int[] out);

    private static native boolean nativeCompose(long ptr, String text, int newCursorPosition, boolean commit);

    private static native boolean nativeRegion(long ptr, int start, int end);

    private static native boolean nativeFinish(long ptr);

    private static native boolean nativeDelete(long ptr, int before, int after, boolean codePoints);

    private static native boolean nativeSelect(long ptr, int start, int end);

    private static native String nativeText(long ptr, int which, int n);

    private static native String nativeExtracted(long ptr, int[] out, int maxChars);

    private static native boolean nativeAction(long ptr, int actionCode);

    private static native boolean nativeCommand(long ptr, int op);

    private static native boolean nativeBatch(long ptr, int op);

    private static native boolean nativeCursorUpdates(long ptr, int mode);
}
