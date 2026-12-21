package ks.servision.backend;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * AES-256-GCM for secrets at rest (TOTP seeds). The stored form is {@code v1:} plus Base64url of
 * {@code iv || ciphertext+tag}; the row's id is bound in as associated data, so a ciphertext copied to
 * another row does not decrypt.
 */
public final class SecretBox {
    /** Dev-only key, used when SERVISION_SEED=true and no SERVISION_SECRET_KEY is set. */
    static final byte[] DEV_KEY = sha256("servision-dev-secret-key");

    private static final String PREFIX = "v1:";
    private static final int IV_BYTES = 12;
    private static final int TAG_BITS = 128;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final SecretKeySpec key;

    public SecretBox(byte[] key) {
        if (key.length != 32) throw new IllegalArgumentException("the secret key must be 32 bytes");
        this.key = new SecretKeySpec(key, "AES");
    }

    /** Parses SERVISION_SECRET_KEY: Base64 (standard or URL-safe) of exactly 32 bytes. */
    public static SecretBox fromBase64(String value) {
        byte[] bytes;
        try {
            bytes = Base64.getMimeDecoder().decode(value.trim().replace('-', '+').replace('_', '/'));
        } catch (IllegalArgumentException e) {
            throw new IllegalStateException("SERVISION_SECRET_KEY is not valid Base64");
        }
        if (bytes.length != 32) {
            throw new IllegalStateException("SERVISION_SECRET_KEY must decode to 32 bytes, got " + bytes.length);
        }
        return new SecretBox(bytes);
    }

    public static SecretBox dev() {
        return new SecretBox(DEV_KEY);
    }

    public String encrypt(byte[] plain, byte[] aad) {
        try {
            byte[] iv = new byte[IV_BYTES];
            RANDOM.nextBytes(iv);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
            cipher.updateAAD(aad);
            byte[] ct = cipher.doFinal(plain);
            byte[] out = new byte[iv.length + ct.length];
            System.arraycopy(iv, 0, out, 0, iv.length);
            System.arraycopy(ct, 0, out, iv.length, ct.length);
            return PREFIX + Base64.getUrlEncoder().withoutPadding().encodeToString(out);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    /** Throws {@link GeneralSecurityException} for a wrong key, other row, tampering or a bad format. */
    public byte[] decrypt(String stored, byte[] aad) throws GeneralSecurityException {
        if (stored == null || !stored.startsWith(PREFIX)) throw new GeneralSecurityException("unknown format");
        byte[] in;
        try {
            in = Base64.getUrlDecoder().decode(stored.substring(PREFIX.length()));
        } catch (IllegalArgumentException e) {
            throw new GeneralSecurityException("bad encoding");
        }
        if (in.length <= IV_BYTES) throw new GeneralSecurityException("too short");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, in, 0, IV_BYTES));
        cipher.updateAAD(aad);
        return cipher.doFinal(in, IV_BYTES, in.length - IV_BYTES);
    }

    static byte[] sha256(String s) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }
}
