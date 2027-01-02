package lith.lapis;

import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ProviderInfo;
import android.net.Uri;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;

/**
 * In-process FIFO queue of incoming launch Intents captured by {@link LapisActivity#onCreate} and
 * {@link LapisActivity#onNewIntent}, plus exclusive OAuth redirect routing for {@code @lapisui/browser}.
 */
public final class LapisIntents {
    private LapisIntents() {}

    /** Used by {@code @lapisui/browser} for OAuth sign-in redirects. */
    public interface Listener {
        void onIntent(long id, Intent intent);
    }

    /** Wakes the active {@code @lapisui/app} launches() reader when a launch enters the queue. */
    public interface LaunchListener {
        void onLaunch();
    }

    private static final Object LOCK = new Object();
    private static long nextRedirectId = 1L;
    private static final ArrayDeque<Intent> pending = new ArrayDeque<>();
    private static final LinkedHashMap<Integer, LaunchListener> launchListeners = new LinkedHashMap<>();
    private static final Map<List<String>, LapisOwner<SignIn>> redirects = new HashMap<>();
    /** The targets, each with its state, of sign-ins whose program thread ended: the browser may still answer them. */
    private static final Set<List<String>> late = new HashSet<>();

    private static final class SignIn {
        final String state;
        final Listener listener;

        SignIn(String state, Listener listener) {
            this.state = state;
            this.listener = listener;
        }
    }

    /** Cold start from {@link LapisActivity#onCreate}: queues only intents that carry a link, file, share or arguments. */
    static void enqueue(Intent intent) {
        if (intent == null) return;
        if (tryRedirect(intent)) return;
        String action = intent.getAction();
        boolean view = Intent.ACTION_VIEW.equals(action) && intent.getData() != null;
        boolean share = Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
        if (!view && !share && intentArgs(intent).length == 0) return;
        offer(intent);
    }

    /** Warm start from {@link LapisActivity#onNewIntent}: every non-redirect activation reaches launches(). */
    static void onNewIntent(Intent intent) {
        if (intent == null) return;
        if (tryRedirect(intent)) return;
        offer(intent);
    }

    /** True when this VIEW intent was the answer to an OAuth sign-in, which alone gets it. */
    private static boolean tryRedirect(Intent intent) {
        if (!Intent.ACTION_VIEW.equals(intent.getAction()) || intent.getData() == null) return false;
        final long id;
        final LapisOwner<SignIn> session;
        synchronized (LOCK) {
            if (redirects.isEmpty() && late.isEmpty()) return false;
            List<String> target = target(intent.getData());
            LapisOwner<SignIn> current = redirects.get(target);
            if (current != null && !LapisOwner.isAlive(current.value.listener)) {
                redirects.remove(target);
                late.add(answer(target, current.value.state));
            }
            if (late.remove(answer(target, stateOf(intent.getData())))) {
                LapisHost.ignoreReturn(); // onResume comes next, and would end the sign-in that waits now
                return true;
            }
            session = redirects.get(target);
            if (session == null) return false;
            id = nextRedirectId++;
        }
        LapisOwner.notify(() -> session.value.listener.onIntent(id, intent));
        return true;
    }

    private static void offer(Intent intent) {
        final List<LaunchListener> snap;
        synchronized (LOCK) {
            pending.addLast(intent);
            if (launchListeners.isEmpty()) return;
            snap = new ArrayList<>(launchListeners.values());
        }
        for (LaunchListener l : snap) LapisOwner.notify(l::onLaunch);
    }

    /** Removes and returns the oldest queued launch Intent, or null when the queue is empty. */
    public static Intent takeNext() {
        synchronized (LOCK) {
            return pending.pollFirst();
        }
    }

    public static int addLaunchListener(LaunchListener listener) {
        synchronized (LOCK) {
            int token = LapisOwner.nextToken();
            launchListeners.put(token, listener);
            return token;
        }
    }

    /** Only the registered target reaches this listener. Zero means another sign-in owns it. */
    public static int addRedirectListener(String redirect, String state, Listener listener) {
        List<String> key = target(Uri.parse(redirect));
        synchronized (LOCK) {
            LapisOwner<SignIn> existing = redirects.get(key);
            if (existing != null) {
                if (LapisOwner.isAlive(existing.value.listener)) return 0;
                redirects.remove(key);
                late.add(answer(key, existing.value.state));
            }
            LapisOwner<SignIn> owner = new LapisOwner<>(new SignIn(state, listener));
            redirects.put(key, owner);
            return owner.token;
        }
    }

    /** Frees the redirects and launch listeners that nobody hears any more. */
    static void forget(Predicate<Object> gone) {
        synchronized (LOCK) {
            launchListeners.values().removeIf(gone);
            redirects.entrySet().removeIf(e -> {
                SignIn s = e.getValue().value;
                if (!gone.test(s.listener)) return false;
                late.add(answer(e.getKey(), s.state));
                return true;
            });
        }
    }

    private static List<String> answer(List<String> target, String state) {
        List<String> all = new ArrayList<>(target);
        all.add(state);
        return all;
    }

    private static String stateOf(Uri uri) {
        return uri.isHierarchical() ? uri.getQueryParameter("state") : null;
    }

    /** Query and fragment carry the response. Opaque hosts of custom schemes retain their case. */
    private static List<String> target(Uri uri) {
        String scheme = uri.getScheme();
        if (scheme != null) scheme = scheme.toLowerCase(Locale.ROOT);
        boolean web = "http".equals(scheme) || "https".equals(scheme);
        String authority = uri.getEncodedAuthority();
        String path = uri.getEncodedPath();
        if (path == null) path = uri.getEncodedSchemeSpecificPart().split("[?]", 2)[0];
        else if (!path.isEmpty()) path = redirectPath(web ? path.replace('\\', '/') : path);
        if (authority != null && web) {
            authority = authority.toLowerCase(Locale.ROOT);
            String port = "https".equals(scheme) ? ":443" : ":80";
            if (authority.endsWith(port)) authority = authority.substring(0, authority.length() - port.length());
            if (path.isEmpty()) path = "/";
        }
        return Arrays.asList(scheme, authority, path);
    }

    /** URL path shortening includes encoded dots, but preserves empty segments and encoded separators. */
    private static String redirectPath(String path) {
        String[] parts = path.split("/", -1);
        List<String> kept = new ArrayList<>();
        for (int i = 1; i < parts.length; i++) {
            String dots = parts[i].replace("%2e", ".").replace("%2E", ".");
            if ("..".equals(dots)) {
                if (!kept.isEmpty()) kept.remove(kept.size() - 1);
            } else if (!".".equals(dots)) {
                kept.add(parts[i]);
                continue;
            }
            if (i == parts.length - 1) kept.add("");
        }
        return "/" + String.join("/", kept);
    }

    public static void removeListener(int token) {
        synchronized (LOCK) {
            if (launchListeners.remove(token) == null) redirects.values().removeIf(o -> LapisOwner.owns(o, token));
        }
    }

    /** Arguments carried in the Intent's untrusted {@code lith.args} or {@code lith.arg} extras. */
    public static String[] intentArgs(Intent intent) {
        if (intent == null) return new String[0];
        String[] extraArgs = intent.getStringArrayExtra("lith.args");
        if (extraArgs != null) return extraArgs;
        String single = intent.getStringExtra("lith.arg");
        if (single != null) return new String[] { single };
        return new String[0];
    }

    /** The text another application shared, alone or with files; null when there is none. */
    public static String intentText(Intent intent) {
        if (intent == null || Intent.ACTION_VIEW.equals(intent.getAction())) return null;
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        return text == null || text.length() == 0 ? null : text.toString();
    }

    /** Extracts unique URIs from an activation Intent (data, ClipData, or EXTRA_STREAM single/multiple). */
    @SuppressWarnings("deprecation")
    public static Uri[] intentUris(Intent intent) {
        if (intent == null) return new Uri[0];
        LinkedHashSet<Uri> out = new LinkedHashSet<>();
        Uri data = intent.getData();
        if (data != null) out.add(data);
        ClipData clip = intent.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                ClipData.Item item = clip.getItemAt(i);
                if (item != null && item.getUri() != null) out.add(item.getUri());
            }
        }
        String action = intent.getAction();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri single = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (single != null) out.add(single);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> many = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (many != null) {
                for (Uri u : many) if (u != null) out.add(u);
            }
        }
        out.removeIf(uri -> !fromElsewhere(uri));
        return out.toArray(new Uri[0]);
    }

    /**
     * False for what only this application can read: a file: URL and a document of its own providers would be opened with its
     * rights, whoever named them.
     */
    private static boolean fromElsewhere(Uri uri) {
        if (!"content".equalsIgnoreCase(uri.getScheme())) return false;
        String authority = uri.getAuthority();
        if (authority == null) return false;
        Context app = LapisContext.application();
        ProviderInfo provider = app.getPackageManager().resolveContentProvider(authority.substring(authority.lastIndexOf('@') + 1), 0);
        return provider == null || !app.getPackageName().equals(provider.packageName);
    }
}
