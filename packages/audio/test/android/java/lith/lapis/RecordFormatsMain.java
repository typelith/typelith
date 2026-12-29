package lith.lapis;

import android.content.Context;
import android.media.MediaRecorder;

/** Prints what each recording format asks of Android's recorder. */
public final class RecordFormatsMain {
    public static void main(String[] args) throws java.io.IOException {
        if (!java.nio.file.Files.isSameFile(new Context().getCacheDir().toPath(), new java.io.File(System.getProperty("java.class.path")).toPath()))
            throw new AssertionError("recording cache must be the temporary classes directory");
        for (String mime : new String[] {"audio/mp4", "audio/3gpp", "audio/ogg"}) {
            LapisAudio.startRecording(new Context(), mime);
            System.out.println(mime + ": " + MediaRecorder.asked);
        }
    }
}
