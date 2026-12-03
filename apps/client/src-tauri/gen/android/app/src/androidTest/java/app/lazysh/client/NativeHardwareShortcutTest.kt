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

    @Test fun controlShiftWOpensWorkspacesFromTheTerminal() {
        driver.connect()
        val editor = ".terminal-canvas [data-terminal-editor]"
        val prompt = driver.fixture.getString("prompt").trim()
        driver.until("the owned SSH prompt", 90,
            "(document.querySelector('.terminal-canvas .xterm-rows')?.textContent ?? '').includes(${driver.quoted(prompt)})")
        driver.ui { activity -> assertTrue("the WebView accepts native focus", requireNotNull(EdgeGestureExclusion.webView(activity.window.decorView)).requestFocus()) }
        driver.act("(() => { const e = document.querySelector(${driver.quoted(editor)}); if (!e) return false; e.focus(); return document.activeElement === e; })()", "focus the terminal editor")
        val now = android.os.SystemClock.uptimeMillis()
        val ctrl = KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON
        val flags = ctrl or KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON
        fun send(action: Int, key: Int, meta: Int) = driver.instrumentation.sendKeySync(KeyEvent(now, now, action, key, 0, meta))
        send(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_CTRL_LEFT, ctrl)
        send(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_SHIFT_LEFT, flags)
        send(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_W, flags)
        send(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_W, flags)
        send(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_SHIFT_LEFT, ctrl)
        send(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_CTRL_LEFT, 0)
        driver.until("the Workspaces navigation", 30, "Boolean(document.querySelector('.sidebar.sidebar-open[data-navigation=workspaces]'))")
        driver.click("button[aria-label='Return to terminal']")
    }
}
