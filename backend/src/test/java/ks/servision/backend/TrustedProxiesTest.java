package ks.servision.backend;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import org.junit.jupiter.api.Test;

class TrustedProxiesTest {
    final TrustedProxies proxies = TrustedProxies.parse("10.0.0.0/8, 192.168.1.5, 2001:db8::/32");

    @Test
    void takesTheLastHopThatIsNotATrustedProxy() {
        assertEquals("203.0.113.9", proxies.clientAddress("10.0.0.2", List.of("203.0.113.9")));
        // the client claimed 1.1.1.1; our proxy at 10.0.0.2 saw 203.0.113.9; another proxy added its own address
        assertEquals("203.0.113.9", proxies.clientAddress("10.0.0.3", List.of("1.1.1.1, 203.0.113.9, 10.0.0.2")));
        // several headers count as one list, in order
        assertEquals("203.0.113.9", proxies.clientAddress("10.0.0.3", List.of("1.1.1.1", "203.0.113.9, 192.168.1.5")));
    }

    @Test
    void ignoresTheHeaderFromAPeerThatIsNotTrusted() {
        assertEquals("198.51.100.4", proxies.clientAddress("198.51.100.4", List.of("203.0.113.9")));
        assertEquals("10.0.0.2", TrustedProxies.NONE.clientAddress("10.0.0.2", List.of("203.0.113.9")));
    }

    @Test
    void fallsBackToThePeerOrTheLeftmostHop() {
        assertEquals("10.0.0.2", proxies.clientAddress("10.0.0.2", List.of()));
        assertEquals("10.0.0.2", proxies.clientAddress("10.0.0.2", List.of("not-an-address")));
        assertEquals("10.0.0.2", proxies.clientAddress("10.0.0.2", List.of("1.1.1.1, garbage")));
        // every hop is one of ours: the leftmost is the best answer there is
        assertEquals("10.1.1.1", proxies.clientAddress("10.0.0.2", List.of("10.1.1.1, 10.0.0.9")));
    }

    @Test
    void understandsIpv6PortsAndBrackets() {
        assertEquals("2001:db8:0:0:0:0:0:1", TrustedProxies.parse("::1").clientAddress("0:0:0:0:0:0:0:1", List.of("2001:db8::1")));
        assertEquals("2001:db8:0:0:0:0:0:1", proxies.clientAddress("2001:db8::7", List.of("[2001:db8::1]:443")));
        assertEquals("203.0.113.9", proxies.clientAddress("10.0.0.2", List.of("203.0.113.9:5555")));
    }

    @Test
    void cidrBoundariesAreExact() {
        TrustedProxies p = TrustedProxies.parse("172.16.0.0/12");
        assertEquals("1.2.3.4", p.clientAddress("172.31.255.255", List.of("1.2.3.4")));
        assertEquals("172.32.0.1", p.clientAddress("172.32.0.1", List.of("1.2.3.4")));
        assertTrue(TrustedProxies.parse(" ").isEmpty());
        assertTrue(TrustedProxies.parse(null).isEmpty());
    }

    @Test
    void aMalformedEntryRefusesToStart() {
        for (String bad : List.of("10.0.0.0/33", "banana", "10.0.0/8", "300.1.1.1", "10.0.0.0/x", "::1/129")) {
            assertThrows(IllegalStateException.class, () -> TrustedProxies.parse(bad), bad);
        }
    }
}
