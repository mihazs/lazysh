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

/** A paste-focus diagnostic is evidence, not the later strict focus/readback assertion. */
internal data class PasteFocusReadback(val value: String?, val dispatchConfirmed: Boolean, val elapsedMillis: Long)

internal fun observePasteFocusReadback(timeoutMillis: Long, dispatch: ((String) -> Unit) -> Boolean): PasteFocusReadback {
    val started = System.nanoTime()
    var dispatched = false
    val value = awaitWebViewReadback(timeoutMillis, true) { receive ->
        dispatch(receive).also { dispatched = it }
    }
    return PasteFocusReadback(value, dispatched, TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started))
}

/** The strict paste check reports only a known value/focus state, with no editor or clipboard contents. */
internal enum class PasteValueReadback {
    UNSAMPLED, FIELD_MISSING, MATCHED, FOCUSED_EMPTY, UNFOCUSED_EMPTY, FOCUSED_DIFFERENT, UNFOCUSED_DIFFERENT, INVALID;

    companion object {
        fun fromWebView(reply: String): PasteValueReadback = when (reply) {
            "\"field_missing\"" -> FIELD_MISSING
            "\"matched\"" -> MATCHED
            "\"focused_empty\"" -> FOCUSED_EMPTY
            "\"unfocused_empty\"" -> UNFOCUSED_EMPTY
            "\"focused_different\"" -> FOCUSED_DIFFERENT
            "\"unfocused_different\"" -> UNFOCUSED_DIFFERENT
            else -> INVALID
        }
    }
}
