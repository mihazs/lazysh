package app.lazysh.client

import android.graphics.Rect
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** A bounded emulator observation, not a physical-device or per-app GPU benchmark. */
@RunWith(AndroidJUnit4::class)
class NativeScrollFrameTest {
    private val driver = NativeSessionDriver()
    @Before fun start() = driver.theUnlockedPage()
    @After fun stop() = driver.leaveTheAppAsFound()

    private class Finger(private val bounds: Rect) {
        private val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        private val downTime = SystemClock.uptimeMillis()
        private val x = bounds.centerX().toFloat()
        var position = 0.0
            private set

        fun event(action: Int, fraction: Double) {
            val y = bounds.top + (bounds.height() * fraction).toFloat()
            // The tool type is what makes the WebView call it a finger: left unknown, the page also takes it for a mouse drag.
            val pointer = MotionEvent.PointerProperties().also { it.id = 0; it.toolType = MotionEvent.TOOL_TYPE_FINGER }
            val at = MotionEvent.PointerCoords().also { it.x = x; it.y = y; it.pressure = 1f; it.size = 1f }
            val motion = MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), action, 1, arrayOf(pointer), arrayOf(at),
                0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0)
            try { assertTrue("Android accepted the owned touch event", automation.injectInputEvent(motion, true)) }
            finally { motion.recycle() }
            position = fraction
        }

        fun move(end: Double) {
            val start = position
            repeat(12) { step ->
                event(MotionEvent.ACTION_MOVE, start + (end - start) * (step + 1) / 12)
                SystemClock.sleep(16)
            }
        }
    }

    private fun hideKeyboard() {
        val editor = driver.terminalEditor()
        driver.ui { activity ->
            if (!editor.hasFocus()) assertTrue("The native editor can take focus", editor.requestFocus())
            SoftKeyboard.set(activity.window, false)
        }
        PageDriver.poll("the guest keyboard to hide without blurring the editor", 15) {
            driver.ui { activity ->
                true.takeIf { !SoftKeyboard.visible(activity.window) && editor.hasFocus() }
            }
        }
    }

    /** The placed native surface under the guest's own AOSP keyboard: what a case reads before, during and after it shows. */
    private inner class Guest(val session: String) {
        val surface = checkNotNull(driver.surfaceView())
        private val editor = driver.terminalEditor()
        private val device = UiDevice.getInstance(driver.instrumentation)
        val imePackage = String(driver.shell("settings get secure default_input_method")).trim().substringBefore('/')

        init { assertTrue("The owned AOSP LatinIME is selected", imePackage == "com.android.inputmethod.latin") }

        fun state() = JSONObject(driver.invoke("terminal_core_snapshot", session)).getJSONObject("state")

        fun bounds() = driver.ui {
            val at = IntArray(2).also(surface::getLocationOnScreen)
            Rect(at[0], at[1], at[0] + surface.width, at[1] + surface.height)
        }

        fun imeBottom() = driver.ui { activity ->
            val ime = WindowInsetsCompat.Type.ime()
            val insets = ViewCompat.getRootWindowInsets(activity.window.decorView)
            if (insets?.isVisible(ime) == true) insets.getInsets(ime).bottom else 0
        }

        fun showKeyboard(rows: Int, height: Int): JSONObject {
            driver.ui { activity ->
                assertTrue("The native editor retains focus during the drag", editor.hasFocus())
                SoftKeyboard.set(activity.window, true)
            }
            return PageDriver.poll("visible AOSP keys, a shorter native surface, and fewer terminal rows", 15) {
                val current = state()
                current.takeIf { it.getInt("rows") < rows && bounds().height() < height && imeBottom() > 0 &&
                    (device.hasObject(By.pkg(imePackage).desc("Space")) ||
                        device.hasObject(By.pkg(imePackage).text("Space"))) }
            }
        }
    }

    /** The app's own cost per presented frame since the last read: the renderer thread's wall time, not GPU time. */
    private fun rendererCost(session: String): JSONObject {
        val micros = checkNotNull(NativeBenchmark.frameCosts(session)) { "The session has no renderer" }.sorted()
        assertTrue("the gesture presented at least ten frames", micros.size >= 10)
        fun percentile(p: Double) = micros[kotlin.math.ceil(micros.size * p).toInt() - 1]
        return JSONObject().put("scope", "app-renderer-thread-wall-time-per-presented-frame").put("samples", micros.size)
            .put("p50Us", percentile(0.50)).put("p95Us", percentile(0.95)).put("p99Us", percentile(0.99))
            .put("maxUs", micros.last()).put("framesUs", JSONArray(micros))
    }

    @Test fun touchDragCrossesAResizeWhileCompositorFramesAreMeasured() {
        val session = try { driver.startNativeSession() } catch (error: AssertionError) {
            val alert = driver.js("JSON.stringify([...document.querySelectorAll('[role=alert]')].map(node => node.textContent?.slice(0, 200)))")
            throw AssertionError("Native session did not start; alerts=$alert", error)
        }
        driver.typeIntoTheSurface("seq 1 1000")
        driver.awaitRow(session, "the owned scrollback", { it == "1000" })
        fun state() = JSONObject(driver.invoke("terminal_core_snapshot", session)).getJSONObject("state")
        // The whole screen: a finger moves one line per row height, too few lines for ten frames on the grid left above a keyboard.
        hideKeyboard()
        val before = state()
        val surface = checkNotNull(driver.surfaceView())
        val bounds = driver.ui { IntArray(2).also(surface::getLocationOnScreen).let { Rect(it[0], it[1], it[0] + surface.width, it[1] + surface.height) } }
        assertTrue("the native surface is tall enough for the gesture", bounds.height() > 120)
        val previous = driver.js("document.querySelector(${driver.quoted(driver.nativePane)}).style.maxHeight")
        val finger = Finger(bounds)
        driver.shell("dumpsys SurfaceFlinger --timestats -clear -enable")
        NativeBenchmark.frameCosts(session)
        var downSent = false
        var topBeforeResize = 0
        var topAfterResize = 0
        try {
            finger.event(MotionEvent.ACTION_DOWN, 0.10)
            downSent = true
            for (step in 1..40) {
                if (step == 20) {
                    topBeforeResize = state().getJSONObject("viewport").getInt("top")
                    assertTrue("the first half of the gesture scrolls", topBeforeResize < before.getJSONObject("viewport").getInt("top"))
                    driver.act("(() => { const pane = document.querySelector(${driver.quoted(driver.nativePane)}); if (!pane) return false; pane.style.maxHeight = (pane.getBoundingClientRect().height * 0.75) + 'px'; return true; })()", "resize the native pane while the finger is down")
                    val resized = PageDriver.poll("the native grid to resize", 15) { state().takeIf { it.getInt("rows") < before.getInt("rows") } }
                    topAfterResize = resized.getJSONObject("viewport").getInt("top")
                }
                finger.event(MotionEvent.ACTION_MOVE, 0.10 + 0.50 * step / 40)
                SystemClock.sleep(16)
            }
            finger.event(MotionEvent.ACTION_UP, 0.60)
            downSent = false
            val after = state()
            assertTrue("the gesture moved the scrollback viewport", after.getJSONObject("viewport").getInt("top") < topAfterResize)
            val dump = String(driver.shell("dumpsys SurfaceFlinger --timestats -dump"))
            val global = dump.substringBefore("displayRefreshRate = ")
            val histogram = Regex("frameDuration histogram is as below:\\s*\\n([^\\r\\n]+)").find(global)?.groupValues?.get(1)
                ?: error("SurfaceFlinger did not report a compositor frame-duration histogram")
            val buckets = Regex("(\\d+)ms=(\\d+)").findAll(histogram).map { it.groupValues[1].toInt() to it.groupValues[2].toInt() }.filter { it.second > 0 }.toList()
            val count = buckets.sumOf { it.second }
            assertTrue("the measured interval contains at least ten compositor frames", count >= 10)
            fun percentile(p: Double): Int {
                val target = kotlin.math.ceil(count * p).toInt()
                var seen = 0
                return buckets.first { (_, n) -> seen += n; seen >= target }.first
            }
            val evidence = JSONObject().put("scope", "whole-display-compositor-frame-duration")
                .put("samples", count).put("p50MsBucket", percentile(0.50)).put("p95MsBucket", percentile(0.95))
                .put("p99MsBucket", percentile(0.99)).put("beforeRows", before.getInt("rows"))
                .put("afterRows", after.getInt("rows")).put("beforeTop", before.getJSONObject("viewport").getInt("top"))
                .put("topBeforeResize", topBeforeResize).put("topAfterResize", topAfterResize)
                .put("afterTop", after.getJSONObject("viewport").getInt("top"))
                .put("histogram", JSONArray(buckets.map { JSONArray(listOf(it.first, it.second)) }))
            evidence.put("renderer", rendererCost(session))
            evidence.put("runId", InstrumentationRegistry.getArguments().getString("lazyshRunId"))
            Evidence.record("native-scroll-frames", evidence)
        } finally {
            if (downSent) runCatching { finger.event(MotionEvent.ACTION_CANCEL, 0.60) }
            driver.shell("dumpsys SurfaceFlinger --timestats -disable")
            driver.js("(() => { const pane = document.querySelector(${driver.quoted(driver.nativePane)}); if (pane) pane.style.maxHeight = $previous; return true; })()")
        }
    }

    @Test fun touchDragCrossesTheGuestKeyboardResize() {
        val session = driver.startNativeSession()
        driver.typeIntoTheSurface("seq 1 1000")
        driver.awaitRow(session, "the owned scrollback", { it == "1000" })
        val guest = Guest(session)
        fun top(state: JSONObject) = state.getJSONObject("viewport").getInt("top")
        var held: Finger? = null
        try {
            hideKeyboard()
            val before = guest.state()
            val originalBounds = guest.bounds()
            assertTrue("The native surface is tall enough for the drag", originalBounds.height() > 240)
            val finger = Finger(originalBounds)
            NativeBenchmark.frameCosts(session)
            finger.event(MotionEvent.ACTION_DOWN, 0.10)
            held = finger
            finger.move(0.24)
            val beforeResize = PageDriver.poll("the held finger to scroll before the keyboard opens", 5) {
                guest.state().takeIf { top(it) < top(before) }
            }
            val withKeyboard = guest.showKeyboard(before.getInt("rows"), originalBounds.height())
            val resizedBounds = guest.bounds()
            assertTrue("The remainder of the drag stays over the same native surface",
                driver.surfaceView() === guest.surface && resizedBounds.contains(
                    originalBounds.centerX(), originalBounds.top + (originalBounds.height() * 0.38).toInt()))
            assertTrue("The viewport stays anchored while no finger motion occurs", top(withKeyboard) == top(beforeResize))
            finger.move(0.38)
            val after = PageDriver.poll("the same held finger to scroll after the keyboard opens", 5) {
                guest.state().takeIf { top(it) < top(withKeyboard) }
            }
            val finalImeBottom = guest.imeBottom()
            assertTrue("The real keyboard remains visible after scrolling", finalImeBottom > 0)
            finger.event(MotionEvent.ACTION_UP, finger.position)
            held = null
            Evidence.record("native-scroll-ime", JSONObject()
                .put("renderer", rendererCost(session))
                .put("runId", InstrumentationRegistry.getArguments().getString("lazyshRunId"))
                .put("keyboard", guest.imePackage).put("imeBottomPx", finalImeBottom)
                .put("beforeHeightPx", originalBounds.height()).put("afterHeightPx", resizedBounds.height())
                .put("beforeRows", before.getInt("rows")).put("afterRows", after.getInt("rows"))
                .put("viewportBefore", top(before)).put("viewportBeforeResize", top(beforeResize))
                .put("viewportAfterResize", top(withKeyboard)).put("viewportAfter", top(after)))
        } finally {
            held?.let { runCatching { it.event(MotionEvent.ACTION_CANCEL, it.position) } }
            driver.ui { activity -> SoftKeyboard.set(activity.window, false) }
        }
    }

    /**
     * tmux with its mouse on gets a report for every notch, at the point the page gives. A finger low on the screen is below the grid once
     * the keyboard shows: a report left at that point lands on the status line, where a wheel switches windows instead of scrolling.
     */
    @Test fun heldDragKeepsScrollingTmuxWhileTheGuestKeyboardOpensAndCloses() {
        val session = driver.startNativeSession()
        val guest = Guest(session)
        val nonce = driver.fixture.getString("nonce")
        require(nonce.matches(Regex("[a-f0-9]{32}"))) { "Invalid owned tmux socket nonce" }
        val mux = "tmux -L lazysh-scroll-$nonce"
        // Copy mode writes how far up the history the pane is at the right of its first row, whatever the pane's height.
        val position = Regex("\\[(\\d+)/\\d+]$")
        fun screen() = driver.coreText(session).lines().map(String::trim)
        /** Lines tmux is scrolled up, once its status line is the last row of the grid the core has now; 0 outside copy mode. */
        fun drawn(): Int? {
            val rows = guest.state().getInt("rows")
            val lines = screen()
            if (lines.indexOfLast(String::isNotEmpty) != rows - 1 || !lines[rows - 1].startsWith("[scroll]")) return null
            return position.find(lines.first())?.groupValues?.get(1)?.toInt() ?: 0
        }
        /** The same, once it holds for half a second: tmux has finished redrawing. */
        fun settled(what: String): Int {
            var last: Int? = null
            return PageDriver.poll("tmux to settle $what", 30) {
                SystemClock.sleep(500)
                val offset = drawn()
                offset.takeIf { it == last }.also { last = offset }
            }
        }
        var held: Finger? = null
        try {
            // The server leaves with its client: ending the connection is the cleanup, whatever mode the pane is in.
            driver.typeIntoTheSurface("SHELL=/bin/sh $mux -f /dev/null new-session -s scroll \\; set-option -g mouse on \\; set-option -g destroy-unattached on")
            driver.awaitRow(session, "the owned tmux status line", { it.startsWith("[scroll]") })
            driver.typeIntoTheSurface("seq 1 1000")
            driver.awaitRow(session, "the owned tmux history", { it == "1000" })
            hideKeyboard()
            val before = guest.state()
            val originalBounds = guest.bounds()
            var offset = settled("before the drag")
            val finger = Finger(originalBounds)
            finger.event(MotionEvent.ACTION_DOWN, 0.70)
            held = finger
            val evidence = JSONObject().put("keyboard", guest.imePackage).put("beforeRows", before.getInt("rows")).put("offsetBefore", offset)
            fun scrollsOn(what: String, to: Double) {
                val from = offset
                finger.move(to)
                PageDriver.poll("the held finger to scroll tmux $what, from $from lines up", 10) { drawn()?.takeIf { it > from } }
                offset = settled(what)
                evidence.put("offset $what", offset)
            }
            scrollsOn("before the keyboard", 0.78)
            val withKeyboard = guest.showKeyboard(before.getInt("rows"), originalBounds.height())
            offset = settled("with the keyboard open")
            evidence.put("keyboardRows", withKeyboard.getInt("rows")).put("offsetAfterOpening", offset)
            assertTrue("The held finger is now below the shorter surface",
                originalBounds.top + originalBounds.height() * 0.70 > guest.bounds().bottom)
            scrollsOn("with the keyboard open", 0.86)
            driver.ui { activity -> SoftKeyboard.set(activity.window, false) }
            PageDriver.poll("the grid to grow back", 15) { guest.state().takeIf { it.getInt("rows") == before.getInt("rows") } }
            offset = settled("after the keyboard closes")
            evidence.put("offsetAfterClosing", offset)
            scrollsOn("after the keyboard", 0.94)
            finger.event(MotionEvent.ACTION_UP, finger.position)
            held = null
            Evidence.record("native-scroll-tmux-ime",
                evidence.put("runId", InstrumentationRegistry.getArguments().getString("lazyshRunId")))
        } catch (error: AssertionError) {
            throw AssertionError("${error.message}; rows=${guest.state().getInt("rows")} screen=${screen()}", error)
        } finally {
            held?.let { runCatching { it.event(MotionEvent.ACTION_CANCEL, it.position) } }
            driver.ui { activity -> SoftKeyboard.set(activity.window, false) }
        }
    }
}
