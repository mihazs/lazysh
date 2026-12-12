package app.lazysh.client

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class WebViewReadbackTest {
    @Test
    fun missedReadOnlyCallbackIsUnavailableAndCannotSupplyALaterSample() {
        var oldCallback: ((String) -> Unit)? = null
        assertNull(awaitWebViewReadback(1, true) { receive -> oldCallback = receive; true })
        assertEquals("new", awaitWebViewReadback(10, true) { receive ->
            oldCallback?.invoke("stale")
            receive("new")
            true
        })
    }

    @Test
    fun strictEvaluationStillFailsWhenItsCallbackIsMissing() {
        val error = assertThrows(AssertionError::class.java) {
            awaitWebViewReadback(1, false) { true }
        }
        assertEquals("WebView evaluation timed out", error.message)
        assertEquals("ok", awaitWebViewReadback(10, false) { receive -> receive("ok"); true })
        assertNull(awaitWebViewReadback(10, false) { false })
    }
    @Test
    fun optionalPasteFocusEvidenceDoesNotAbortStrictValidationWhenItsCallbackIsLate() {
        var oldCallback: ((String) -> Unit)? = null
        val missed = observePasteFocusReadback(1) { receive -> oldCallback = receive; true }
        assertNull(missed.value)
        assertEquals(true, missed.dispatchConfirmed)
        val unavailable = observePasteFocusReadback(1) { false }
        assertNull(unavailable.value)
        assertEquals(false, unavailable.dispatchConfirmed)
        val strict = awaitWebViewReadback(10, false) { receive ->
            oldCallback?.invoke("late")
            receive("focused")
            true
        }
        assertEquals("focused", strict)
        val seen = observePasteFocusReadback(10) { receive -> receive("state"); true }
        assertEquals("state", seen.value)
        assertEquals(true, seen.dispatchConfirmed)
    }
}
