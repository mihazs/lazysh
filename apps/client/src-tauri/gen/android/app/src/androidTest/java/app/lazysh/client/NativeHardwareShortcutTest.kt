package app.lazysh.client

import android.view.KeyEvent
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** Android key events through the real WebView, using an owned SSH session. */
@RunWith(AndroidJUnit4::class)
class NativeHardwareShortcutTest {
    private val driver = NativeSessionDriver()

    @Before fun start() = driver.theUnlockedPage()
    @After fun stop() = driver.leaveTheAppAsFound()

    @Test fun controlShiftNavigationTogglesFromTheTerminal() {
        driver.connect()
        val editor = ".terminal-canvas [data-terminal-editor]"
        val prompt = driver.fixture.getString("prompt").trim()
        awaitPrompt()
        focusWebView()
        for ((key, view) in listOf(KeyEvent.KEYCODE_W to "workspaces", KeyEvent.KEYCODE_A to "agents")) {
            driver.act("(() => { const e = document.querySelector(${driver.quoted(editor)}); if (!e) return false; e.focus(); return document.activeElement === e; })()", "focus the terminal editor")
            shiftChord(key)
            driver.until("the $view navigation", 30, "Boolean(document.querySelector('.sidebar.sidebar-open[data-navigation=$view]'))")
            shiftChord(key)
            driver.until("the same owned SSH terminal after $view", 30,
                "!document.querySelector('.sidebar.sidebar-open') && window.__lz.visible(document.querySelector('.terminal-canvas')) && (document.querySelector('.terminal-canvas .xterm-rows')?.textContent ?? '').includes(${driver.quoted(prompt)})")
        }
    }

    @Test fun unshiftedSessionShortcutsActFromOutsideTheTerminal() {
        driver.connect()
        awaitPrompt()
        focusWebView()
        driver.connectSavedHost(ready = "false")
        val current = "[...document.querySelectorAll('.session-choice')].findIndex(e => e.getAttribute('aria-current') === 'true')"
        // Ctrl+O lists the open sessions and marks the active one; Escape closes it.
        fun awaitActive(index: Int, count: Int = 2) {
            outsideChord(KeyEvent.KEYCODE_O)
            driver.until("session ${index + 1} of $count in the Ctrl+O switcher", 60,
                "document.querySelectorAll('.session-choice').length === $count && $current === $index")
            driver.until("focus inside the switcher", 30, "Boolean(document.activeElement?.closest('[role=dialog]'))")
            escape(".session-switcher")
        }
        driver.until("the second connection to finish", 90, "!document.querySelector('[role=dialog], .sidebar.sidebar-open')")
        awaitActive(1)
        // Every digit reaches the page as Ctrl+digit; 1 and 2 select their session, 3 to 9 have none and change nothing.
        driver.js("(() => { window.__lzKeys = ''; window.addEventListener('keydown', e => { if (e.ctrlKey && /^[1-9]$/.test(e.key)) window.__lzKeys += e.key; }, true); return true; })()")
        outsideChord(KeyEvent.KEYCODE_1)
        awaitActive(0)
        outsideChord(KeyEvent.KEYCODE_2)
        awaitActive(1)
        for (key in KeyEvent.KEYCODE_3..KeyEvent.KEYCODE_9) outsideChord(key)
        driver.until("Ctrl+1 to Ctrl+9 in the page", 30, "window.__lzKeys === '123456789'")
        awaitActive(1)
        outsideChord(KeyEvent.KEYCODE_N)
        driver.until("the Ctrl+N connection palette", 30, "Boolean(document.querySelector('.command-palette'))")
        escape(".command-palette")
        // Ctrl+W closes the active session; the teardown ends the one that is left, as after any single connection.
        outsideChord(KeyEvent.KEYCODE_W)
        awaitActive(0, count = 1)
    }

    private fun awaitPrompt() {
        val prompt = driver.fixture.getString("prompt").trim()
        driver.until("the owned SSH prompt", 90,
            "(document.querySelector('.terminal-canvas .xterm-rows')?.textContent ?? '').includes(${driver.quoted(prompt)})")
    }

    private fun focusWebView() = driver.ui { activity ->
        assertTrue("the WebView accepts native focus", requireNotNull(EdgeGestureExclusion.webView(activity.window.decorView)).requestFocus())
    }

    /** A Ctrl chord with nothing editable focused, where the app's unshifted shortcuts apply. */
    private fun outsideChord(key: Int) {
        driver.act("(() => { document.activeElement?.blur(); return !document.activeElement || document.activeElement === document.body; })()", "leave the terminal")
        chord(key, shift = false)
    }

    private fun escape(dialog: String) {
        driver.instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_ESCAPE)
        driver.until("$dialog closed", 30, "!document.querySelector('$dialog')")
    }

    private fun shiftChord(key: Int) = chord(key, shift = true)

    private fun chord(key: Int, shift: Boolean) {
        val now = android.os.SystemClock.uptimeMillis()
        val ctrl = KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON
        val flags = if (shift) ctrl or KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON else ctrl
        fun send(action: Int, key: Int, meta: Int) = driver.instrumentation.sendKeySync(KeyEvent(now, now, action, key, 0, meta))
        send(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_CTRL_LEFT, ctrl)
        if (shift) send(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_SHIFT_LEFT, flags)
        send(KeyEvent.ACTION_DOWN, key, flags)
        send(KeyEvent.ACTION_UP, key, flags)
        if (shift) send(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_SHIFT_LEFT, ctrl)
        send(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_CTRL_LEFT, 0)
    }
}
