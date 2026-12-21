package ks.servision.backend;

import java.util.Map;
import java.util.Set;

/**
 * Table lifecycle rules, mirrored from packages/domain/src/table-state.ts. Keep the two in step:
 * the backend must only make transitions the domain allows (owner overrides excepted).
 */
final class TableStates {
    static final Set<String> ALL =
            Set.of("free", "seated", "attended", "ordered", "bill_requested", "away", "needs_clearing");

    private static final Map<String, Set<String>> TRANSITIONS = Map.of(
            "free", Set.of("seated"),
            "seated", Set.of("attended", "ordered", "away", "needs_clearing"),
            "attended", Set.of("ordered", "away", "needs_clearing"),
            "ordered", Set.of("attended", "bill_requested", "away", "needs_clearing"),
            "bill_requested", Set.of("away", "needs_clearing"),
            "away", Set.of("seated", "attended", "ordered", "bill_requested", "needs_clearing"),
            "needs_clearing", Set.of("free"));

    private TableStates() {}

    /** Whether {@code from -> to} is in the diagram; ignores away's memory. */
    static boolean isLegal(String from, String to) {
        return TRANSITIONS.getOrDefault(from, Set.of()).contains(to);
    }

    /** As {@link #isLegal}, plus: leaving away for anything but needs_clearing returns to {@code previous}. */
    static boolean canTransition(String from, String previous, String to) {
        if (!isLegal(from, to)) return false;
        if (from.equals("away") && !to.equals("needs_clearing")) return to.equals(previous);
        return true;
    }

    /** Entering these states closes the table's tab. */
    static boolean closesTab(String to) {
        return to.equals("needs_clearing") || to.equals("free");
    }
}
