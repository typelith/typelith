package lith.lapis;

import android.app.Activity;
import android.content.Context;
import android.nfc.NdefMessage;
import android.nfc.NdefRecord;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.nfc.tech.IsoDep;
import android.nfc.tech.Ndef;
import android.nfc.tech.NdefFormatable;
import android.os.Handler;
import android.os.Looper;
import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Predicate;

/**
 * Pure framework Android {@link NfcAdapter} reader-mode adapter for {@code @lapisui/nfc}.
 * Uses {@link NfcAdapter#enableReaderMode} bound to the foreground Activity and executes {@link IsoDep#transceive}
 * and {@link Ndef} I/O on a background worker thread (never the UI thread). Reports {@code HARDWARE_UNAVAILABLE}
 * when the device has no NFC hardware or NFC is disabled.
 */
public final class LapisNfc {
    private LapisNfc() {}

    public interface SessionCallback {
        void onResult(int sessionId, String serialHex, String errorCode, String errorMessage);
    }

    public interface BytesCallback {
        void onResult(byte[] data, String errorCode, String errorMessage);
    }

    public interface OpCallback {
        void onResult(String errorCode, String errorMessage);
    }

    private static final class Session {
        final Activity activity;
        final NfcAdapter adapter;
        // Tag delivery, enable failure and Activity destruction compete for the same pending tap.
        final AtomicReference<Runnable> pending;
        volatile Tag tag;
        volatile IsoDep isoDep;
        final AtomicBoolean closed = new AtomicBoolean(false);
        /** A write that has begun, or was called off: whichever comes first. */
        final AtomicBoolean decided = new AtomicBoolean(false);

        /** Who asked for it. */
        final Object listener;

        Session(Activity activity, NfcAdapter adapter, Object listener, Runnable cancelled) {
            this.activity = activity;
            this.adapter = adapter;
            pending = new AtomicReference<>(cancelled);
            this.listener = listener;
        }

        void closeAll(int id) {
            if (!closed.compareAndSet(false, true)) return;
            IsoDep dep = isoDep;
            isoDep = null;
            if (dep != null) { try { dep.close(); } catch (Throwable ignored) {} }
            MAIN.post(() -> {
                synchronized (sessions) {
                    if (!LapisOwner.owns(reading, id)) return;
                    reading = null;
                    try { adapter.disableReaderMode(activity); } catch (Throwable ignored) {}
                }
            });
        }
    }

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final ExecutorService WORKER = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "LapisNfc");
        t.setDaemon(true);
        return t;
    });
    private static final ConcurrentHashMap<Integer, Session> sessions = new ConcurrentHashMap<>();
    private static LapisOwner<Session> reading;

    /** A delivered tag can stay open while another tap is requested. Never displace a pending tap. */
    private static int reserve(Session session) {
        synchronized (sessions) {
            if (LapisContext.activity() != session.activity) return 0;
            if (reading != null && !reading.value.closed.get() && reading.value.tag == null) return -1;
            reading = new LapisOwner<>(session);
            sessions.put(reading.token, session);
            return reading.token;
        }
    }

    static void activityDestroyed(Activity activity) {
        Runnable cancel;
        synchronized (sessions) {
            if (reading == null || reading.value.activity != activity || reading.value.closed.get()) return;
            cancel = reading.value.pending.getAndSet(null);
            if (cancel == null) return;
            closeSession(reading.token);
        }
        cancel.run();
    }

    private static String toHex(byte[] bytes) {
        if (bytes == null) return "";
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format("%02x", b & 0xff));
        return sb.toString();
    }

    public static boolean readingAvailable(Context ctx) {
        if (ctx == null) return false;
        NfcAdapter adapter = NfcAdapter.getDefaultAdapter(ctx);
        return adapter != null && adapter.isEnabled();
    }

    public static int openSession(Context ctx, String technology, final SessionCallback callback) {
        NfcAdapter adapter = ctx != null ? NfcAdapter.getDefaultAdapter(ctx) : null;
        if (adapter == null || !adapter.isEnabled()) {
            callback.onResult(-1, null, "HARDWARE_UNAVAILABLE", "NFC adapter is unavailable or disabled");
            return -1;
        }
        final Activity activity = LapisContext.activity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            callback.onResult(-1, null, "SYSTEM_POLICY", "NFC reader mode requires a foreground Activity");
            return -1;
        }
        final Session session = new Session(activity, adapter, callback,
                () -> callback.onResult(-1, null, "USER_CANCELLED", "NFC Activity destroyed"));
        final int id = reserve(session);
        if (id == 0) { session.pending.getAndSet(null).run(); return -1; }
        if (id < 0) {
            callback.onResult(-1, null, "UNSUPPORTED_OPTION", "another NFC reader is pending");
            return -1;
        }
        int flags = NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B
                | NfcAdapter.FLAG_READER_NFC_F | NfcAdapter.FLAG_READER_NFC_V;
        if ("iso7816".equals(technology)) flags |= NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK;
        final int readerFlags = flags;
        MAIN.post(() -> {
            if (session.closed.get()) return;
            try {
                adapter.enableReaderMode(activity, tag -> {
                    if (session.closed.get() || session.pending.getAndSet(null) == null) return;
                    session.tag = tag;
                    callback.onResult(id, toHex(tag.getId()), null, null);
                }, readerFlags, null);
            } catch (Throwable t) {
                sessions.remove(id);
                session.closeAll(id);
                if (session.pending.getAndSet(null) != null) {
                    callback.onResult(-1, null, "HARDWARE_UNAVAILABLE", t.toString());
                }
            }
        });
        return id;
    }

    /** Reads NDEF records off the UI thread and returns a binary-framed payload (u32 count + records). */
    public static void readNdef(int sessionId, final BytesCallback callback) {
        final Session s = sessions.get(sessionId);
        if (s == null || s.closed.get() || s.tag == null) {
            callback.onResult(null, "HARDWARE_UNAVAILABLE", "NFC session is closed");
            return;
        }
        WORKER.execute(() -> {
            Ndef ndef = Ndef.get(s.tag);
            if (ndef == null) {
                callback.onResult(null, "UNSUPPORTED_OPTION", "Tag does not support NDEF");
                return;
            }
            try {
                if (!ndef.isConnected()) ndef.connect();
                NdefMessage msg = ndef.getNdefMessage();
                NdefRecord[] recs = msg != null ? msg.getRecords() : new NdefRecord[0];
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                DataOutputStream dos = new DataOutputStream(baos);
                dos.writeInt(recs.length);
                for (NdefRecord r : recs) {
                    dos.writeShort(r.getTnf());
                    byte[] type = r.getType() != null ? r.getType() : new byte[0];
                    byte[] id = r.getId() != null ? r.getId() : new byte[0];
                    byte[] payload = r.getPayload() != null ? r.getPayload() : new byte[0];
                    dos.writeInt(type.length); dos.write(type);
                    dos.writeInt(id.length); dos.write(id);
                    dos.writeInt(payload.length); dos.write(payload);
                }
                dos.flush();
                callback.onResult(baos.toByteArray(), null, null);
            } catch (Throwable t) {
                callback.onResult(null, "INTERNAL", t.toString());
            } finally {
                try { ndef.close(); } catch (Throwable ignored) {}
            }
        });
    }

    /** Executes IsoDep.transceive on the dedicated worker thread (never UI thread). */
    public static void transceive(int sessionId, final byte[] command, final BytesCallback callback) {
        final Session s = sessions.get(sessionId);
        if (s == null || s.closed.get() || s.tag == null) {
            callback.onResult(null, "HARDWARE_UNAVAILABLE", "NFC session is closed");
            return;
        }
        WORKER.execute(() -> {
            try {
                IsoDep dep = s.isoDep;
                if (dep == null) {
                    dep = IsoDep.get(s.tag);
                    if (dep == null) {
                        callback.onResult(null, "UNSUPPORTED_OPTION", "Tag does not support IsoDep");
                        return;
                    }
                    s.isoDep = dep;
                }
                if (!dep.isConnected()) dep.connect();
                byte[] resp = dep.transceive(command);
                callback.onResult(resp != null ? resp : new byte[0], null, null);
            } catch (Throwable t) {
                callback.onResult(null, "INTERNAL", t.toString());
            }
        });
    }

    public static int writeNdef(Context ctx, final byte[] encodedRecords, final OpCallback callback) {
        NfcAdapter adapter = ctx != null ? NfcAdapter.getDefaultAdapter(ctx) : null;
        if (adapter == null || !adapter.isEnabled()) {
            callback.onResult("HARDWARE_UNAVAILABLE", "NFC adapter is unavailable or disabled");
            return -1;
        }
        final Activity activity = LapisContext.activity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            callback.onResult("SYSTEM_POLICY", "NFC write requires a foreground Activity");
            return -1;
        }
        final Session session = new Session(activity, adapter, callback,
                () -> callback.onResult("USER_CANCELLED", "NFC Activity destroyed"));
        final int id = reserve(session);
        if (id == 0) { session.pending.getAndSet(null).run(); return -1; }
        if (id < 0) {
            callback.onResult("UNSUPPORTED_OPTION", "another NFC reader is pending");
            return -1;
        }
        MAIN.post(() -> {
            if (session.closed.get()) return;
            try {
                adapter.enableReaderMode(activity, tag -> {
                    if (session.closed.get() || session.pending.getAndSet(null) == null) return;
                    session.tag = tag;
                    WORKER.execute(() -> {
                        try {
                            NdefMessage msg = new NdefMessage(encodedRecords);
                            Ndef ndef = Ndef.get(tag);
                            // a blank tag has no NDEF yet: formatting it writes the message
                            NdefFormatable blank = ndef == null ? NdefFormatable.get(tag) : null;
                            if (ndef == null && blank == null) {
                                callback.onResult("UNSUPPORTED_OPTION", "Tag does not support NDEF");
                                return;
                            }
                            try {
                                if (ndef != null) ndef.connect();
                                else blank.connect();
                                if (!session.decided.compareAndSet(false, true)) return; // called off: the caller knows
                                if (ndef != null) ndef.writeNdefMessage(msg);
                                else blank.format(msg);
                                callback.onResult(null, null);
                            } finally {
                                try {
                                    if (ndef != null) ndef.close();
                                    else blank.close();
                                } catch (Throwable ignored) {}
                            }
                        } catch (Throwable t) {
                            callback.onResult("INTERNAL", t.toString());
                        } finally {
                            closeSession(id);
                        }
                    });
                }, NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B
                        | NfcAdapter.FLAG_READER_NFC_F | NfcAdapter.FLAG_READER_NFC_V, null);
            } catch (Throwable t) {
                closeSession(id);
                if (session.pending.getAndSet(null) != null) callback.onResult("HARDWARE_UNAVAILABLE", t.toString());
            }
        });
        return id;
    }

    /** Calls a write off, or ends a session. False when it has begun, or is over: then its callback tells how it ended. */
    public static boolean cancelWrite(int sessionId) {
        Session s = sessions.get(sessionId);
        if (s == null || !s.decided.compareAndSet(false, true)) return false;
        closeSession(sessionId);
        return true;
    }

    /** Ends the sessions of listeners that nobody hears any more; a write that has begun ends as it ends. */
    static void forget(Predicate<Object> gone) {
        for (Map.Entry<Integer, Session> e : sessions.entrySet()) {
            if (gone.test(e.getValue().listener)) cancelWrite(e.getKey());
        }
    }

    public static void closeSession(int sessionId) {
        Session s = sessions.remove(sessionId);
        if (s != null) s.closeAll(sessionId);
    }
}
