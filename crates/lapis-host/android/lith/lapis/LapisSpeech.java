package lith.lapis;

import android.annotation.TargetApi;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Pure framework {@link TextToSpeech} and {@link SpeechRecognizer} adapter for {@code @lapisui/speech}.
 * Enforces strict on-device verification on API 31+ before opening the microphone
 * and runs {@link SpeechRecognizer} on the main {@link Looper} as required by Android.
 */
public final class LapisSpeech {
    private LapisSpeech() {}

    public interface VoicesCallback {
        void onResult(String[] rows, String error);
    }

    public interface SpeakCallback {
        void onDone(String error);
    }

    public interface RecognizeListener {
        /** kind: 0=partial transcript, 1=final transcript, 2=end, 3=error */
        void onEvent(int kind, String text, String errorCode, String errorMessage);
    }

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final AtomicInteger nextId = new AtomicInteger(1);
    private static final ConcurrentHashMap<Integer, TextToSpeech> ttsInstances = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<Integer, SpeechRecognizer> recognizers = new ConcurrentHashMap<>();

    /** Lists installed TTS voices as tab-separated {@code id\tname\tlanguageTag} rows. */
    public static void listVoices(final Context ctx, final VoicesCallback cb) {
        final TextToSpeech[] ref = new TextToSpeech[1];
        try {
            // Without an engine there is no voice. An engine that is there and does not start is an error.
            if (ctx.getPackageManager().queryIntentServices(new Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE), 0).isEmpty()) {
                cb.onResult(new String[0], null);
                return;
            }
            ref[0] = new TextToSpeech(ctx, status -> {
                TextToSpeech tts = ref[0];
                try {
                    if (status != TextToSpeech.SUCCESS || tts == null) {
                        cb.onResult(new String[0], "HARDWARE_UNAVAILABLE:the TTS engine does not start");
                        return;
                    }
                    List<String> rows = new ArrayList<>();
                    Set<Voice> voices = tts.getVoices();
                    if (voices != null) {
                        for (Voice v : voices) {
                            if (v == null || v.getName() == null) continue;
                            Locale loc = v.getLocale();
                            String tag = loc != null ? loc.toLanguageTag() : "und";
                            rows.add(v.getName() + "\t" + v.getName() + "\t" + tag);
                        }
                    }
                    cb.onResult(rows.toArray(new String[0]), null);
                } catch (Throwable t) {
                    cb.onResult(new String[0], t.toString());
                } finally {
                    if (tts != null) tts.shutdown();
                }
            });
        } catch (Throwable t) {
            cb.onResult(new String[0], t.toString());
        }
    }

    /** Takes the voice, or the language, asked for; the reason when this device has none such. */
    private static String choose(TextToSpeech tts, String voiceId, String language) {
        if (voiceId != null && !voiceId.isEmpty()) {
            Set<Voice> voices = tts.getVoices();
            if (voices != null) for (Voice v : voices) {
                if (v != null && voiceId.equals(v.getName())) return tts.setVoice(v) == TextToSpeech.SUCCESS ? null : "the voice " + voiceId + " cannot be used";
            }
            return "no voice " + voiceId;
        }
        if (language != null && !language.isEmpty() && tts.setLanguage(Locale.forLanguageTag(language)) < TextToSpeech.LANG_AVAILABLE) return "no voice for " + language;
        return null;
    }

    /** Starts speaking {@code text} via framework TextToSpeech. Returns utterance handle > 0. */
    public static int speak(final Context ctx, final String text, final String voiceId, final String language, final SpeakCallback cb) {
        final int id = nextId.getAndIncrement();
        final String uttId = "lith-utt-" + id;
        final TextToSpeech[] ref = new TextToSpeech[1];
        try {
            ref[0] = new TextToSpeech(ctx, status -> {
                TextToSpeech tts = ref[0];
                if (status != TextToSpeech.SUCCESS || tts == null) {
                    ttsInstances.remove(id);
                    if (tts != null) tts.shutdown();
                    cb.onDone("HARDWARE_UNAVAILABLE:no TTS engine available");
                    return;
                }
                if (!ttsInstances.containsKey(id)) {
                    tts.shutdown();
                    return;
                }
                String refused = choose(tts, voiceId, language);
                if (refused != null) {
                    ttsInstances.remove(id);
                    tts.shutdown();
                    cb.onDone("UNSUPPORTED_OPTION:" + refused);
                    return;
                }
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String utteranceId) {}
                    @Override public void onDone(String utteranceId) {
                        TextToSpeech t = ttsInstances.remove(id);
                        if (t != null) t.shutdown();
                        cb.onDone(null);
                    }
                    @Override
                    @SuppressWarnings("deprecation")
                    public void onError(String utteranceId) {
                        TextToSpeech t = ttsInstances.remove(id);
                        if (t != null) t.shutdown();
                        cb.onDone("INTERNAL:TTS utterance failed");
                    }
                    @Override public void onError(String utteranceId, int errorCode) {
                        TextToSpeech t = ttsInstances.remove(id);
                        if (t != null) t.shutdown();
                        cb.onDone("INTERNAL:TTS error " + errorCode);
                    }
                });
                int res = tts.speak(text, TextToSpeech.QUEUE_ADD, null, uttId);
                if (res != TextToSpeech.SUCCESS) {
                    ttsInstances.remove(id);
                    tts.shutdown();
                    cb.onDone("HARDWARE_UNAVAILABLE:TextToSpeech.speak failed");
                }
            });
            ttsInstances.put(id, ref[0]);
            return id;
        } catch (Throwable t) {
            cb.onDone("HARDWARE_UNAVAILABLE:" + t);
            return -1;
        }
    }

    public static void stopSpeak(int id) {
        TextToSpeech tts = ttsInstances.remove(id);
        if (tts != null) {
            try { tts.stop(); } finally { tts.shutdown(); }
        }
    }

    public static boolean isRecognitionAvailable(Context ctx) {
        return SpeechRecognizer.isRecognitionAvailable(ctx);
    }

    public static boolean isOnDeviceRecognitionAvailable(Context ctx) {
        return Build.VERSION.SDK_INT >= 31 && OnDevice31.isAvailable(ctx);
    }

    public static int startRecognition(final Context ctx, final String language, final boolean onDeviceOnly, final RecognizeListener listener) {
        if (onDeviceOnly && !isOnDeviceRecognitionAvailable(ctx)) return -2;
        if (!onDeviceOnly && !SpeechRecognizer.isRecognitionAvailable(ctx)) return -1;
        final int id = nextId.getAndIncrement();
        MAIN.post(() -> {
            try {
                SpeechRecognizer sr = onDeviceOnly
                        ? OnDevice31.create(ctx)
                        : SpeechRecognizer.createSpeechRecognizer(ctx);
                recognizers.put(id, sr);
                sr.setRecognitionListener(new RecognitionListener() {
                    @Override public void onReadyForSpeech(Bundle params) {}
                    @Override public void onBeginningOfSpeech() {}
                    @Override public void onRmsChanged(float rmsdB) {}
                    @Override public void onBufferReceived(byte[] buffer) {}
                    @Override public void onEndOfSpeech() {}
                    @Override public void onEvent(int eventType, Bundle params) {}
                    @Override public void onPartialResults(Bundle partial) {
                        ArrayList<String> list = partial != null ? partial.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION) : null;
                        if (list != null && !list.isEmpty()) listener.onEvent(0, list.get(0), null, null);
                    }
                    @Override public void onResults(Bundle results) {
                        ArrayList<String> list = results != null ? results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION) : null;
                        if (list != null && !list.isEmpty()) listener.onEvent(1, list.get(0), null, null);
                        listener.onEvent(2, null, null, null);
                        stopRecognition(id);
                    }
                    @Override public void onError(int error) {
                        // Nothing was said: the recognition ends, it did not fail.
                        if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                            listener.onEvent(2, null, null, null);
                            stopRecognition(id);
                            return;
                        }
                        String code = error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ? "PERMISSION_DENIED"
                                : (onDeviceOnly && error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED) ? "ON_DEVICE_UNAVAILABLE"
                                : "INTERNAL";
                        listener.onEvent(3, null, code, "SpeechRecognizer error " + error);
                        stopRecognition(id);
                    }
                });
                Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
                if (language != null && !language.isEmpty()) intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language);
                sr.startListening(intent);
            } catch (Throwable t) {
                listener.onEvent(3, null, "INTERNAL", t.toString());
                stopRecognition(id);
            }
        });
        return id;
    }

    /** Also when it ended by itself: a feed that was read to its end is not closed again. */
    public static void stopRecognition(final int id) {
        MAIN.post(() -> {
            SpeechRecognizer sr = recognizers.remove(id);
            if (sr != null) {
                try { sr.stopListening(); } catch (Throwable ignored) {}
                try { sr.destroy(); } catch (Throwable ignored) {}
            }
        });
    }

    @TargetApi(31)
    private static final class OnDevice31 {
        static boolean isAvailable(Context ctx) {
            return SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx);
        }
        static SpeechRecognizer create(Context ctx) {
            return SpeechRecognizer.createOnDeviceSpeechRecognizer(ctx);
        }
    }
}
