package app.lazysh.client

import java.util.concurrent.TimeUnit

/** An unavailable sample fails closed; no activity observation may succeed after the deadline. */
internal fun <T> awaitActivityState(expected: T, deadline: Long, now: () -> Long = System::nanoTime,
    pause: (Long) -> Unit = Thread::sleep, sample: (Long) -> T?): Boolean {
    while (true) {
        val remaining = deadline - now()
        if (remaining <= 0) return false
        val observed = sample(TimeUnit.NANOSECONDS.toMillis(remaining).coerceAtLeast(1)) ?: return false
        if (now() >= deadline) return false
        if (observed == expected) return true
        pause(TimeUnit.NANOSECONDS.toMillis(deadline - now()).coerceIn(1, 50))
    }
}
