package app.lazysh.client

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** A bounded test-only WebView readback; only explicitly read-only polling may treat a missed callback as unavailable. */
internal fun awaitWebViewReadback(
    timeoutMillis: Long,
    unavailableIfCallbackMissed: Boolean,
    dispatch: ((String) -> Unit) -> Boolean,
): String? {
    val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMillis)
    val result = AtomicReference<String>()
    val completed = CountDownLatch(1)
    if (!dispatch { value -> result.set(value); completed.countDown() }) return null
    if (!completed.await((deadline - System.nanoTime()).coerceAtLeast(0), TimeUnit.NANOSECONDS)) {
        if (unavailableIfCallbackMissed) return null
        throw AssertionError("WebView evaluation timed out")
    }
    return result.get()
}
