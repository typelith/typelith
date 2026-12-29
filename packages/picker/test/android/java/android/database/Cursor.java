package android.database;

/** One row with one number, or null. */
public final class Cursor implements AutoCloseable {
    private final Long value;

    public Cursor(Long value) { this.value = value; }

    public boolean moveToFirst() { return true; }

    public boolean isNull(int column) { return value == null; }

    public long getLong(int column) { return value; }

    @Override public void close() {}
}
