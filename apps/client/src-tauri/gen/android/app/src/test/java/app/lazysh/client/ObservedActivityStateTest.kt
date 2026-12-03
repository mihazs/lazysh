package app.lazysh.client

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.TimeUnit

class ObservedActivityStateTest {
    @Test fun waitsThroughStartedUntilResumed() {
        var at = 0L
        val states = listOf("STARTED", "RESUMED").iterator()
        assertTrue(awaitActivityState("RESUMED", TimeUnit.MILLISECONDS.toNanos(100), { at },
            { at += TimeUnit.MILLISECONDS.toNanos(it) }) { states.next() })
    }
    @Test fun unavailableOrLateSamplesCannotProveResume() {
        var at = 0L
        val deadline = TimeUnit.MILLISECONDS.toNanos(100)
        assertFalse(awaitActivityState<String>("RESUMED", deadline, { at }, {}) { null })
        assertFalse(awaitActivityState("RESUMED", deadline, { at }, {}) { at = deadline; "RESUMED" })
    }
    @Test fun neverResumedTimesOutAndStoppedIsDistinct() {
        var at = 0L
        val deadline = TimeUnit.MILLISECONDS.toNanos(100)
        assertFalse(awaitActivityState("RESUMED", deadline, { at },
            { at += TimeUnit.MILLISECONDS.toNanos(it) }) { "CREATED" })
        at = 0
        assertTrue(awaitActivityState("CREATED", deadline, { at }, {}) { "CREATED" })
    }
}
