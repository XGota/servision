package ks.servision.backend;

import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

/**
 * Password and PIN hashing: PBKDF2-HMAC-SHA256 from the JDK. The encoded form
 * {@code pbkdf2-sha256$<iterations>$<salt>$<hash>} (Base64 without padding) carries its own parameters, so the
 * iteration count can be raised later and old hashes still verify.
 */
public final class Passwords {
    static final String ALGORITHM = "pbkdf2-sha256";
    static final int ITERATIONS = 310_000;
    private static final int MAX_ITERATIONS = 10_000_000;
    private static final int SALT_BYTES = 16;
    private static final int HASH_BYTES = 32;
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Base64.Encoder B64 = Base64.getEncoder().withoutPadding();
    private static final Base64.Decoder UNB64 = Base64.getDecoder();
    /** Verified against when the account does not exist, so unknown and wrong cost the same. */
    private static final String DUMMY = hash("dummy-credential-never-valid");

    private Passwords() {}

    public static String hash(String secret) {
        byte[] salt = new byte[SALT_BYTES];
        RANDOM.nextBytes(salt);
        return encode(ITERATIONS, salt, derive(secret, salt, ITERATIONS));
    }

    /** Constant-time check against an encoded hash. A null or malformed hash never verifies. */
    public static boolean verify(String secret, String encoded) {
        String[] parts = encoded == null ? new String[0] : encoded.split("\\$");
        if (parts.length != 4 || !parts[0].equals(ALGORITHM)) return false;
        try {
            int iterations = Integer.parseInt(parts[1]);
            if (iterations < 1 || iterations > MAX_ITERATIONS) return false;
            byte[] salt = UNB64.decode(parts[2]);
            byte[] expected = UNB64.decode(parts[3]);
            if (salt.length == 0 || expected.length == 0) return false;
            return MessageDigest.isEqual(expected, derive(secret, salt, iterations, expected.length));
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    /** Burns the time of one verification: used when the account is unknown. Always false. */
    public static boolean verifyDummy(String secret) {
        verify(secret, DUMMY);
        return false;
    }

    static String hashWithSalt(String secret, byte[] salt, int iterations) {
        return encode(iterations, salt, derive(secret, salt, iterations));
    }

    private static String encode(int iterations, byte[] salt, byte[] hash) {
        return ALGORITHM + "$" + iterations + "$" + B64.encodeToString(salt) + "$" + B64.encodeToString(hash);
    }

    private static byte[] derive(String secret, byte[] salt, int iterations) {
        return derive(secret, salt, iterations, HASH_BYTES);
    }

    private static byte[] derive(String secret, byte[] salt, int iterations, int bytes) {
        PBEKeySpec spec = new PBEKeySpec(secret.toCharArray(), salt, iterations, bytes * 8);
        try {
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        } finally {
            spec.clearPassword();
        }
    }
}
