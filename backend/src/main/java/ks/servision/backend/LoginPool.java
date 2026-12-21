package ks.servision.backend;

import java.time.Duration;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * The threads that run slow password and PIN hashing. The queue is bounded, so a flood is refused ({@link Busy},
 * answered 503 with Retry-After) instead of piling up, and work that waited longer than its caller was willing to
 * wait is dropped unrun ({@link Expired}) because nobody is listening for its answer any more.
 */
final class LoginPool implements AutoCloseable {
    /** The queue is full. */
    static final class Busy extends RuntimeException {
        Busy() {
            super("login queue full", null, false, false);
        }
    }

    /** The work waited in the queue longer than allowed and was not run. */
    static final class Expired extends RuntimeException {
        Expired() {
            super("login work expired in the queue", null, false, false);
        }
    }

    private final ThreadPoolExecutor executor;

    LoginPool(int threads, int queueCapacity) {
        this.executor = new ThreadPoolExecutor(threads, threads, 0, TimeUnit.MILLISECONDS,
                new ArrayBlockingQueue<>(queueCapacity), r -> {
                    Thread t = new Thread(r, "servision-login");
                    t.setDaemon(true);
                    return t;
                }, new ThreadPoolExecutor.AbortPolicy());
    }

    /** Queues {@code work}; throws {@link Busy} if the queue is full. */
    <T> CompletionStage<T> submit(Callable<T> work, Duration maxQueueWait) {
        CompletableFuture<T> result = new CompletableFuture<>();
        long deadline = System.nanoTime() + maxQueueWait.toNanos();
        try {
            executor.execute(() -> {
                if (result.isDone()) return;
                if (System.nanoTime() - deadline > 0) {
                    result.completeExceptionally(new Expired());
                    return;
                }
                try {
                    result.complete(work.call());
                } catch (Throwable t) {
                    result.completeExceptionally(t);
                }
            });
        } catch (RejectedExecutionException e) {
            throw new Busy();
        }
        return result;
    }

    int queued() {
        return executor.getQueue().size();
    }

    @Override
    public void close() {
        executor.shutdownNow();
    }
}
