package app.lazysh.client

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Rect
import android.graphics.drawable.Drawable
import android.view.View
import android.os.SystemClock
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebView
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.tauri.plugin.Channel
import com.fasterxml.jackson.databind.ObjectMapper
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Native view/controller fixture only: no vault proof, OS authentication or provider calls. */
@RunWith(AndroidJUnit4::class)
class NativeResumeCoverTest {
    /** While the policy is unknown the page renders under the opaque cover, so the reveal finds a current frame; it must still be inert. */
    private fun assertHeldBehindCover(type: Class<*>, cover: Any, blank: WebView) {
        val overlay = type.getDeclaredField("overlay").apply { isAccessible = true }.get(cover) as View
        assertEquals(View.VISIBLE, overlay.visibility)
        assertTrue("The cover must take the touches meant for the WebView beneath", overlay.isClickable)
        assertFalse(blank.isEnabled)
        assertEquals(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS, blank.importantForAccessibility)
    }
    /** A reveal holds the cover until the page has painted; those frames must show the startup logo, not the lock controls of a policy that no longer asks. */
    private fun assertHeldAsStartup(logo: View, unlock: View, title: View) {
        assertEquals(View.VISIBLE, logo.visibility)
        assertEquals("A held reveal must not flash the unlock button", View.GONE, unlock.visibility)
        assertEquals(View.GONE, title.visibility)
    }
    private fun painted(width: Int, height: Int, paint: (Canvas) -> Unit): IntArray {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        paint(Canvas(bitmap))
        return IntArray(width * height).also { bitmap.getPixels(it, 0, width, 0, 0, width, height) }
    }
    private fun painted(width: Int, height: Int, drawable: Drawable) =
        painted(width, height) { drawable.setBounds(0, 0, width, height); drawable.draw(it) }
    /** Bounds of everything that differs from the top left backdrop pixel. */
    private fun mark(pixels: IntArray, width: Int) = Rect().apply {
        for (index in pixels.indices) if (pixels[index] != pixels[0]) union(Rect(index % width, index / width, index % width + 1, index / width + 1))
    }
    /** Between the system splash and the cover only the window background shows; a plain one blinked the brand mark away (#582). */
    @Test fun windowShowsTheStartupCoverBeforeTheCoverIsAttached() {
        val type = Class.forName("app.lazysh.vault.ResumeCover")
        NativeActivityFixture.scenario.onActivity { activity ->
            val width = activity.window.decorView.width
            val height = activity.window.decorView.height
            val attributes = activity.theme.obtainStyledAttributes(intArrayOf(android.R.attr.windowBackground))
            val before = painted(width, height, requireNotNull(attributes.getDrawable(0)))
            attributes.recycle()
            val blank = WebView(activity)
            activity.findViewById<ViewGroup>(android.R.id.content).addView(blank)
            val cover = type.getConstructor(Activity::class.java).newInstance(activity)
            type.getMethod("load", WebView::class.java, Activity::class.java).invoke(cover, blank, activity)
            val overlay = type.getDeclaredField("overlay").apply { isAccessible = true }.get(cover) as View
            try {
                overlay.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                    View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
                overlay.layout(0, 0, width, height)
                val covered = painted(width, height) { overlay.draw(it) }
                assertEquals("Same backdrop before and behind the cover", covered[0], before[0])
                val expected = mark(covered, width)
                val actual = mark(before, width)
                assertFalse("The cover draws its mark", expected.isEmpty)
                // ImageView scales the icon through a matrix, so its edges may land a pixel or two from the window drawable's.
                for ((want, got) in listOf(expected.left to actual.left, expected.top to actual.top,
                    expected.right to actual.right, expected.bottom to actual.bottom)) {
                    assertTrue("The window before the cover shows $actual, the cover $expected", kotlin.math.abs(want - got) <= 3)
                }
                // Once the cover holds the mark, a resized WebView must expose a plain window, not a second logo.
                val after = painted(width, height, activity.window.decorView.background)
                assertEquals(1, after.distinct().size)
                assertEquals(covered[0], after[0])
            } finally {
                (overlay.parent as? ViewGroup)?.removeView(overlay)
                (blank.parent as? ViewGroup)?.removeView(blank)
            }
        }
    }
    @Test fun lockedCoverCentersItsTextInsideTheSideEdges() {
        val type = Class.forName("app.lazysh.vault.ResumeCover")
        NativeActivityFixture.scenario.onActivity { activity ->
            val width = activity.window.decorView.width
            val height = activity.window.decorView.height
            val blank = WebView(activity)
            activity.findViewById<ViewGroup>(android.R.id.content).addView(blank)
            val cover = type.getConstructor(Activity::class.java).newInstance(activity)
            fun field(name: String) = type.getDeclaredField(name).apply { isAccessible = true }.get(cover) as View
            type.getMethod("load", WebView::class.java, Activity::class.java).invoke(cover, blank, activity)
            val overlay = field("overlay")
            try {
                val applied = type.getMethod("apply", Boolean::class.javaPrimitiveType, Boolean::class.javaPrimitiveType,
                    Long::class.javaPrimitiveType, Long::class.javaPrimitiveType).invoke(cover, true, true, 1L, 0L)
                assertEquals(true, applied)
                overlay.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                    View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
                overlay.layout(0, 0, width, height)
                val side = (16 * activity.resources.displayMetrics.density).toInt()
                for (name in listOf("title", "status")) {
                    val view = field(name) as TextView
                    for (line in 0 until view.layout.lineCount) {
                        val left = view.left + view.totalPaddingLeft + view.layout.getLineLeft(line)
                        val right = view.left + view.totalPaddingLeft + view.layout.getLineRight(line)
                        assertTrue("$name line $line spans $left..$right of $width", left >= side && right <= width - side)
                        assertEquals("$name line $line is centered", width / 2f, (left + right) / 2, side / 4f)
                    }
                }
                val unlock = field("unlock")
                assertTrue("The button spans ${unlock.left}..${unlock.right} of $width", unlock.left >= side && unlock.right <= width - side)
            } finally {
                (overlay.parent as? ViewGroup)?.removeView(overlay)
                (blank.parent as? ViewGroup)?.removeView(blank)
            }
        }
    }
    @Test fun coverRebindsToRecreatedActivityWithoutReusingOldUnlock() {
        val type = Class.forName("app.lazysh.vault.ResumeCover")
        val load = type.getMethod("load", WebView::class.java, Activity::class.java)
        val apply = type.getMethod("apply", Boolean::class.javaPrimitiveType, Boolean::class.javaPrimitiveType,
            Long::class.javaPrimitiveType, Long::class.javaPrimitiveType)
        val events = mutableListOf<Pair<String, Long>>()
        val channel = Channel(0L, { payload ->
            val value = JSONObject(payload)
            events.add(value.getString("kind") to value.getLong("nativeGeneration"))
        }, ObjectMapper())
        var controller: Any? = null
        var original: Activity? = null
        var recreated: WebView? = null
        // Use the existing fixture: closing Tauri's last Activity would terminate AndroidJUnitRunner.
        run { val scenario = NativeActivityFixture.scenario
            scenario.onActivity { activity ->
                original = activity
                val blank = WebView(activity)
                activity.findViewById<ViewGroup>(android.R.id.content).addView(blank)
                val cover = type.getConstructor(Activity::class.java).newInstance(activity)
                controller = cover
                fun coverView(name: String) = type.getDeclaredField(name).apply { isAccessible = true }.get(cover) as View
                load.invoke(cover, blank, activity)
                type.getMethod("register", Channel::class.java).invoke(cover, channel)
                assertHeldBehindCover(type, cover, blank)
                assertTrue(activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
                assertEquals("Startup remains branded until native policy is known", View.VISIBLE, coverView("logo").visibility)
                assertEquals(View.GONE, coverView("unlock").visibility)
                assertEquals(View.GONE, coverView("title").visibility)
                // A native-ready notification is not a renderer-commit reveal.
                type.getMethod("register", Channel::class.java).invoke(cover, channel)
                type.getMethod("resume").invoke(cover)
                assertTrue(events.count { it.first == "ready" } >= 2)
                assertEquals(View.VISIBLE, coverView("logo").visibility)
                assertEquals(View.GONE, coverView("unlock").visibility)
                assertHeldBehindCover(type, cover, blank)
                assertFalse(blank.isEnabled)
                assertEquals("A disabled-policy reveal still needs the current native generation",
                    false, apply.invoke(cover, false, false, 1L, 1L))
                assertEquals(View.VISIBLE, coverView("logo").visibility)
                assertEquals(View.GONE, coverView("unlock").visibility)
                assertHeldBehindCover(type, cover, blank)
                assertEquals(true, apply.invoke(cover, true, true, 1L, 0L))
                assertEquals(View.INVISIBLE, blank.visibility)
                assertEquals(View.GONE, coverView("logo").visibility)
                assertEquals("A confirmed lock must retain its unlock action", View.VISIBLE, coverView("unlock").visibility)
                val status = coverView("status") as TextView
                val normal = status.text.toString()
                type.getMethod("failure").invoke(cover)
                val failure = status.text.toString()
                assertNotEquals("A cancelled unlock explains why the app is still locked", normal, failure)
                assertEquals(false, apply.invoke(cover, false, true, 2L, 1L))
                assertEquals("A stale unlock leaves the failure visible", failure, status.text.toString())
                assertEquals(View.VISIBLE, coverView("unlock").visibility)
                assertEquals(true, apply.invoke(cover, false, true, 2L, 0L))
                assertEquals(View.VISIBLE, blank.visibility)
                assertHeldAsStartup(coverView("logo"), coverView("unlock"), coverView("title"))
                assertTrue("Enabled policy must retain secure-window protection while unlocked",
                    activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
                (blank.parent as? ViewGroup)?.removeView(blank)
            }
            scenario.recreate()
            scenario.onActivity { activity ->
                assertNotSame(original, activity)
                val blank = WebView(activity)
                activity.findViewById<ViewGroup>(android.R.id.content).addView(blank)
                val cover = requireNotNull(controller)
                load.invoke(cover, blank, activity)
                assertHeldBehindCover(type, cover, blank)
                assertTrue(events.contains("rebind" to 1L))
                assertTrue(events.contains("ready" to 1L))
                assertTrue(activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
                assertEquals(false, apply.invoke(cover, false, true, 2L, 0L))
                assertHeldBehindCover(type, cover, blank)
                val logo = type.getDeclaredField("logo").apply { isAccessible = true }.get(cover) as View
                val unlock = type.getDeclaredField("unlock").apply { isAccessible = true }.get(cover) as View
                assertEquals(View.VISIBLE, logo.visibility)
                assertEquals("Stale unlock must not flash an interactive cover", View.GONE, unlock.visibility)
                assertEquals(true, apply.invoke(cover, true, true, 3L, 1L))
                assertEquals(true, apply.invoke(cover, false, true, 4L, 1L))
                assertEquals(View.VISIBLE, blank.visibility)
                assertHeldAsStartup(logo, unlock, type.getDeclaredField("title").apply { isAccessible = true }.get(cover) as View)
                assertTrue(activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
                recreated = blank
            }
            // A reveal keeps the cover above the visible WebView until its DOM state is painted, so the pre-ready placeholder never
            // shows; the wait is bounded, so the cover must still end whatever the WebView does. The main thread must stay free for it.
            val deadline = SystemClock.uptimeMillis() + 3_000
            var covering = true
            while (covering && SystemClock.uptimeMillis() < deadline) {
                scenario.onActivity { covering = (type.getDeclaredField("overlay").apply { isAccessible = true }.get(requireNotNull(controller)) as View).visibility == View.VISIBLE }
                if (covering) Thread.sleep(50)
            }
            assertFalse("The cover must leave a revealed WebView", covering)
            scenario.onActivity { activity ->
                val cover = requireNotNull(controller)
                val blank = requireNotNull(recreated)
                val status = type.getDeclaredField("status").apply { isAccessible = true }.get(cover) as TextView
                val normal = status.text.toString()
                assertEquals(true, apply.invoke(cover, true, true, 5L, 1L))
                type.getMethod("failure").invoke(cover)
                assertNotEquals(normal, status.text.toString())
                assertEquals(true, apply.invoke(cover, false, true, 6L, 1L))
                assertEquals(true, apply.invoke(cover, true, true, 7L, 1L))
                assertEquals("A new lock has no error from the previous unlock", normal, status.text.toString())
                assertEquals(true, apply.invoke(cover, false, false, 8L, 1L))
                assertTrue("Disabling policy restores normal screenshot behavior",
                    activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE == 0)
                (blank.parent as? ViewGroup)?.removeView(blank)
                val overlay = type.getDeclaredField("overlay").apply { isAccessible = true }.get(cover) as? View
                (overlay?.parent as? ViewGroup)?.removeView(overlay)
            }
        }
    }
}
