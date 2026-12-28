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

        fun event(action: Int, fraction: Double) {
            val y = bounds.top + (bounds.height() * fraction).toFloat()
            val motion = MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), action, x, y, 0)
            motion.source = InputDevice.SOURCE_TOUCHSCREEN
            try { assertTrue("Android accepted the owned touch event", automation.injectInputEvent(motion, true)) }
            finally { motion.recycle() }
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
        val surface = checkNotNull(driver.surfaceView())
        val editor = driver.terminalEditor()
        val device = UiDevice.getInstance(driver.instrumentation)
        val imePackage = String(driver.shell("settings get secure default_input_method")).trim().substringBefore('/')
        assertTrue("The owned AOSP LatinIME is selected", imePackage == "com.android.inputmethod.latin")
        fun state() = JSONObject(driver.invoke("terminal_core_snapshot", session)).getJSONObject("state")
        fun top(state: JSONObject) = state.getJSONObject("viewport").getInt("top")
        fun bounds() = driver.ui {
            val at = IntArray(2).also(surface::getLocationOnScreen)
            Rect(at[0], at[1], at[0] + surface.width, at[1] + surface.height)
        }
        fun imeBottom() = driver.ui { activity ->
            val ime = WindowInsetsCompat.Type.ime()
            val insets = ViewCompat.getRootWindowInsets(activity.window.decorView)
            if (insets?.isVisible(ime) == true) insets.getInsets(ime).bottom else 0
        }
        var held: Finger? = null
        var position = 0.10
        try {
            driver.ui { activity ->
                if (!editor.hasFocus()) assertTrue("The native editor can take focus", editor.requestFocus())
                SoftKeyboard.set(activity.window, false)
            }
            PageDriver.poll("the guest keyboard to hide without blurring the editor", 15) {
                driver.ui { activity ->
                    true.takeIf { !SoftKeyboard.visible(activity.window) && editor.hasFocus() }
                }
            }
            val before = state()
            val originalBounds = bounds()
            assertTrue("The native surface is tall enough for the drag", originalBounds.height() > 240)
            val finger = Finger(originalBounds)
            NativeBenchmark.frameCosts(session)
            finger.event(MotionEvent.ACTION_DOWN, position)
            held = finger
            fun move(end: Double) {
                val start = position
                repeat(12) { step ->
                    position = start + (end - start) * (step + 1) / 12
                    finger.event(MotionEvent.ACTION_MOVE, position)
                    SystemClock.sleep(16)
                }
            }
            move(0.24)
            val beforeResize = PageDriver.poll("the held finger to scroll before the keyboard opens", 5) {
                state().takeIf { top(it) < top(before) }
            }
            driver.ui { activity ->
                assertTrue("The native editor retains focus during the drag", editor.hasFocus())
                SoftKeyboard.set(activity.window, true)
            }
            val withKeyboard = PageDriver.poll("visible AOSP keys, a shorter native surface, and fewer terminal rows", 15) {
                val current = state()
                current.takeIf { it.getInt("rows") < before.getInt("rows") &&
                    bounds().height() < originalBounds.height() && imeBottom() > 0 &&
                    (device.hasObject(By.pkg(imePackage).desc("Space")) ||
                        device.hasObject(By.pkg(imePackage).text("Space"))) }
            }
            val resizedBounds = bounds()
            assertTrue("The remainder of the drag stays over the same native surface",
                driver.surfaceView() === surface && resizedBounds.contains(
                    originalBounds.centerX(), originalBounds.top + (originalBounds.height() * 0.38).toInt()))
            assertTrue("The viewport stays anchored while no finger motion occurs", top(withKeyboard) == top(beforeResize))
            move(0.38)
            val after = PageDriver.poll("the same held finger to scroll after the keyboard opens", 5) {
                state().takeIf { top(it) < top(withKeyboard) }
            }
            val finalImeBottom = imeBottom()
            assertTrue("The real keyboard remains visible after scrolling", finalImeBottom > 0)
            finger.event(MotionEvent.ACTION_UP, position)
            held = null
            Evidence.record("native-scroll-ime", JSONObject()
                .put("renderer", rendererCost(session))
                .put("runId", InstrumentationRegistry.getArguments().getString("lazyshRunId"))
                .put("keyboard", imePackage).put("imeBottomPx", finalImeBottom)
                .put("beforeHeightPx", originalBounds.height()).put("afterHeightPx", resizedBounds.height())
                .put("beforeRows", before.getInt("rows")).put("afterRows", after.getInt("rows"))
                .put("viewportBefore", top(before)).put("viewportBeforeResize", top(beforeResize))
                .put("viewportAfterResize", top(withKeyboard)).put("viewportAfter", top(after)))
        } finally {
            held?.let { runCatching { it.event(MotionEvent.ACTION_CANCEL, position) } }
            driver.ui { activity -> SoftKeyboard.set(activity.window, false) }
        }
    }
}
