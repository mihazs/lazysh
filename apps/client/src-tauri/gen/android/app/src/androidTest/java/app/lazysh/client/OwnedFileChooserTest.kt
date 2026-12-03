package app.lazysh.client

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.StaleObjectException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class OwnedFileChooserTest {
    @Test fun staleClickIsRequeriedOnce() {
        var queries = 0
        var clicks = 0
        retryStaleClick {
            queries++
            if (queries == 1) throw StaleObjectException()
            clicks++
        }
        assertEquals(2, queries)
        assertEquals(1, clicks)
    }

    @Test fun repeatedStaleAndOtherFailuresPropagate() {
        var queries = 0
        assertThrows(StaleObjectException::class.java) {
            retryStaleClick { queries++; throw StaleObjectException() }
        }
        assertEquals(2, queries)
        queries = 0
        assertThrows(IllegalStateException::class.java) {
            retryStaleClick { queries++; error("failed before click") }
        }
        assertEquals(1, queries)
    }
}
