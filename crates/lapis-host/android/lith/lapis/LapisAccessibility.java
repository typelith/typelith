package lith.lapis;

import android.content.Context;
import android.graphics.Rect;
import android.os.Build;
import android.os.Bundle;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewParent;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityManager;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityNodeProvider;

/**
 * TalkBack's view of a Lapis window: an {@link AccessibilityNodeProvider} over the AccessKit tree
 * the native kernel mirrors (crates/lapis-host/src/android/a11y/). The host {@link LapisSurfaceView} is the tree's
 * root ({@link #HOST_VIEW_ID}); every other node is a virtual view. This class only turns the kernel's compact arrays
 * into {@link AccessibilityNodeInfo} / {@link AccessibilityEvent} objects: the mapping, accessibility focus and touch
 * exploration are native. Its natives are registered by the kernel's {@code JNI_OnLoad} (RegisterNatives, like
 * {@link LapisNative}); R8 must keep the class, its natives and {@link #deliver} unrenamed. UI thread only.
 */
final class LapisAccessibility extends AccessibilityNodeProvider {
    // int[] of nativeNode (model.rs `slot`)
    private static final int VERSION = 0, PARENT = 1, FLAGS = 2, ACTIONS = 3, SCREEN = 4, IN_PARENT = 8, SEL_START = 12,
            SEL_END = 13, INPUT_TYPE = 14, LIVE = 15, GRANULARITIES = 16, RANGE_TYPE = 17, RANGE_MIN = 18, RANGE_MAX = 19,
            RANGE_CURRENT = 20, COLLECTION_ROWS = 21, ITEM_INDEX = 22, CHILD_COUNT = 23, CHILDREN = 24;
    // String[] of nativeNode (model.rs `string`)
    private static final int CLASS = 0, TEXT = 1, DESCRIPTION = 2, HINT = 3, STATE = 4, PANE_TITLE = 5, TOOLTIP = 6,
            STRINGS = 7;
    // flag bits (model.rs `flag`)
    private static final int CHECKABLE = 1, CHECKED = 1 << 1, CLICKABLE = 1 << 2, ENABLED = 1 << 3, FOCUSABLE = 1 << 4,
            FOCUSED = 1 << 5, ACCESSIBILITY_FOCUSED = 1 << 6, SELECTED = 1 << 7, PASSWORD = 1 << 8, EDITABLE = 1 << 9,
            SCROLLABLE = 1 << 10, MULTILINE = 1 << 11, VISIBLE = 1 << 12, HEADING = 1 << 13;
    /** Ints per event in {@link #deliver}: type, id, i0..i3, text, beforeText, className (string indices, -1: none). */
    private static final int EVENT_STRIDE = 9;
    private static final int NO_ID = Integer.MIN_VALUE;

    private final LapisSurfaceView view;
    private final int[] location = new int[2];

    LapisAccessibility(LapisSurfaceView view) {
        this.view = view;
    }

    // ───── queries ─────

    @Override
    public AccessibilityNodeInfo createAccessibilityNodeInfo(int id) {
        view.getLocationOnScreen(location);
        String[] s = new String[STRINGS];
        int[] n = nativeNode(view.inputHandle(), id, location[0], location[1], s);
        if (id == HOST_VIEW_ID) {
            // the View's own info (bounds, class, focus actions), with the tree's top-level nodes as its children
            AccessibilityNodeInfo info = AccessibilityNodeInfo.obtain(view);
            view.onInitializeAccessibilityNodeInfo(info);
            if (valid(n)) {
                for (int i = 0; i < n[CHILD_COUNT] && CHILDREN + i < n.length; i++) info.addChild(view, n[CHILDREN + i]);
            }
            return info;
        }
        if (!valid(n)) return null;
        AccessibilityNodeInfo info = AccessibilityNodeInfo.obtain(view, id);
        info.setPackageName(view.getContext().getPackageName());
        if (n[PARENT] == HOST_VIEW_ID) info.setParent(view);
        else info.setParent(view, n[PARENT]);
        fill(info, n, s);
        return info;
    }

    private static boolean valid(int[] n) {
        return n != null && n.length >= CHILDREN && n[VERSION] == 1;
    }

    @SuppressWarnings("deprecation") // setBoundsInParent / addAction(int): still read by TalkBack on API 29+
    private void fill(AccessibilityNodeInfo info, int[] n, String[] s) {
        int f = n[FLAGS];
        info.setBoundsInScreen(new Rect(n[SCREEN], n[SCREEN + 1], n[SCREEN + 2], n[SCREEN + 3]));
        info.setBoundsInParent(new Rect(n[IN_PARENT], n[IN_PARENT + 1], n[IN_PARENT + 2], n[IN_PARENT + 3]));
        info.setVisibleToUser((f & VISIBLE) != 0);
        info.setClassName(s[CLASS]);
        info.setCheckable((f & CHECKABLE) != 0);
        info.setChecked((f & CHECKED) != 0);
        info.setClickable((f & CLICKABLE) != 0);
        info.setEnabled((f & ENABLED) != 0);
        info.setFocusable((f & FOCUSABLE) != 0);
        info.setFocused((f & FOCUSED) != 0);
        info.setAccessibilityFocused((f & ACCESSIBILITY_FOCUSED) != 0);
        info.setSelected((f & SELECTED) != 0);
        info.setPassword((f & PASSWORD) != 0);
        info.setEditable((f & EDITABLE) != 0);
        info.setScrollable((f & SCROLLABLE) != 0);
        info.setMultiLine((f & MULTILINE) != 0);
        info.setHeading((f & HEADING) != 0);
        int actions = n[ACTIONS];
        for (int bit = 1; bit != 0; bit <<= 1) {
            if ((actions & bit) != 0) info.addAction(bit);
        }
        info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SHOW_ON_SCREEN);
        info.setMovementGranularities(n[GRANULARITIES]);
        if (n[SEL_START] >= 0) info.setTextSelection(n[SEL_START], n[SEL_END]);
        info.setInputType(n[INPUT_TYPE]);
        info.setLiveRegion(n[LIVE]);
        if (n[RANGE_TYPE] >= 0) {
            info.setRangeInfo(AccessibilityNodeInfo.RangeInfo.obtain(n[RANGE_TYPE], Float.intBitsToFloat(n[RANGE_MIN]),
                    Float.intBitsToFloat(n[RANGE_MAX]), Float.intBitsToFloat(n[RANGE_CURRENT])));
        }
        if (n[COLLECTION_ROWS] >= 0) {
            info.setCollectionInfo(AccessibilityNodeInfo.CollectionInfo.obtain(n[COLLECTION_ROWS], 1, false));
        }
        if (n[ITEM_INDEX] >= 0) {
            info.setCollectionItemInfo(AccessibilityNodeInfo.CollectionItemInfo.obtain(n[ITEM_INDEX], 1, 0, 1, false,
                    (f & SELECTED) != 0));
        }
        info.setText(s[TEXT]);
        info.setContentDescription(s[DESCRIPTION]);
        info.setHintText(s[HINT]);
        if (Build.VERSION.SDK_INT >= 30) info.setStateDescription(s[STATE]);
        info.setPaneTitle(s[PANE_TITLE]);
        info.setTooltipText(s[TOOLTIP]);
        for (int i = 0; i < n[CHILD_COUNT] && CHILDREN + i < n.length; i++) info.addChild(view, n[CHILDREN + i]);
    }

    @Override
    public AccessibilityNodeInfo findFocus(int focus) {
        int id = nativeFindFocus(view.inputHandle(), focus);
        return id == NO_ID ? null : createAccessibilityNodeInfo(id);
    }

    // ───── actions ─────

    @Override
    public boolean performAction(int id, int action, Bundle args) {
        // the host View's own actions (View.performAccessibilityAction never consults the provider: no recursion)
        if (id == HOST_VIEW_ID) return view.performAccessibilityAction(action, args);
        int a0 = -1, a1 = -1;
        String text = null;
        switch (action) {
            case AccessibilityNodeInfo.ACTION_SET_SELECTION:
                if (args != null) {
                    a0 = args.getInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, -1);
                    a1 = args.getInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, -1);
                }
                break;
            case AccessibilityNodeInfo.ACTION_NEXT_AT_MOVEMENT_GRANULARITY:
            case AccessibilityNodeInfo.ACTION_PREVIOUS_AT_MOVEMENT_GRANULARITY:
                a0 = args != null ? args.getInt(AccessibilityNodeInfo.ACTION_ARGUMENT_MOVEMENT_GRANULARITY_INT, 0) : 0;
                a1 = args != null && args.getBoolean(AccessibilityNodeInfo.ACTION_ARGUMENT_EXTEND_SELECTION_BOOLEAN, false) ? 1 : 0;
                break;
            case AccessibilityNodeInfo.ACTION_SET_TEXT:
                CharSequence cs = args != null ? args.getCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE) : null;
                text = cs != null ? cs.toString() : "";
                break;
            default:
                break;
        }
        return nativePerform(view.inputHandle(), id, action, a0, a1, text);
    }

    /** Touch exploration (LapisSurfaceView.dispatchHoverEvent): true when a virtual node is under the finger. */
    boolean hover(MotionEvent e) {
        AccessibilityManager am = (AccessibilityManager) view.getContext().getSystemService(Context.ACCESSIBILITY_SERVICE);
        if (am == null || !am.isEnabled() || !am.isTouchExplorationEnabled()) return false;
        int a = e.getActionMasked();
        if (a != MotionEvent.ACTION_HOVER_MOVE && a != MotionEvent.ACTION_HOVER_ENTER && a != MotionEvent.ACTION_HOVER_EXIT) return false;
        return nativeHover(view.inputHandle(), a, e.getX(), e.getY());
    }

    // ───── events ─────

    /** From the kernel on the UI thread: events as {@link #EVENT_STRIDE} ints each, their strings in {@code text}. */
    static void deliver(View view, int[] events, String[] text) {
        LapisAccessibility p = ((LapisSurfaceView)view).provider();
        if (p != null) p.send(events, text);
    }

    private static String str(String[] text, int k) {
        return k >= 0 && k < text.length ? text[k] : null;
    }

    @SuppressWarnings("deprecation") // AccessibilityEvent.obtain(int): `new AccessibilityEvent(int)` needs API 30
    private void send(int[] ev, String[] text) {
        AccessibilityManager am = (AccessibilityManager) view.getContext().getSystemService(Context.ACCESSIBILITY_SERVICE);
        ViewParent parent = view.getParent();
        if (am == null || !am.isEnabled() || parent == null) return;
        for (int o = 0; o + EVENT_STRIDE <= ev.length; o += EVENT_STRIDE) {
            int type = ev[o];
            AccessibilityEvent e = AccessibilityEvent.obtain(type);
            e.setPackageName(view.getContext().getPackageName());
            e.setSource(view, ev[o + 1]);
            e.setEnabled(true);
            String cls = str(text, ev[o + 8]);
            if (cls != null) e.setClassName(cls);
            String t = str(text, ev[o + 6]);
            switch (type) {
                case AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED:
                    e.setContentChangeTypes(ev[o + 2]);
                    break;
                case AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED:
                    e.setFromIndex(ev[o + 2]);
                    e.setAddedCount(ev[o + 3]);
                    e.setRemovedCount(ev[o + 4]);
                    e.setBeforeText(str(text, ev[o + 7]));
                    break;
                case AccessibilityEvent.TYPE_VIEW_TEXT_SELECTION_CHANGED:
                    e.setFromIndex(ev[o + 2]);
                    e.setToIndex(ev[o + 3]);
                    e.setItemCount(ev[o + 4]);
                    break;
                case AccessibilityEvent.TYPE_VIEW_TEXT_TRAVERSED_AT_MOVEMENT_GRANULARITY:
                    e.setFromIndex(ev[o + 2]);
                    e.setToIndex(ev[o + 3]);
                    e.setMovementGranularity(ev[o + 4]);
                    e.setAction(ev[o + 5]);
                    break;
                default:
                    break;
            }
            if (t != null) e.getText().add(t);
            parent.requestSendAccessibilityEvent(view, e);
        }
    }

    private static native int[] nativeNode(long ptr, int id, int originX, int originY, String[] strings);

    private static native int nativeFindFocus(long ptr, int focus);

    private static native boolean nativePerform(long ptr, int id, int action, int arg0, int arg1, String text);

    private static native boolean nativeHover(long ptr, int action, float x, float y);
}
