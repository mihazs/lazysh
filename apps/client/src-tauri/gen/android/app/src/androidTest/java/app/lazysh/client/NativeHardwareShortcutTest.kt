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
        driver.until("the owned SSH prompt", 90,
            "(document.querySelector('.terminal-canvas .xterm-rows')?.textContent ?? '').includes(${driver.quoted(prompt)})")
        driver.ui { activity -> assertTrue("the WebView accepts native focus", requireNotNull(EdgeGestureExclusion.webView(activity.window.decorView)).requestFocus()) }
        for ((key, view) in listOf(KeyEvent.KEYCODE_W to "workspaces", KeyEvent.KEYCODE_A to "agents")) {
            driver.act("(() => { const e = document.querySelector(${driver.quoted(editor)}); if (!e) return false; e.focus(); return document.activeElement === e; })()", "focus the terminal editor")
            shiftChord(key)
            driver.until("the $view navigation", 30, "Boolean(document.querySelector('.sidebar.sidebar-open[data-navigation=$view]'))")
            shiftChord(key)
            driver.until("the same owned SSH terminal after $view", 30,
                "!document.querySelector('.sidebar.sidebar-open') && window.__lz.visible(document.querySelector('.terminal-canvas')) && (document.querySelector('.terminal-canvas .xterm-rows')?.textContent ?? '').includes(${driver.quoted(prompt)})")
        }
    }

    private fun shiftChord(key: Int) {
        val now = android.os.SystemClock.uptimeMillis()
        val ctrl = KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON
        val flags = ctrl or KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON
        fun send(action: Int, key: Int, meta: Int) = driver.instrumentation.sendKeySync(KeyEvent(now, now, action, key, 0, meta))
        send(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_CTRL_LEFT, ctrl)
        send(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_SHIFT_LEFT, flags)
        send(KeyEvent.ACTION_DOWN, key, flags)
        send(KeyEvent.ACTION_UP, key, flags)
        send(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_SHIFT_LEFT, ctrl)
        send(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_CTRL_LEFT, 0)
    }
}
