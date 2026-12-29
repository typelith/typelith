package android.system;

import java.io.FileDescriptor;

public final class Os {
    public final StructTimespec st_mtim = new StructTimespec();
    public static Os fstat(FileDescriptor fd) throws ErrnoException { return new Os(); }
}
