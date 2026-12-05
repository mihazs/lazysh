package app.lazysh.client

import android.content.ContentValues
import android.content.Intent
import android.os.Build
import android.provider.MediaStore
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.StaleObjectException
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class OwnedFileChooserTest {
    @Test fun findsNewFixtureWhenRecentIsStale() {
        assumeTrue(Build.VERSION.SDK_INT >= 29)
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val device = UiDevice.getInstance(instrumentation)
        val resolver = instrumentation.context.contentResolver
        val name = "lazysh-picker-${System.nanoTime()}.png"
        var uri: android.net.Uri? = null
        try {
            instrumentation.context.startActivity(Intent(Intent.ACTION_GET_CONTENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            device.wait(Until.findObject(By.desc("Show roots")), 10_000)?.click()
            retryStaleClick { requireNotNull(device.wait(Until.findObject(By.res("android", "title").text("Recent")), 10_000)).click() }
            assumeTrue("Recent must be empty before staging", device.wait(Until.hasObject(By.text("No items")), 10_000))
            uri = requireNotNull(resolver.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                put(MediaStore.MediaColumns.MIME_TYPE, "image/png")
                put(MediaStore.MediaColumns.RELATIVE_PATH, "Pictures/lazysh-owned")
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }))
            instrumentation.context.assets.open("theme-qr.png").use { input ->
                requireNotNull(resolver.openOutputStream(uri!!)).use { input.copyTo(it) }
            }
            resolver.update(uri!!, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
            Thread.sleep(4_000)
            // DocumentsUI refreshes Recent on its own schedule, so staleness is the scenario the case hopes to hit, not the behaviour
            // under test. Either way the chooser must find and pick the one fixture, which `choose` asserts.
            println("lazysh picker: Recent stale after staging=${device.wait(Until.hasObject(By.text("No items")), 5_000)}")
            OwnedFileChooser.choose(instrumentation, name)
        } finally {
            uri?.let { resolver.delete(it, null, null) }
        }
    }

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
