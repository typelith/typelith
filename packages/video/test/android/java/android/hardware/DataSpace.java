package android.hardware;
public class DataSpace {
    public static final int STANDARD_BT709 = 16, STANDARD_BT2020 = 32, RANGE_FULL = 256, TRANSFER_ST2084 = 6, TRANSFER_HLG = 7;
    public static int getStandard(int ds) { return ds & 240; }
    public static int getRange(int ds) { return ds & 768; }
    public static int getTransfer(int ds) { return ds & 15; }
}
