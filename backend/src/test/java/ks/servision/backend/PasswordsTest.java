package ks.servision.backend;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

class PasswordsTest {
    @Test
    void hashCarriesAlgorithmIterationsSaltAndHash() {
        String h = Passwords.hash("correct horse");
        String[] parts = h.split("\\$");
        assertEquals(4, parts.length);
        assertEquals("pbkdf2-sha256", parts[0]);
        assertTrue(Integer.parseInt(parts[1]) >= 310_000, parts[1]);
        assertEquals(16, java.util.Base64.getDecoder().decode(parts[2]).length, "16-byte salt");
        assertEquals(32, java.util.Base64.getDecoder().decode(parts[3]).length);
    }

    @Test
    void rightSecretVerifiesWrongOnesDoNot() {
        String h = Passwords.hash("correct horse");
        assertTrue(Passwords.verify("correct horse", h));
        assertFalse(Passwords.verify("correct horsf", h));
        assertFalse(Passwords.verify("", h));
    }

    @Test
    void everyHashHasItsOwnSalt() {
        assertNotEquals(Passwords.hash("same"), Passwords.hash("same"));
    }

    @Test
    void oldIterationCountsStillVerifyBecauseTheyTravelWithTheHash() {
        byte[] salt = new byte[16];
        String old = Passwords.hashWithSalt("pw", salt, 1_000);
        assertTrue(old.contains("$1000$"));
        assertTrue(Passwords.verify("pw", old));
        assertFalse(Passwords.verify("px", old));
    }

    @Test
    void malformedHashesNeverVerify() {
        assertFalse(Passwords.verify("pw", null));
        assertFalse(Passwords.verify("pw", ""));
        assertFalse(Passwords.verify("pw", "plain"));
        assertFalse(Passwords.verify("pw", "md5$1$AAAA$AAAA"));
        assertFalse(Passwords.verify("pw", "pbkdf2-sha256$notanumber$AAAA$AAAA"));
        assertFalse(Passwords.verify("pw", "pbkdf2-sha256$0$AAAA$AAAA"));
        assertFalse(Passwords.verify("pw", "pbkdf2-sha256$999999999$AAAA$AAAA"));
        assertFalse(Passwords.verify("pw", "pbkdf2-sha256$1000$!!!$!!!"));
        assertFalse(Passwords.verifyDummy("pw"));
    }
}
