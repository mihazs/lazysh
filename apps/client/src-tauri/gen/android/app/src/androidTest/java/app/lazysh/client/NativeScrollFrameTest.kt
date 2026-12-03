package app.lazysh.client

import android.graphics.Rect
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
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
        val automation = driver.instrumentation.uiAutomation
        val down = SystemClock.uptimeMillis()
        val x = bounds.centerX().toFloat()
        fun event(action: Int, fraction: Double) {
            val y = bounds.top + (bounds.height() * fraction).toFloat()
            val motion = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, x, y, 0)
            motion.source = InputDevice.SOURCE_TOUCHSCREEN
            try { assertTrue("Android accepted the owned touch event", automation.injectInputEvent(motion, true)) }
            finally { motion.recycle() }
        }
        driver.shell("dumpsys SurfaceFlinger --timestats -clear -enable")
        var downSent = false
        var topBeforeResize = 0
        var topAfterResize = 0
        try {
            event(MotionEvent.ACTION_DOWN, 0.10)
            downSent = true
            for (step in 1..40) {
                if (step == 20) {
                    topBeforeResize = state().getJSONObject("viewport").getInt("top")
                    assertTrue("the first half of the gesture scrolls", topBeforeResize < before.getJSONObject("viewport").getInt("top"))
                    driver.act("(() => { const pane = document.querySelector(${driver.quoted(driver.nativePane)}); if (!pane) return false; pane.style.maxHeight = (pane.getBoundingClientRect().height * 0.75) + 'px'; return true; })()", "resize the native pane while the finger is down")
                    val resized = PageDriver.poll("the native grid to resize", 15) { state().takeIf { it.getInt("rows") < before.getInt("rows") } }
                    topAfterResize = resized.getJSONObject("viewport").getInt("top")
                }
                event(MotionEvent.ACTION_MOVE, 0.10 + 0.50 * step / 40)
                SystemClock.sleep(16)
            }
            event(MotionEvent.ACTION_UP, 0.60)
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
            evidence.put("runId", InstrumentationRegistry.getArguments().getString("lazyshRunId"))
            Evidence.record("native-scroll-frames", evidence)
        } finally {
            if (downSent) runCatching { event(MotionEvent.ACTION_CANCEL, 0.60) }
            driver.shell("dumpsys SurfaceFlinger --timestats -disable")
            driver.js("(() => { const pane = document.querySelector(${driver.quoted(driver.nativePane)}); if (pane) pane.style.maxHeight = $previous; return true; })()")
        }
    }
}
