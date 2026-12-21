package ks.servision.backend;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.security.GeneralSecurityException;
import java.util.Base64;
import java.util.Map;
import org.junit.jupiter.api.Test;

class SecretBoxTest {
    static final byte[] AAD = {1, 2, 3};

    @Test
    void roundTripsAndNeverRepeatsACiphertext() throws Exception {
        SecretBox box = SecretBox.dev();
        String a = box.encrypt("seed".getBytes(), AAD);
        String b = box.encrypt("seed".getBytes(), AAD);
        assertTrue(a.startsWith("v1:"));
        assertNotEquals(a, b, "fresh IV every time");
        assertArrayEquals("seed".getBytes(), box.decrypt(a, AAD));
    }

    @Test
    void wrongKeyOtherRowOrTamperingFails() {
        SecretBox box = SecretBox.dev();
        String stored = box.encrypt("seed".getBytes(), AAD);
        assertThrows(GeneralSecurityException.class, () -> new SecretBox(new byte[32]).decrypt(stored, AAD));
        assertThrows(GeneralSecurityException.class, () -> box.decrypt(stored, new byte[] {9}));
        byte[] raw = Base64.getUrlDecoder().decode(stored.substring(3));
        raw[raw.length - 1] ^= 1;
        String tampered = "v1:" + Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
        assertThrows(GeneralSecurityException.class, () -> box.decrypt(tampered, AAD));
        assertThrows(GeneralSecurityException.class, () -> box.decrypt("v2:abc", AAD));
        assertThrows(GeneralSecurityException.class, () -> box.decrypt("v1:AAAA", AAD));
        assertThrows(GeneralSecurityException.class, () -> box.decrypt(null, AAD));
    }

    @Test
    void keyMustBe32Bytes() {
        assertThrows(IllegalArgumentException.class, () -> new SecretBox(new byte[16]));
        String ok = Base64.getEncoder().encodeToString(new byte[32]);
        SecretBox.fromBase64(ok);
        assertThrows(IllegalStateException.class, () -> SecretBox.fromBase64(Base64.getEncoder().encodeToString(new byte[31])));
        assertThrows(IllegalStateException.class, () -> SecretBox.fromBase64("***"));
    }

    @Test
    void startupNeedsAKeyUnlessTheDevSeedIsOn() {
        var e = assertThrows(IllegalStateException.class, () -> AuthSettings.fromEnv(Map.of(), false));
        assertTrue(e.getMessage().contains("SERVISION_SECRET_KEY"), e.getMessage());
        assertThrows(IllegalStateException.class, () -> AuthSettings.fromEnv(Map.of("SERVISION_SECRET_KEY", " "), false));
        // the dev seed falls back to the fixed key; a real key still wins
        assertEquals(SecretBox.class, AuthSettings.fromEnv(Map.of(), true).secrets().getClass());
        String key = Base64.getEncoder().encodeToString(new byte[32]);
        assertEquals(30, AuthSettings.fromEnv(Map.of("SERVISION_SECRET_KEY", key), false).sessionTtl().toDays());
        assertEquals(7, AuthSettings.fromEnv(Map.of("SERVISION_SECRET_KEY", key, "SERVISION_SESSION_DAYS", "7"), false)
                .sessionTtl().toDays());
        assertEquals(12, AuthSettings.fromEnv(Map.of("SERVISION_SECRET_KEY", key), false).adminSessionTtl().toHours());
    }
}
