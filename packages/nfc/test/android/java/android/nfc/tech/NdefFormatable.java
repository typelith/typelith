package android.nfc.tech;
import android.nfc.NdefMessage;
import android.nfc.Tag;
/** A blank tag, when Ndef.blank says there is one. */
public class NdefFormatable {
    public static NdefFormatable get(Tag tag) { return Ndef.blank ? new NdefFormatable() : null; }
    public void connect() throws Exception { Ndef.step.at("connect"); }
    public void format(NdefMessage message) throws Exception { Ndef.step.at("format"); }
    public void close() throws Exception { Ndef.step.at("close"); }
}
