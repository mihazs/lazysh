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
}
