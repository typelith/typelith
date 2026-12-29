package lith.lapis;

import android.content.Context;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.nfc.tech.Ndef;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** Run by ../../../../../android-cancel.test.mjs: calls a write off when the tag is only connected, and when it is being written. */
final class NfcMain {
    public static void main(String[] args) throws Exception {
        for (String when : new String[] {"connect", "write"}) {
            StringBuilder said = new StringBuilder(when + ":");
            CountDownLatch over = new CountDownLatch(1);
            int[] id = new int[1];
            Ndef.step = step -> {
                if (step.equals("close")) { over.countDown(); return; }
                said.append(" ").append(step);
                if (step.equals(when)) said.append(" cancelled=").append(LapisNfc.cancelWrite(id[0]));
            };
            id[0] = LapisNfc.writeNdef(new Context(), new byte[0], (code, message) -> { said.append(" answer=").append(code); });
            NfcAdapter.ONE.reader.onTagDiscovered(new Tag());
            if (!over.await(10, TimeUnit.SECONDS)) throw new AssertionError("tag still open");
            System.out.println(said);
        }
        Ndef.blank = true;
        StringBuilder formatted = new StringBuilder("blank:");
        CountDownLatch done = new CountDownLatch(1);
        Ndef.step = step -> { if (step.equals("close")) done.countDown(); else formatted.append(" ").append(step); };
        LapisNfc.writeNdef(new Context(), new byte[0], (code, message) -> formatted.append(" answer=").append(code));
        NfcAdapter.ONE.reader.onTagDiscovered(new Tag());
        if (!done.await(2, TimeUnit.SECONDS)) formatted.append(" never closed");
        System.out.println(formatted);
        Ndef.blank = false;
        int first = LapisNfc.openSession(new Context(), "ndef", (id, serial, code, message) -> System.out.println("first tag " + (id > 0)));
        LapisNfc.openSession(new Context(), "ndef", (id, serial, code, message) -> System.out.println("overlap " + code));
        LapisNfc.writeNdef(new Context(), new byte[0], (code, message) -> System.out.println("overlap write " + code));
        NfcAdapter.ONE.reader.onTagDiscovered(new Tag());
        int second = LapisNfc.openSession(new Context(), "ndef", (id, serial, code, message) -> {});
        LapisNfc.closeSession(first);
        System.out.println("second reads: " + (NfcAdapter.ONE.reader != null));
        LapisNfc.closeSession(second);
        System.out.println("over: " + (NfcAdapter.ONE.reader == null));
        // The Worker of a session that waits, or of a write that waits, ends: the next one reads, and a tag for the first is nobody's
        LapisNfc.SessionCallback worker = (id, serial, code, message) -> System.out.println("the ended Worker heard " + code);
        LapisNfc.openSession(new Context(), "ndef", worker);
        NfcAdapter.ReaderCallback late = NfcAdapter.ONE.reader;
        LapisNfc.forget(l -> l == worker);
        System.out.println("free: " + (NfcAdapter.ONE.reader == null));
        LapisNfc.OpCallback writer = (code, message) -> System.out.println("the ended Worker wrote " + code);
        LapisNfc.writeNdef(new Context(), new byte[0], writer);
        LapisNfc.forget(l -> l == writer);
        int third = LapisNfc.openSession(new Context(), "ndef", (id, serial, code, message) -> System.out.println("next tag " + code));
        late.onTagDiscovered(new Tag());
        System.out.println("still reads: " + (NfcAdapter.ONE.reader != null));
        NfcAdapter.ONE.reader.onTagDiscovered(new Tag());
        LapisNfc.closeSession(third);
        LapisNfc.openSession(new Context(), "ndef", (id, serial, code, message) -> System.out.println("lost read " + code));
        NfcAdapter.ReaderCallback stale = NfcAdapter.ONE.reader;
        android.app.Activity old = LapisContext.current;
        LapisContext.current = new android.app.Activity();
        LapisNfc.activityDestroyed(old);
        LapisNfc.writeNdef(new Context(), new byte[0], (code, message) -> System.out.println("lost write " + code));
        LapisNfc.activityDestroyed(old);
        stale.onTagDiscovered(new Tag());
        System.out.println("replacement reads: " + (NfcAdapter.ONE.reader != null));
        LapisNfc.activityDestroyed(LapisContext.current);
        System.out.println("released: " + (NfcAdapter.ONE.reader == null));
    }
}
