package android.nfc.tech;
import android.nfc.NdefMessage;
import android.nfc.Tag;
/** A tag that runs `at` when it is connected to and when it is written. */
public class Ndef {
    public interface Step { void at(String step) throws Exception; }
    public static Step step;
    public static boolean blank;
    public static Ndef get(Tag tag) { return blank ? null : new Ndef(); }
    public boolean isConnected() { return false; }
    public void connect() throws Exception { step.at("connect"); }
    public void writeNdefMessage(NdefMessage message) throws Exception { step.at("write"); }
    public NdefMessage getNdefMessage() { return null; }
    public void close() throws Exception { step.at("close"); }
}
