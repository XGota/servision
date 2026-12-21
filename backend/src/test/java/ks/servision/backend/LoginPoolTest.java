package ks.servision.backend;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.time.Duration;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Test;

class LoginPoolTest {
    static final Duration LONG = Duration.ofMinutes(1);

    @Test
    void aFullQueueIsRefusedInsteadOfGrowing() throws Exception {
        try (LoginPool pool = new LoginPool(1, 2)) {
            CountDownLatch release = new CountDownLatch(1);
            CountDownLatch running = new CountDownLatch(1);
            CompletionStage<String> first = pool.submit(() -> {
                running.countDown();
                release.await();
                return "a";
            }, LONG);
            running.await();
            CompletionStage<String> b = pool.submit(() -> "b", LONG);
            CompletionStage<String> c = pool.submit(() -> "c", LONG);
            assertEquals(2, pool.queued());
            assertThrows(LoginPool.Busy.class, () -> pool.submit(() -> "d", LONG));
            release.countDown();
            assertEquals("a", first.toCompletableFuture().get(5, TimeUnit.SECONDS));
            assertEquals("b", b.toCompletableFuture().get(5, TimeUnit.SECONDS));
            assertEquals("c", c.toCompletableFuture().get(5, TimeUnit.SECONDS));
            // and there is room again
            assertEquals("e", pool.submit(() -> "e", LONG).toCompletableFuture().get(5, TimeUnit.SECONDS));
        }
    }

    @Test
    void workThatWaitedTooLongIsDroppedWithoutRunning() throws Exception {
        try (LoginPool pool = new LoginPool(1, 5)) {
            CountDownLatch release = new CountDownLatch(1);
            CountDownLatch running = new CountDownLatch(1);
            pool.submit(() -> {
                running.countDown();
                release.await();
                return "a";
            }, LONG);
            running.await();
            AtomicBoolean ran = new AtomicBoolean();
            CompletionStage<String> stale = pool.submit(() -> {
                ran.set(true);
                return "stale";
            }, Duration.ofMillis(50));
            CompletionStage<String> fresh = pool.submit(() -> "fresh", LONG);
            Thread.sleep(150);
            release.countDown();
            ExecutionException e = assertThrows(ExecutionException.class, () -> stale.toCompletableFuture().get(5, TimeUnit.SECONDS));
            assertInstanceOf(LoginPool.Expired.class, e.getCause());
            assertFalse(ran.get(), "the expired work never ran");
            assertEquals("fresh", fresh.toCompletableFuture().get(5, TimeUnit.SECONDS));
        }
    }

    @Test
    void failuresReachTheCaller() throws Exception {
        try (LoginPool pool = new LoginPool(1, 1)) {
            ExecutionException e = assertThrows(ExecutionException.class, () -> pool.submit(() -> {
                throw new java.sql.SQLException("boom");
            }, LONG).toCompletableFuture().get(5, TimeUnit.SECONDS));
            assertEquals("boom", e.getCause().getMessage());
        }
    }
}
