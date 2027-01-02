package lith.lapis;

import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ProviderInfo;
import android.net.Uri;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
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
 * Durable in-process queue of incoming activation Intents (VIEW deep links and VIEW/SEND open items) captured by
 * {@link LapisActivity#onCreate} and {@link LapisActivity#onNewIntent}. Per-consumer ack tracking lets {@code @lapisui/app}
 * deliver cold-start and live activations at-least-once without losing temporary content:// URI read grants.
 */
public final class LapisIntents {
    private LapisIntents() {}

    public interface Listener {
        void onIntent(long id, Intent intent);
    }

    public interface ActivationListener {
        void onActivation(String[] args);
    }

    private static final Object LOCK = new Object();
    private static long nextId = 1L;
    private static final LinkedHashMap<Long, Intent> pending = new LinkedHashMap<>();
    private static final Map<String, Set<Long>> acked = new HashMap<>();
    private static final LinkedHashMap<Integer, Listener> listeners = new LinkedHashMap<>();
    private static final Map<List<String>, LapisOwner<SignIn>> redirects = new HashMap<>();
    /** The targets, each with its state, of sign-ins whose program thread ended: the browser may still answer them. */
    private static final Set<List<String>> late = new HashSet<>();
    private static final LinkedHashMap<Integer, ActivationListener> activationListeners = new LinkedHashMap<>();

    private static final class SignIn {
        final String state;
        final Listener listener;

        SignIn(String state, Listener listener) {
            this.state = state;
            this.listener = listener;
        }
    }

    static void onNewIntent(Intent intent) {
        if (!enqueue(intent)) recordActivation(intent);
    }

    /** True when this intent was the answer to a sign-in, which alone gets it. */
    static boolean enqueue(Intent intent) {
        if (intent == null) return false;
        String action = intent.getAction();
        boolean view = Intent.ACTION_VIEW.equals(action);
        if (!view && !Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return false;
        if (view && intent.getData() == null) return false;
        final long id;
        final List<Listener> snap;
        final LapisOwner<SignIn> session;
        synchronized (LOCK) {
            id = nextId++;
            List<String> target = view && !(redirects.isEmpty() && late.isEmpty()) ? target(intent.getData()) : null;
            if (target != null) {
                LapisOwner<SignIn> current = redirects.get(target);
                if (current != null && !LapisOwner.isAlive(current.value.listener)) {
                    redirects.remove(target);
                    late.add(answer(target, current.value.state));
                }
            }
            if (target != null && late.remove(answer(target, stateOf(intent.getData())))) {
                LapisHost.ignoreReturn(); // onResume comes next, and would end the sign-in that waits now
                return true;
            }
            session = target == null ? null : redirects.get(target);
            if (session == null) pending.put(id, intent);
            snap = session == null ? new ArrayList<>(listeners.values()) : Collections.singletonList(session.value.listener);
        }
        for (Listener l : snap) LapisOwner.notify(() -> l.onIntent(id, intent));
        return session != null;
    }

    public static long[] pendingIds(String consumer) {
        synchronized (LOCK) {
            Set<Long> done = acked.get(consumer);
            List<Long> out = new ArrayList<>();
            for (Long id : pending.keySet()) {
                if (done == null || !done.contains(id)) out.add(id);
            }
            long[] result = new long[out.size()];
            for (int i = 0; i < out.size(); i++) result[i] = out.get(i);
            return result;
        }
    }

    public static Intent pendingIntent(long id) {
        synchronized (LOCK) {
            return pending.get(id);
        }
    }

    public static void ack(String consumer, long id) {
        synchronized (LOCK) {
            Set<Long> done = acked.get(consumer);
            if (done == null) {
                done = new HashSet<>();
                acked.put(consumer, done);
            }
            done.add(id);
        }
    }

    public static int addListener(Listener listener) {
        synchronized (LOCK) {
            int token = LapisOwner.nextToken();
            listeners.put(token, listener);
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

    /** Frees the redirects of listeners that nobody hears any more. */
    static void forget(Predicate<Object> gone) {
        synchronized (LOCK) {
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
            if (listeners.remove(token) == null) redirects.values().removeIf(o -> LapisOwner.owns(o, token));
        }
    }

    private static void recordActivation(Intent intent) {
        String[] args = extractArgs(intent);
        List<ActivationListener> snap;
        synchronized (LOCK) {
            if (activationListeners.isEmpty()) return;
            snap = new ArrayList<>(activationListeners.values());
        }
        for (ActivationListener l : snap) LapisOwner.notify(() -> l.onActivation(args));
    }

    private static String[] extractArgs(Intent intent) {
        if (intent == null) return new String[0];
        String[] extraArgs = intent.getStringArrayExtra("lith.args");
        if (extraArgs != null) return extraArgs;
        String single = intent.getStringExtra("lith.arg");
        if (single != null) return new String[] { single };
        String data = intent.getDataString();
        if (data != null && !data.isEmpty()) return new String[] { data };
        return new String[0];
    }

    public static int addActivationListener(ActivationListener listener) {
        synchronized (LOCK) {
            int token = LapisOwner.nextToken();
            activationListeners.put(token, listener);
            return token;
        }
    }

    public static void removeActivationListener(int token) {
        synchronized (LOCK) {
            activationListeners.remove(token);
        }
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
