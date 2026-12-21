package ks.servision.backend;

import java.nio.ByteBuffer;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.OptionalLong;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * RFC 6238 time-based one-time passwords: HMAC-SHA1, 30-second steps, 6 digits (RFC 4226 truncation).
 * Run it to print the current code of a Base32 secret (default: the dev seed's admin secret):
 * {@code mvn -q compile exec:java -Dexec.mainClass=ks.servision.backend.Totp [-Dexec.args=BASE32SECRET]}.
 */
public final class Totp {
    static final int STEP_SECONDS = 30;
    static final int DIGITS = 6;
    /** The dev admin's secret: the RFC 6238 test key "12345678901234567890". */
    public static final String DEV_SECRET_BASE32 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

    private Totp() {}

    public static long step(Instant at) {
        return Math.floorDiv(at.getEpochSecond(), STEP_SECONDS);
    }

    public static String code(byte[] secret, long step) {
        return code(secret, step, DIGITS);
    }

    static String code(byte[] secret, long step, int digits) {
        try {
            Mac mac = Mac.getInstance("HmacSHA1");
            mac.init(new SecretKeySpec(secret, "HmacSHA1"));
            byte[] h = mac.doFinal(ByteBuffer.allocate(8).putLong(step).array());
            int offset = h[h.length - 1] & 0x0f;
            int bin = ((h[offset] & 0x7f) << 24) | ((h[offset + 1] & 0xff) << 16)
                    | ((h[offset + 2] & 0xff) << 8) | (h[offset + 3] & 0xff);
            int mod = 1;
            for (int i = 0; i < digits; i++) mod *= 10;
            return String.format("%0" + digits + "d", bin % mod);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    /**
     * The step whose code equals {@code submitted}, looking one step either side of {@code at} and
     * only at steps after {@code lastUsedStep} (replay). Every candidate is compared, in constant time.
     */
    public static OptionalLong match(byte[] secret, String submitted, Instant at, Long lastUsedStep) {
        long now = step(at);
        byte[] given = submitted.getBytes(java.nio.charset.StandardCharsets.UTF_8);
        long found = -1;
        for (long s = now - 1; s <= now + 1; s++) {
            boolean equal = MessageDigest.isEqual(given, code(secret, s).getBytes(java.nio.charset.StandardCharsets.UTF_8));
            if (equal && (lastUsedStep == null || s > lastUsedStep)) found = s;
        }
        return found < 0 ? OptionalLong.empty() : OptionalLong.of(found);
    }

    public static byte[] base32Decode(String s) {
        String alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
        String in = s.replace("=", "").replace(" ", "").toUpperCase();
        ByteBuffer out = ByteBuffer.allocate(in.length() * 5 / 8);
        int buffer = 0;
        int bits = 0;
        for (char ch : in.toCharArray()) {
            int v = alphabet.indexOf(ch);
            if (v < 0) throw new IllegalArgumentException("not Base32: " + ch);
            buffer = (buffer << 5) | v;
            bits += 5;
            if (bits >= 8) {
                out.put((byte) ((buffer >> (bits - 8)) & 0xff));
                bits -= 8;
            }
        }
        return out.array();
    }

    public static void main(String[] args) {
        byte[] secret = base32Decode(args.length > 0 ? args[0] : DEV_SECRET_BASE32);
        long step = step(Instant.now());
        System.out.println(code(secret, step));
    }
}
