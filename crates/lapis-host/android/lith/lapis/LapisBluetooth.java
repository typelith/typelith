package lith.lapis;

import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.os.Build;
import android.os.ParcelUuid;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Pure framework {@link BluetoothManager} / {@link BluetoothLeScanner} / {@link BluetoothGatt} adapter
 * for {@code @lapisui/bluetooth}. Connection-epoch serialization and timeout poisoning live
 * in TS ({@code packages/bluetooth/src/host/android.ts}); this class binds directly to Android's BLE stack.
 */
public final class LapisBluetooth {
    private LapisBluetooth() {}

    public interface ScanListener {
        /** kind: 0=device (a=address, b=name), 1=error (a=code, b=message) */
        void onEvent(int kind, String a, String b);
    }

    public interface GattListener {
        /** kind: 0=connected (error null on ok), 1=read, 2=write, 3=disconnected */
        void onEvent(int kind, byte[] data, String error);
    }

    private static final class ScanHandle {
        final BluetoothLeScanner scanner;
        final ScanCallback callback;
        ScanHandle(BluetoothLeScanner scanner, ScanCallback callback) {
            this.scanner = scanner;
            this.callback = callback;
        }
    }

    private static final AtomicInteger nextId = new AtomicInteger(1);
    private static final ConcurrentHashMap<Integer, ScanHandle> scans = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<Integer, BluetoothGatt> connections = new ConcurrentHashMap<>();

    @SuppressWarnings("MissingPermission")
    public static int startScan(Context ctx, String[] serviceUuids, final ScanListener listener) {
        BluetoothManager bm = (BluetoothManager) ctx.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = bm != null ? bm.getAdapter() : null;
        if (adapter == null || !adapter.isEnabled()) {
            listener.onEvent(1, "HARDWARE_UNAVAILABLE", "Bluetooth adapter is unavailable or disabled");
            return -1;
        }
        BluetoothLeScanner scanner = adapter.getBluetoothLeScanner();
        if (scanner == null) {
            listener.onEvent(1, "HARDWARE_UNAVAILABLE", "BluetoothLeScanner is unavailable");
            return -1;
        }
        List<ScanFilter> filters = new ArrayList<>();
        if (serviceUuids != null) {
            for (String u : serviceUuids) {
                if (u != null && !u.isEmpty()) {
                    filters.add(new ScanFilter.Builder().setServiceUuid(ParcelUuid.fromString(u)).build());
                }
            }
        }
        ScanSettings settings = new ScanSettings.Builder()
                .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
                .build();
        ScanCallback cb = new ScanCallback() {
            @Override
            public void onScanResult(int callbackType, ScanResult result) {
                if (result == null || result.getDevice() == null) return;
                BluetoothDevice dev = result.getDevice();
                String name = null;
                try { name = dev.getName(); } catch (SecurityException ignored) {}
                if (name == null && result.getScanRecord() != null) name = result.getScanRecord().getDeviceName();
                listener.onEvent(0, dev.getAddress(), name);
            }

            @Override
            public void onScanFailed(int errorCode) {
                listener.onEvent(1, "HARDWARE_UNAVAILABLE", "BLE scan failed: " + errorCode);
            }
        };
        try {
            scanner.startScan(filters.isEmpty() ? null : filters, settings, cb);
        } catch (SecurityException e) {
            listener.onEvent(1, "PERMISSION_DENIED", e.toString());
            return -1;
        } catch (Throwable t) {
            listener.onEvent(1, "HARDWARE_UNAVAILABLE", t.toString());
            return -1;
        }
        int id = nextId.getAndIncrement();
        scans.put(id, new ScanHandle(scanner, cb));
        return id;
    }

    @SuppressWarnings("MissingPermission")
    public static void stopScan(int scanId) {
        ScanHandle h = scans.remove(scanId);
        if (h != null) {
            try { h.scanner.stopScan(h.callback); } catch (Throwable ignored) {}
        }
    }

    @SuppressWarnings("MissingPermission")
    public static int connect(Context ctx, String address, final GattListener listener) {
        BluetoothManager bm = (BluetoothManager) ctx.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = bm != null ? bm.getAdapter() : null;
        if (adapter == null || !adapter.isEnabled()) {
            listener.onEvent(0, null, "Bluetooth adapter unavailable");
            return -1;
        }
        final int id = nextId.getAndIncrement();
        BluetoothDevice device;
        try {
            device = adapter.getRemoteDevice(address);
        } catch (IllegalArgumentException e) {
            listener.onEvent(0, null, "invalid Bluetooth address: " + address);
            return -1;
        }
        BluetoothGattCallback cb = new BluetoothGattCallback() {
            @Override
            public void onConnectionStateChange(BluetoothGatt gatt, int status, int newState) {
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    listener.onEvent(0, null, "GATT status " + status);
                    listener.onEvent(3, null, null);
                    return;
                }
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    if (!gatt.discoverServices()) listener.onEvent(0, null, "discoverServices failed");
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    listener.onEvent(3, null, null);
                }
            }

            @Override
            public void onServicesDiscovered(BluetoothGatt gatt, int status) {
                if (status == BluetoothGatt.GATT_SUCCESS) listener.onEvent(0, null, null);
                else listener.onEvent(0, null, "service discovery status " + status);
            }

            @Override
            @SuppressWarnings("deprecation")
            public void onCharacteristicRead(BluetoothGatt gatt, BluetoothGattCharacteristic c, int status) {
                if (Build.VERSION.SDK_INT < 33) {
                    if (status == BluetoothGatt.GATT_SUCCESS) listener.onEvent(1, c.getValue(), null);
                    else listener.onEvent(1, null, "read status " + status);
                }
            }

            @Override
            public void onCharacteristicRead(BluetoothGatt gatt, BluetoothGattCharacteristic c, byte[] value, int status) {
                if (status == BluetoothGatt.GATT_SUCCESS) listener.onEvent(1, value, null);
                else listener.onEvent(1, null, "read status " + status);
            }

            @Override
            public void onCharacteristicWrite(BluetoothGatt gatt, BluetoothGattCharacteristic c, int status) {
                if (status == BluetoothGatt.GATT_SUCCESS) listener.onEvent(2, null, null);
                else listener.onEvent(2, null, "write status " + status);
            }
        };
        try {
            BluetoothGatt gatt = device.connectGatt(ctx, false, cb, BluetoothDevice.TRANSPORT_LE);
            if (gatt == null) {
                listener.onEvent(0, null, "connectGatt returned null");
                return -1;
            }
            connections.put(id, gatt);
            return id;
        } catch (SecurityException e) {
            listener.onEvent(0, null, "PERMISSION_DENIED:" + e);
            return -1;
        }
    }

    @SuppressWarnings("MissingPermission")
    public static String readCharacteristic(int connId, String serviceUuid, String charUuid) {
        BluetoothGatt gatt = connections.get(connId);
        if (gatt == null) return "connection closed";
        BluetoothGattService svc = gatt.getService(UUID.fromString(serviceUuid));
        if (svc == null) return "service not found: " + serviceUuid;
        BluetoothGattCharacteristic ch = svc.getCharacteristic(UUID.fromString(charUuid));
        if (ch == null) return "characteristic not found: " + charUuid;
        return gatt.readCharacteristic(ch) ? null : "readCharacteristic returned false";
    }

    @SuppressWarnings({"MissingPermission", "deprecation"})
    public static String writeCharacteristic(int connId, String serviceUuid, String charUuid, byte[] value) {
        BluetoothGatt gatt = connections.get(connId);
        if (gatt == null) return "connection closed";
        BluetoothGattService svc = gatt.getService(UUID.fromString(serviceUuid));
        if (svc == null) return "service not found: " + serviceUuid;
        BluetoothGattCharacteristic ch = svc.getCharacteristic(UUID.fromString(charUuid));
        if (ch == null) return "characteristic not found: " + charUuid;
        if (Build.VERSION.SDK_INT >= 33) {
            int code = gatt.writeCharacteristic(ch, value, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
            return code == 0 ? null : "writeCharacteristic failed: " + code;
        }
        ch.setValue(value);
        return gatt.writeCharacteristic(ch) ? null : "writeCharacteristic returned false";
    }

    @SuppressWarnings("MissingPermission")
    public static void closeConnection(int connId) {
        BluetoothGatt gatt = connections.remove(connId);
        if (gatt != null) {
            try { gatt.disconnect(); } catch (Throwable ignored) {}
            try { gatt.close(); } catch (Throwable ignored) {}
        }
    }
}
