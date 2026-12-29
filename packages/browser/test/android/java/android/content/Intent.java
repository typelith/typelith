package android.content;

import android.net.Uri;
import java.util.ArrayList;

/** An action with a link or a shared text. */
public final class Intent {
    public static final String ACTION_VIEW = "VIEW", ACTION_SEND = "SEND", ACTION_SEND_MULTIPLE = "SEND_MULTIPLE", EXTRA_STREAM = "stream", EXTRA_TEXT = "text";
    private final String action;
    private final CharSequence value;

    public Intent(String action, CharSequence value) {
        this.action = action;
        this.value = value;
    }

    public String getAction() { return action; }

    public String getDataString() { return action.equals(ACTION_VIEW) ? value.toString() : null; }

    public Uri getData() { return action.equals(ACTION_VIEW) ? Uri.parse(value.toString()) : null; }

    public CharSequence getCharSequenceExtra(String name) { return action.equals(ACTION_VIEW) ? null : value; }

    public String getStringExtra(String name) { return null; }

    public String[] getStringArrayExtra(String name) { return null; }

    public ClipData getClipData() { return null; }

    public <T> T getParcelableExtra(String name) { return null; }

    public <T> ArrayList<T> getParcelableArrayListExtra(String name) { return null; }
}
