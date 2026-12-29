package lith.lapis;

import android.app.Activity;
import android.view.KeyEvent;
import android.view.KeyboardShortcutGroup;
import android.view.KeyboardShortcutInfo;
import android.view.View;
import android.widget.EditText;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Pure framework Android keyboard shortcut registry for {@code @lapisui/shortcut}:
 * populates Android's Keyboard Shortcuts Helper ({@code Meta+/}, {@link Activity#onProvideKeyboardShortcuts})
 * and synchronously matches immutable entries in {@link Activity#dispatchKeyEvent(KeyEvent)}.
 */
public final class LapisShortcuts {
    private LapisShortcuts() {}

    public interface ShortcutListener {
        void onTriggered();
    }

    private static final int MODIFIER_MASK =
            KeyEvent.META_CTRL_ON | KeyEvent.META_ALT_ON | KeyEvent.META_SHIFT_ON | KeyEvent.META_META_ON;

    private static final class Entry {
        final int id;
        final int keyCode;
        final int metaState;
        final String label;
        final boolean allowInTextInput;
        final ShortcutListener listener;

        Entry(int id, int keyCode, int metaState, String label, boolean allowInTextInput, ShortcutListener listener) {
            this.id = id;
            this.keyCode = keyCode;
            this.metaState = metaState & MODIFIER_MASK;
            this.label = label;
            this.allowInTextInput = allowInTextInput;
            this.listener = listener;
        }
    }

    private static final AtomicInteger nextId = new AtomicInteger(1);
    private static final CopyOnWriteArrayList<Entry> entries = new CopyOnWriteArrayList<>();

    public static int register(int keyCode, int metaState, String label, boolean allowInTextInput, ShortcutListener listener) {
        int id = nextId.getAndIncrement();
        entries.add(new Entry(id, keyCode, metaState, label != null ? label : "", allowInTextInput, listener));
        return id;
    }

    public static void unregister(int id) {
        for (Entry e : entries) {
            if (e.id == id) {
                entries.remove(e);
                return;
            }
        }
    }

    public static int count() {
        return entries.size();
    }

    /** Returns the list of currently exposed shortcut labels (for Keyboard Shortcuts Helper introspection). */
    public static String[] panelLabels() {
        List<KeyboardShortcutGroup> groups = new ArrayList<>();
        provideShortcuts(groups);
        List<String> out = new ArrayList<>();
        for (KeyboardShortcutGroup g : groups) {
            for (KeyboardShortcutInfo info : g.getItems()) {
                CharSequence lbl = info.getLabel();
                out.add((lbl != null ? lbl.toString() : "") + ":" + info.getKeycode() + ":" + info.getModifiers());
            }
        }
        return out.toArray(new String[0]);
    }

    /** The keys whose press a shortcut took: their repeats and release are its too. Main thread. */
    private static final Set<Integer> taken = new HashSet<>();

    static boolean dispatch(Activity activity, KeyEvent event) {
        if (event == null) return false;
        int code = event.getKeyCode();
        if (event.getAction() != KeyEvent.ACTION_DOWN) return taken.remove(code);
        if (event.getRepeatCount() != 0) return taken.contains(code);
        taken.remove(code);
        if (entries.isEmpty()) return false;
        int meta = event.getMetaState() & MODIFIER_MASK;
        boolean inText = false;
        View focused = activity != null ? activity.getCurrentFocus() : null;
        if (focused instanceof EditText || (focused != null && focused.onCheckIsTextEditor())) {
            inText = true;
        }
        for (Entry e : entries) {
            if (e.keyCode == code && e.metaState == meta) {
                if (inText && !e.allowInTextInput) return false;
                taken.add(code);
                e.listener.onTriggered();
                return true;
            }
        }
        return false;
    }

    static void provideShortcuts(List<KeyboardShortcutGroup> data) {
        if (data == null || entries.isEmpty()) return;
        List<KeyboardShortcutInfo> items = new ArrayList<>();
        for (Entry e : entries) {
            items.add(new KeyboardShortcutInfo(e.label, e.keyCode, e.metaState));
        }
        data.add(new KeyboardShortcutGroup("App Shortcuts", items));
    }
}
