package ks.servision.backend;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.regex.Pattern;

/**
 * The reverse proxies whose {@code X-Forwarded-For} we believe ({@code SERVISION_TRUSTED_PROXIES}, a comma-separated
 * list of CIDRs; a bare address is a single host). The login and pairing limiters key on the client address. Behind
 * a proxy every TCP peer is the proxy, so the header is needed; but any client can send it, so it is only read when
 * the TCP peer is a listed proxy, and then from the right: each trusted proxy appends the address it saw, so the
 * last hop that is not itself a trusted proxy is the client as seen by our own infrastructure. Anything to its left
 * is whatever the client claimed, and is ignored. With no list configured the header is never used.
 */
final class TrustedProxies {
    static final TrustedProxies NONE = new TrustedProxies(List.of());

    private static final Pattern IPV4 = Pattern.compile("\\d{1,3}(\\.\\d{1,3}){3}");
    private static final Pattern IPV6 = Pattern.compile("[0-9A-Fa-f:.]{2,45}");

    private record Cidr(byte[] network, int prefix) {
        boolean contains(byte[] address) {
            if (address.length != network.length) return false;
            int full = prefix / 8;
            for (int i = 0; i < full; i++) if (address[i] != network[i]) return false;
            int rest = prefix % 8;
            if (rest == 0) return true;
            int mask = 0xFF << (8 - rest) & 0xFF;
            return (address[full] & mask) == (network[full] & mask);
        }
    }

    private final List<Cidr> cidrs;

    private TrustedProxies(List<Cidr> cidrs) {
        this.cidrs = cidrs;
    }

    /** Null, blank or an empty list: nothing is trusted. A malformed entry stops the server from starting. */
    static TrustedProxies parse(String raw) {
        if (raw == null || raw.isBlank()) return NONE;
        List<Cidr> out = new ArrayList<>();
        for (String entry : Arrays.stream(raw.split(",")).map(String::trim).filter(e -> !e.isEmpty()).toList()) {
            out.add(cidr(entry));
        }
        return out.isEmpty() ? NONE : new TrustedProxies(List.copyOf(out));
    }

    private static Cidr cidr(String entry) {
        String host = entry;
        Integer prefix = null;
        int slash = entry.indexOf('/');
        if (slash >= 0) {
            host = entry.substring(0, slash);
            try {
                prefix = Integer.parseInt(entry.substring(slash + 1));
            } catch (NumberFormatException e) {
                throw bad(entry);
            }
        }
        byte[] address = literal(host);
        if (address == null) throw bad(entry);
        int max = address.length * 8;
        if (prefix == null) prefix = max;
        if (prefix < 0 || prefix > max) throw bad(entry);
        return new Cidr(address, prefix);
    }

    private static IllegalStateException bad(String entry) {
        return new IllegalStateException("SERVISION_TRUSTED_PROXIES: '" + entry + "' is not an IP address or CIDR");
    }

    boolean isEmpty() {
        return cidrs.isEmpty();
    }

    boolean trusts(InetAddress address) {
        byte[] bytes = address.getAddress();
        return cidrs.stream().anyMatch(c -> c.contains(bytes));
    }

    /**
     * The address the limiters should charge. {@code peer} is the TCP peer's address text (or "unknown"),
     * {@code forwardedFor} the values of every {@code X-Forwarded-For} header in order.
     */
    String clientAddress(String peer, List<String> forwardedFor) {
        if (cidrs.isEmpty() || forwardedFor.isEmpty()) return peer;
        InetAddress peerAddress = address(peer);
        if (peerAddress == null || !trusts(peerAddress)) return peer;
        List<String> hops = new ArrayList<>();
        for (String header : forwardedFor) {
            for (String hop : header.split(",")) hops.add(hop.trim());
        }
        // from the right: skip our own proxies, the first other hop is the client
        for (int i = hops.size() - 1; i >= 0; i--) {
            InetAddress hop = address(hops.get(i));
            if (hop == null) return peer; // not an address: the proxy chain is not what we think, charge the peer
            if (!trusts(hop) || i == 0) return hop.getHostAddress();
        }
        return peer;
    }

    /** An IP literal (with an optional port or brackets), never a host name: no DNS lookup happens here. */
    private static InetAddress address(String text) {
        String host = text.trim();
        if (host.startsWith("[")) {
            int end = host.indexOf(']');
            if (end < 0) return null;
            host = host.substring(1, end);
        } else if (host.indexOf(':') >= 0 && host.indexOf(':') == host.lastIndexOf(':')) {
            host = host.substring(0, host.indexOf(':')); // a.b.c.d:port
        }
        byte[] bytes = literal(host);
        if (bytes == null) return null;
        try {
            return InetAddress.getByAddress(bytes);
        } catch (UnknownHostException e) {
            return null;
        }
    }

    private static byte[] literal(String host) {
        // checked here so that nothing which is not a literal reaches getByName, which would ask DNS
        boolean v4 = IPV4.matcher(host).matches() && Arrays.stream(host.split("\\.")).allMatch(o -> Integer.parseInt(o) <= 255);
        if (v4 || (host.indexOf(':') >= 0 && IPV6.matcher(host).matches())) {
            try {
                return InetAddress.getByName(host).getAddress(); // a literal: no lookup
            } catch (UnknownHostException e) {
                return null;
            }
        }
        return null;
    }
}
