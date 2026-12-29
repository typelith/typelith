package android.nfc.tech;
import android.nfc.Tag;
public class IsoDep { public static IsoDep get(Tag tag) { return null; } public boolean isConnected() { return true; } public void connect() {} public void close() {} public byte[] transceive(byte[] data) { return data; } }
