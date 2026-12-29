package android.nfc;
import android.app.Activity;
import android.content.Context;
import android.os.Bundle;
/** One reader mode, as an Activity has. */
public class NfcAdapter {
    public interface ReaderCallback { void onTagDiscovered(Tag tag); }
    public static final int FLAG_READER_NFC_A = 1, FLAG_READER_NFC_B = 2, FLAG_READER_NFC_F = 4, FLAG_READER_NFC_V = 8, FLAG_READER_SKIP_NDEF_CHECK = 128;
    public static final NfcAdapter ONE = new NfcAdapter();
    public ReaderCallback reader;
    public static NfcAdapter getDefaultAdapter(Context context) { return ONE; }
    public boolean isEnabled() { return true; }
    public void enableReaderMode(Activity activity, ReaderCallback callback, int flags, Bundle extras) { reader = callback; }
    public void disableReaderMode(Activity activity) { reader = null; }
}
