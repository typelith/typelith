package lith.lapis;

import android.app.KeyguardManager;
import android.os.Build;
import android.security.keystore.*;
import java.io.File;
import java.io.RandomAccessFile;
import java.nio.channels.FileLock;
import java.security.*;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.util.Arrays;

/** An opaque AndroidKeyStore reference. Only the public point and signatures cross JNI. */
public final class LapisSigning {
    private static final String STORE = "AndroidKeyStore";
    private final String alias;
    private final PrivateKey key;
    private final ECPublicKey point;

    private static void unlocked() throws UserNotAuthenticatedException {
        if (Build.VERSION.SDK_INT < 28) throw new UnsupportedOperationException();
        if (LapisContext.application().getSystemService(KeyguardManager.class).isDeviceLocked())
            throw new UserNotAuthenticatedException();
    }

    private static KeyStore store() throws Exception {
        unlocked();
        KeyStore ks = KeyStore.getInstance(STORE);
        ks.load(null);
        return ks;
    }

    private static void generate(String alias, boolean strongBox) throws GeneralSecurityException {
        KeyPairGenerator gen = KeyPairGenerator.getInstance("EC", STORE);
        gen.initialize(new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256).setUserAuthenticationRequired(false)
            .setUnlockedDeviceRequired(true).setIsStrongBoxBacked(strongBox).build());
        gen.generateKeyPair();
    }

    private LapisSigning(KeyStore ks, String name) throws GeneralSecurityException {
        alias = name;
        Key k = ks.getKey(name, null);
        java.security.cert.Certificate cert = ks.getCertificate(name);
        if (!(k instanceof PrivateKey) || cert == null || !(cert.getPublicKey() instanceof ECPublicKey))
            throw new InvalidKeyException();
        key = (PrivateKey) k;
        point = (ECPublicKey) cert.getPublicKey();
    }

    public static synchronized LapisSigning open(String id, boolean create) throws Exception {
        String name = "lith.keychain.signing." + id;
        KeyStore ks = store();
        if (ks.containsAlias(name)) return new LapisSigning(ks, name);
        if (!create) return null;
        // Generation overwrites an alias. The monitor covers threads, the empty lock file covers other processes.
        File file = new File(LapisContext.application().getNoBackupFilesDir(), "lapis-signing.lock");
        try (RandomAccessFile f = new RandomAccessFile(file, "rw"); FileLock lock = f.getChannel().lock()) {
            if (!ks.containsAlias(name)) {
                try { generate(name, true); }
                catch (ProviderException | InvalidAlgorithmParameterException e) {
                    unlocked();
                    if (!ks.containsAlias(name)) generate(name, false);
                }
            }
            return new LapisSigning(ks, name);
        }
    }

    public static synchronized void remove(String id) throws Exception {
        store().deleteEntry("lith.keychain.signing." + id);
    }

    public boolean hardware() throws GeneralSecurityException {
        KeyInfo info = KeyFactory.getInstance("EC", STORE).getKeySpec(key, KeyInfo.class);
        if ("ranchu".equals(Build.HARDWARE) || "goldfish".equals(Build.HARDWARE)) return false;
        if (Build.VERSION.SDK_INT < 31) return info.isInsideSecureHardware();
        int level = info.getSecurityLevel();
        return level == KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT || level == KeyProperties.SECURITY_LEVEL_STRONGBOX ||
               (level != KeyProperties.SECURITY_LEVEL_SOFTWARE && info.isInsideSecureHardware());
    }

    public byte[] publicPoint() throws InvalidKeyException {
        byte[] encoded = point.getEncoded(); // AndroidKeyStore EC SubjectPublicKeyInfo ends with the uncompressed point
        if (encoded.length != 91 || encoded[26] != 4) throw new InvalidKeyException();
        return Arrays.copyOfRange(encoded, 26, 91);
    }

    private void checkCurrent() throws Exception {
        java.security.cert.Certificate current = store().getCertificate(alias);
        if (current == null || !Arrays.equals(current.getPublicKey().getEncoded(), point.getEncoded()))
            throw new InvalidKeyException();
    }

    public byte[] signature(byte[] data) throws Exception {
        checkCurrent();
        Signature signer = Signature.getInstance("SHA256withECDSA");
        try {
            signer.initSign(key);
            signer.update(data);
            return signer.sign();
        } finally { checkCurrent(); }
    }
}
