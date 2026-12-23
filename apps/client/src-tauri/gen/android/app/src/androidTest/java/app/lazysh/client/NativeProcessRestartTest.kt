package app.lazysh.client

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The process-restart journey of the Android surface gate (G13, #1327). The two methods run in that order, each in its own
 * instrumentation process (`am instrument` kills the app between them), so the second one starts from what the app kept on the
 * device: the engine choice, the saved host and the trusted host key. A live session does not survive its process.
 */
@RunWith(AndroidJUnit4::class)
class NativeProcessRestartTest {
    private val driver = NativeSessionDriver()

    @Before fun theUnlockedPage() = driver.theUnlockedPage()

    @Test fun aNativeSessionIsOpenWhenTheProcessEnds() { with(driver) {
        try {
            answers(startNativeSession())
            evidence.put("pidBefore", android.os.Process.myPid())
            Evidence.record("native-process-restart-before", evidence)
        } catch (error: Throwable) {
            // Only a failed run gives the app back here: a passing one leaves the session open for the process to die with.
            leaveTheAppAsFound()
            throw error
        }
    } }

    @Test fun theSavedChoiceAndHostOpenANativeSessionAgain() { with(driver) {
        adoptSavedState()
        try {
            assertTrue("a new process holds no surface", ui { TerminalSurfaces.ids().isEmpty() })
            openTerminalSettings()
            until("Native still chosen", 60, "document.querySelector(${quoted(native)})?.checked === true")
            click("button[aria-label='Close Preferences']")
            connectSavedHost()
            until("the native pane on the page", 120, "Boolean(document.querySelector(${quoted(nativePane)}))")
            answers(session())
            evidence.put("pidAfter", android.os.Process.myPid())
            Evidence.record("native-process-restart", evidence)
        } finally {
            leaveTheAppAsFound()
        }
    } }

    /** The shell's prompt is drawn on the surface, and a typed command is answered. */
    private fun NativeSessionDriver.answers(id: String) {
        val prompt = fixture.getString("prompt").trim()
        awaitRow(id, "the prompt") { it == prompt || it.startsWith(prompt) }
        awaitInk("the prompt") { ink(it) > 40 }
        typeIntoTheSurface(fixture.getString("challenge"))
        awaitRow(id, "the program's answer") { it == fixture.getString("expected") }
    }
}
