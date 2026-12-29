package lith.lapis;

import java.io.IOException;
import java.io.InputStream;

/** As the firmware's, for a stream that fills nothing. */
final class LapisFileProvider {
    static byte[] readChunk(InputStream in, int max) throws IOException {
        return in.read(new byte[max]) < 0 ? null : new byte[max];
    }
}
