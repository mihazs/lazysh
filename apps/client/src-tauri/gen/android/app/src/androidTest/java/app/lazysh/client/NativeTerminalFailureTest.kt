package app.lazysh.client

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The fallback of a native session that fails to start (#2379), through the real UI. The core's `terminal_core_open` is made to refuse
 * with the debug-only `NativeCreateFailure` switch (the page cannot do it: Tauri's `__TAURI_INTERNALS__.invoke` is read-only). The case
 * then chooses Native and connects to the owned SSH host as a user does: the session must run xterm.js, Settings must name the failure
 * (the engine line and the Terminal engine note), and a later Native choice that starts must run on the surface and clear the record.
 * Whether Auto skips native afterwards is not asserted here: Native is not `autoEligible`, so Auto never picks it (Vitest holds the rule).
 */
@RunWith(AndroidJUnit4::class)
class NativeTerminalFailureTest {
    private val driver = NativeSessionDriver()
    private var previous: Boolean? = null
    private val failureNote = "#terminal-engine-native-failed"

    @Before fun theUnlockedPage() = driver.theUnlockedPage()

    @After fun leaveTheAppAsFound() {
        previous?.let { NativeCreateFailure.swap(it) }
        driver.leaveTheAppAsFound()
    }

    @Test fun aNativeSessionThatFailsToStartRunsXtermJsAndANativeStartThatWorksClearsTheRecord() {
        previous = NativeCreateFailure.swap(true)
        driver.chooseNative()
        driver.connect()
        val prompt = driver.fixture.getString("prompt").trim()
        driver.until("the xterm.js terminal the failed native start fell back to", 90,
            "(document.querySelector('.terminal-canvas .xterm-rows')?.textContent ?? '').includes(${driver.quoted(prompt)})")
        assertTrue("no native surface was placed", driver.ui { TerminalSurfaces.ids().isEmpty() })
        assertEquals("the page shows no native pane", "false", driver.js("Boolean(document.querySelector(${driver.quoted(driver.nativePane)}))"))

        driver.openTerminalSettings()
        driver.until("the failure named in Settings", 30, "Boolean(document.querySelector(${driver.quoted(failureNote)}))")
        assertTrue("the Terminal engine note names the failure: ${driver.text(failureNote)}", driver.text(failureNote).contains("forced native create failure"))
        assertTrue("the engine line names the failure: ${driver.text(".terminal-engine-line")}",
            driver.text(".terminal-engine-line").let { it.contains("xterm.js") && it.contains("forced native create failure") })
        driver.evidence.put("failureNote", driver.text(failureNote)).put("engineLine", driver.text(".terminal-engine-line"))
        driver.click("button[aria-label='Close Preferences']")

        // An explicit Native choice is never blocked by the record: with the switch off the same choice starts native and the record goes.
        driver.endSession()
        NativeCreateFailure.swap(false)
        driver.connectSavedHost()
        PageDriver.poll("the native pane after the failure is gone", 120) {
            driver.js("Boolean(document.querySelector(${driver.quoted(driver.nativePane)})) && !document.querySelector('.terminal-canvas .xterm-screen')").takeIf { it == "true" }
        }
        driver.session()
        driver.openTerminalSettings()
        driver.until("the engine choice answered", 30, "(() => { const r = document.querySelector(${driver.quoted(driver.native)}); return !!r && !r.disabled; })()")
        assertEquals("a native start that works clears the record", "false", driver.js("Boolean(document.querySelector(${driver.quoted(failureNote)}))"))
        driver.click("button[aria-label='Close Preferences']")
    }
}
