package lith.lapis;

import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Insets;
import android.graphics.Rect;
import android.util.SparseArray;
import android.view.ViewStructure;
import android.view.autofill.AutofillManager;
import android.view.autofill.AutofillValue;
import android.os.Build;
import android.provider.Settings;
import android.hardware.input.InputManager;
import android.view.InputDevice;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.DisplayCutout;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.WindowInsets;
import android.view.WindowInsetsAnimation;
import android.view.WindowInsetsController;
import android.view.accessibility.AccessibilityNodeProvider;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputMethodManager;
import java.util.List;

/**
 * The one surface of a Lapis app. It forwards what the NDK cannot deliver: the surface
 * lifecycle (SurfaceHolder.Callback), MotionEvent / KeyEvent, WindowInsets and the IME's
 * WindowInsetsAnimation. Rendering, vsync (AChoreographer on the render worker) and fonts
 * (AFontMatcher) never pass through Java.
 *
 * <p>{@link #getAccessibilityNodeProvider} is TalkBack over the kernel's AccessKit mirror
 * ({@link LapisAccessibility}), with touch exploration through {@link #dispatchHoverEvent}.
 * {@link #onCreateInputConnection} is the soft keyboard over the main-thread EditCore copy
 * ({@link LapisInput}): composing text, batch edits, the cursor anchor; virtual Autofill children share the accessibility ids.
 */
final class LapisSurfaceView extends SurfaceView implements SurfaceHolder.Callback, InputManager.InputDeviceListener {
    private final float[] motion = new float[LapisNative.MAX_POINTERS * LapisNative.STRIDE];
    private final float[] metrics = new float[15];
    private final int[] safe = new int[4];
    private int imeBottom;
    private int pendingImeBottom;
    private int imeAnimating;
    private boolean pendingImeShow;
    private LapisAccessibility a11y;
    /** The connection whose keyboard follows the text ({@link LapisInput#getExtractedText}). */
    private LapisInput monitored;
    private long nativeSurfacePtr;

    LapisAccessibility provider() { return a11y; }

    long inputHandle() {
        return android.os.Looper.myLooper() == android.os.Looper.getMainLooper() ? nativeSurfacePtr : 0;
    }

    LapisSurfaceView(Context context) {
        super(context);
        getHolder().addCallback(this);
        setImportantForAutofill(IMPORTANT_FOR_AUTOFILL_YES);
        setFocusable(true);
        setFocusableInTouchMode(true);
        if (Build.VERSION.SDK_INT >= 30) {
            setWindowInsetsAnimationCallback(new ImeAnimation());
        }
    }

    // Per-view state. Secure fields never return text from nativeDescribe.
    private int entered;
    private SparseArray<String> lastValues = new SparseArray<>();

    // lapis_edit::ios::content_type. AndroidX hints are plain strings.
    private static final String[] HINTS = {null, "username", "password", "newPassword", "smsOTPCode",
            "emailAddress", "phone", "personName", null, "postalCode", "postalAddress", "creditCardNumber",
            "personGivenName", "personFamilyName", "addressLocality", "addressCountry"};

    @Override public void onProvideAutofillVirtualStructure(ViewStructure structure, int flags) {
        long ptr = inputHandle();
        int[] ids = LapisInput.nativeFields(ptr);
        if (ids == null) return;
        for (int id : ids) {
            String[] strings = new String[2];
            int[] f = LapisInput.nativeDescribe(ptr, id, strings);
            if (f == null) continue;
            ViewStructure child = structure.newChild(structure.addChildCount(1));
            child.setAutofillId(getAutofillId(), id);
            child.setId(id, null, null, null);
            child.setClassName("android.widget.EditText");
            child.setAutofillType(AUTOFILL_TYPE_TEXT);
            child.setDataIsSensitive(true);
            child.setDimens(f[0], f[1], 0, 0, f[2] - f[0], f[3] - f[1]);
            child.setInputType(f[4]);
            child.setFocusable(true);
            child.setFocused(f[6] != 0);
            if (f[5] > 0 && f[5] < HINTS.length && HINTS[f[5]] != null)
                child.setAutofillHints(new String[]{HINTS[f[5]]});
            if (strings[1] != null) child.setHint(strings[1]);
            if (strings[0] != null) child.setAutofillValue(AutofillValue.forText(strings[0]));
        }
    }

    @Override public void autofill(SparseArray<AutofillValue> values) {
        for (int n = 0; n < values.size(); n++) {
            AutofillValue value = values.valueAt(n);
            if (value != null && value.isText())
                LapisInput.nativeFill(inputHandle(), values.keyAt(n), value.getTextValue().toString());
        }
    }

    void updateForm() {
        AutofillManager manager = getContext().getSystemService(AutofillManager.class);
        if (manager == null || !manager.isEnabled()) return;
        long ptr = inputHandle();
        int[] ids = LapisInput.nativeFields(ptr);
        if (ids == null) return;
        SparseArray<String> next = new SparseArray<>();
        int focus = 0;
        Rect bounds = null;
        for (int id : ids) {
            String[] strings = new String[2];
            int[] f = LapisInput.nativeDescribe(ptr, id, strings);
            if (f == null) continue;
            if (f[6] != 0) {
                focus = id;
                bounds = new Rect(f[0], f[1], f[2], f[3]);
            }
            next.put(id, strings[0]);
        }
        if (entered != focus) {
            if (entered != 0) manager.notifyViewExited(this, entered);
            entered = focus;
            if (bounds != null) {
                int[] origin = new int[2];
                getLocationOnScreen(origin);
                bounds.offset(origin[0], origin[1]);
                manager.notifyViewEntered(this, focus, bounds);
            }
        }
        for (int n = 0; n < next.size(); n++) {
            String old = lastValues.get(next.keyAt(n));
            String value = next.valueAt(n);
            if (lastValues.indexOfKey(next.keyAt(n)) >= 0 && !java.util.Objects.equals(old, value))
                manager.notifyValueChanged(this, next.keyAt(n), value == null ? null : AutofillValue.forText(value));
        }
        lastValues = next;
    }

    private void leaveForm() {
        AutofillManager manager = getContext().getSystemService(AutofillManager.class);
        if (manager != null && entered != 0) manager.notifyViewExited(this, entered);
        entered = 0;
        lastValues.clear();
    }

    void commitForm() {
        AutofillManager manager = getContext().getSystemService(AutofillManager.class);
        if (manager != null && entered != 0) manager.commit();
        entered = 0;
    }

    // ───── surface lifecycle ─────

    @Override
    public void surfaceCreated(SurfaceHolder holder) {
        nativeSurfacePtr = LapisNative.nativeSurfaceCreated(holder.getSurface(), this);
    }

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        LapisNative.nativeSurfaceChanged(holder.getSurface(), format, width, height);
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        long ptr = nativeSurfacePtr;
        leaveForm();
        pendingImeShow = false;
        nativeSurfacePtr = 0;
        if (monitored != null) monitored.clearMonitor();
        monitored = null;
        LapisNative.nativeSurfaceDestroyed(ptr);
    }

    @Override
    protected void onSizeChanged(int w, int h, int oldw, int oldh) {
        super.onSizeChanged(w, h, oldw, oldh);
        sendMetrics();
    }

    private boolean mouse;

    @Override protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        getContext().getSystemService(InputManager.class).registerInputDeviceListener(this, null);
        refreshPointer();
        requestApplyInsets();
    }
    @Override protected void onDetachedFromWindow() {
        imeAnimating = 0;
        getContext().getSystemService(InputManager.class).unregisterInputDeviceListener(this);
        super.onDetachedFromWindow();
    }
    @Override public void onInputDeviceAdded(int id) { refreshPointer(); }
    @Override public void onInputDeviceChanged(int id) { refreshPointer(); }
    @Override public void onInputDeviceRemoved(int id) { refreshPointer(); }

    private void refreshPointer() {
        boolean found = false;
        for (int id : InputDevice.getDeviceIds()) {
            InputDevice device = InputDevice.getDevice(id);
            if (device != null && !device.isVirtual() &&
                    (device.supportsSource(InputDevice.SOURCE_MOUSE) || device.supportsSource(InputDevice.SOURCE_TOUCHPAD))) {
                found = true;
                break;
            }
        }
        if (mouse != found) {
            mouse = found;
            sendMetrics();
        }
    }

    // ───── metrics ─────

    /** [width, height, density, refreshHz, safeTop, safeRight, safeBottom, safeLeft, imeBottom, fontScale, dark, highContrast, reduceMotion, rotation]. */
    void sendMetrics() {
        if (getWidth() <= 0 || getHeight() <= 0) return;
        Configuration c = getResources().getConfiguration();
        DisplayMetrics dm = getResources().getDisplayMetrics();
        Display d = getDisplay();
        float animator = Settings.Global.getFloat(getContext().getContentResolver(), Settings.Global.ANIMATOR_DURATION_SCALE, 1f);
        metrics[0] = getWidth();
        metrics[1] = getHeight();
        metrics[2] = dm.density;
        metrics[3] = d != null ? d.getRefreshRate() : 60f;
        metrics[4] = safe[0];
        metrics[5] = safe[1];
        metrics[6] = safe[2];
        metrics[7] = safe[3];
        metrics[8] = imeBottom;
        metrics[9] = c.fontScale;
        metrics[10] = (c.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES ? 1 : 0;
        metrics[11] = 0; // high-contrast text has no public API
        metrics[12] = animator == 0f ? 1 : 0;
        metrics[13] = d != null ? d.getRotation() : 0;
        metrics[14] = mouse ? 1 : 0;
        LapisNative.nativeMetrics(metrics);
    }

    void sendLocale() {
        LapisNative.nativeLocale(getResources().getConfiguration().getLocales().toLanguageTags());
    }

    @Override
    public WindowInsets onApplyWindowInsets(WindowInsets in) {
        int top, right, bottom, left, nextIme;
        if (Build.VERSION.SDK_INT >= 30) {
            Insets s = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            top = s.top; right = s.right; bottom = s.bottom; left = s.left;
            nextIme = in.getInsets(WindowInsets.Type.ime()).bottom;
        } else {
            // The stable insets do not reach a view on API 29, only the window.
            WindowInsets root = getRootWindowInsets();
            int stable = (root != null ? root : in).getStableInsetBottom();
            top = in.getSystemWindowInsetTop(); right = in.getSystemWindowInsetRight();
            bottom = stable; left = in.getSystemWindowInsetLeft();
            DisplayCutout cut = in.getDisplayCutout();
            if (cut != null) {
                top = Math.max(top, cut.getSafeInsetTop()); right = Math.max(right, cut.getSafeInsetRight());
                bottom = Math.max(bottom, cut.getSafeInsetBottom()); left = Math.max(left, cut.getSafeInsetLeft());
            }
            // API 29 has no ime() type: a system-window bottom past the safe bar is the IME (from the bottom edge).
            int sysBottom = in.getSystemWindowInsetBottom();
            nextIme = sysBottom > bottom ? sysBottom : 0;
        }
        safe[0] = top; safe[1] = right; safe[2] = bottom; safe[3] = left;
        pendingImeBottom = nextIme;
        if (imeAnimating == 0) {
            imeBottom = nextIme;
            sendMetrics();
            LapisNative.nativeImeInset(imeBottom);
        } else {
            sendMetrics();
        }
        return in;
    }

    /** Per-frame IME height while the keyboard slides (API 30+). */
    @android.annotation.TargetApi(30)
    private final class ImeAnimation extends WindowInsetsAnimation.Callback {
        ImeAnimation() {
            super(DISPATCH_MODE_CONTINUE_ON_SUBTREE);
        }

        @Override
        public void onPrepare(WindowInsetsAnimation animation) {
            if ((animation.getTypeMask() & WindowInsets.Type.ime()) != 0) {
                imeAnimating++;
            }
        }

        @Override
        public WindowInsets onProgress(WindowInsets in, List<WindowInsetsAnimation> running) {
            for (WindowInsetsAnimation a : running) {
                if ((a.getTypeMask() & WindowInsets.Type.ime()) != 0) {
                    imeBottom = in.getInsets(WindowInsets.Type.ime()).bottom;
                    LapisNative.nativeImeInset(imeBottom);
                    break;
                }
            }
            return in;
        }

        @Override
        public void onEnd(WindowInsetsAnimation animation) {
            if ((animation.getTypeMask() & WindowInsets.Type.ime()) != 0) {
                imeAnimating = Math.max(0, imeAnimating - 1);
                if (imeAnimating == 0) {
                    WindowInsets root = getRootWindowInsets();
                    imeBottom = root != null ? root.getInsets(WindowInsets.Type.ime()).bottom : pendingImeBottom;
                    sendMetrics();
                    LapisNative.nativeImeInset(imeBottom);
                }
            }
        }
    }

    // ───── input ─────

    private static long nanos(MotionEvent e, int history) {
        if (Build.VERSION.SDK_INT >= 34) {
            return history < 0 ? e.getEventTimeNanos() : e.getHistoricalEventTimeNanos(history);
        }
        return (history < 0 ? e.getEventTime() : e.getHistoricalEventTime(history)) * 1_000_000L;
    }

    /** One sample (history < 0: the current one) of every pointer. */
    private void send(MotionEvent e, int action, int index, int history) {
        int n = Math.min(e.getPointerCount(), LapisNative.MAX_POINTERS);
        for (int i = 0; i < n; i++) {
            int o = i * LapisNative.STRIDE;
            boolean now = history < 0;
            motion[o] = e.getPointerId(i);
            motion[o + 1] = now ? e.getX(i) : e.getHistoricalX(i, history);
            motion[o + 2] = now ? e.getY(i) : e.getHistoricalY(i, history);
            motion[o + 3] = now ? e.getPressure(i) : e.getHistoricalPressure(i, history);
            motion[o + 4] = now ? e.getTouchMajor(i) : e.getHistoricalTouchMajor(i, history);
        }
        int tool = e.getToolType(Math.min(Math.max(index, 0), e.getPointerCount() - 1));
        // A touchpad's pointer is a finger that moves the mouse cursor. Its two-finger swipes and pinches (API 34) come as touches.
        if (tool == MotionEvent.TOOL_TYPE_FINGER && e.isFromSource(InputDevice.SOURCE_MOUSE)
                && e.getClassification() <= MotionEvent.CLASSIFICATION_DEEP_PRESS) tool = MotionEvent.TOOL_TYPE_MOUSE;
        LapisNative.nativeMotion(nanos(e, history), action, index, tool, e.getButtonState(), e.getMetaState(), n, motion);
    }

    private void forward(MotionEvent e) {
        int action = e.getActionMasked();
        if (action == MotionEvent.ACTION_MOVE || action == MotionEvent.ACTION_HOVER_MOVE) {
            for (int h = 0; h < e.getHistorySize(); h++) send(e, action, 0, h);
        }
        send(e, action, e.getActionIndex(), -1);
    }

    @Override
    public boolean onTouchEvent(MotionEvent e) {
        forward(e);
        return true;
    }

    @Override
    public boolean onGenericMotionEvent(MotionEvent e) {
        if (e.getActionMasked() == MotionEvent.ACTION_SCROLL) {
            LapisNative.nativeScroll(e.getX(), e.getY(), e.getAxisValue(MotionEvent.AXIS_HSCROLL),
                    e.getAxisValue(MotionEvent.AXIS_VSCROLL), e.getMetaState());
            return true;
        }
        if (e.isFromSource(android.view.InputDevice.SOURCE_CLASS_POINTER)) {
            forward(e);
            return true;
        }
        return super.onGenericMotionEvent(e);
    }

    private boolean key(KeyEvent e) {
        if (e.getKeyCode() == KeyEvent.KEYCODE_BACK) return false; // onBackPressed
        return LapisNative.key(inputHandle(), e);
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent e) {
        return key(e) || super.onKeyDown(keyCode, e);
    }

    @Override
    public boolean onKeyUp(int keyCode, KeyEvent e) {
        return key(e) || super.onKeyUp(keyCode, e);
    }

    // ───── accessibility (TalkBack) ─────

    @Override
    public AccessibilityNodeProvider getAccessibilityNodeProvider() {
        if (a11y == null) a11y = new LapisAccessibility(this);
        return a11y;
    }

    @Override
    public boolean dispatchHoverEvent(MotionEvent e) {
        if (a11y != null && a11y.hover(e)) return true;
        return super.dispatchHoverEvent(e);
    }

    // ───── soft keyboard (IME) ─────

    @Override
    public boolean onCheckIsTextEditor() {
        return LapisInput.editing(inputHandle());
    }

    @Override
    public InputConnection onCreateInputConnection(EditorInfo info) {
        return LapisInput.create(this, info);
    }

    LapisInput monitored() {
        return monitored;
    }

    void monitored(LapisInput by) {
        monitored = by;
    }

    void setPendingImeShow(boolean pending) {
        pendingImeShow = pending;
    }

    void showImeNow() {
        if (!onCheckIsTextEditor()) return;
        setFocusable(true);
        setFocusableInTouchMode(true);
        if (!hasFocus()) requestFocus();
        InputMethodManager imm = getContext().getSystemService(InputMethodManager.class);
        boolean shown = imm != null && imm.showSoftInput(this, 0);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindowInsetsController();
            if (c != null) c.show(WindowInsets.Type.ime());
        }
        if (!shown && imm != null) {
            post(() -> {
                if (!hasWindowFocus() || !onCheckIsTextEditor()) return;
                if (!hasFocus()) requestFocus();
                imm.showSoftInput(this, 0);
                if (Build.VERSION.SDK_INT >= 30) {
                    WindowInsetsController c = getWindowInsetsController();
                    if (c != null) c.show(WindowInsets.Type.ime());
                }
            });
        }
    }

    @Override
    public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (!focused) {
            if (monitored != null) monitored.clearMonitor();
            return;
        }
        if (pendingImeShow) {
            pendingImeShow = false;
            post(() -> {
                if (hasWindowFocus() && onCheckIsTextEditor()) showImeNow();
            });
        }
    }
}
