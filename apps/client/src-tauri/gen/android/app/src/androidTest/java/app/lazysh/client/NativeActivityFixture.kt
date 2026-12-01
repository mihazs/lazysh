package app.lazysh.client

import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import androidx.lifecycle.Lifecycle
import android.accessibilityservice.AccessibilityServiceInfo
import android.view.accessibility.AccessibilityNodeInfo
import java.io.ByteArrayOutputStream
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue

/**
 * Keep the native event loop alive until instrumentation itself terminates.
 * Closing the last Tauri activity intentionally exits the Android process,
 * which also hosts AndroidJUnitRunner and would discard its test results.
 * Activity recreation remains covered separately, through configuration change.
 */
internal object NativeActivityFixture {
    val scenario: ActivityScenario<MainActivity> by lazy {
        launch(Intent(InstrumentationRegistry.getInstrumentation().targetContext, MainActivity::class.java))
    }

    /**
     * Collapses the notification shade and closes system dialogs through the shell. A shade that is expanding when Back arrives
     * keeps expanding and holds the window focus, so every later case would wait for a focus that never returns.
     */
    fun clearSystemOverlays() {
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        for (command in listOf("cmd statusbar collapse", "am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS")) {
            android.os.ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand(command)).use { it.readBytes() }
        }
    }

    fun launch(intent: Intent): ActivityScenario<MainActivity> {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        clearSystemOverlays()
        val context = instrumentation.targetContext
        val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        val keyguard = context.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
        Log.i("lazysh-instrumentation", "Before launch: interactive=${power.isInteractive}, keyguardLocked=${keyguard.isKeyguardLocked}, deviceSecure=${keyguard.isDeviceSecure}")
        // Standard isolated-device setup; does not disable or bypass a secure lock.
        if (!power.isInteractive) {
            val down = SystemClock.uptimeMillis()
            for (action in intArrayOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) {
                val event = KeyEvent(down, SystemClock.uptimeMillis(), action, KeyEvent.KEYCODE_WAKEUP,
                    0, 0, KeyCharacterMap.VIRTUAL_KEYBOARD, 0, 0, InputDevice.SOURCE_KEYBOARD)
                assertTrue("Test device rejected the wake event", instrumentation.uiAutomation.injectInputEvent(event, true))
            }
        }
        return ActivityScenario.launch<MainActivity>(intent).also { scenario ->
            scenario.onActivity { activity ->
                if (keyguard.isKeyguardLocked) {
                    assertFalse("Unlock the dedicated test device before instrumentation", keyguard.isDeviceSecure)
                    check(Build.VERSION.SDK_INT >= 26) { "Unlock this test device before instrumentation on Android below API26" }
                    keyguard.requestDismissKeyguard(activity, null)
                }
            }
            Log.i("lazysh-instrumentation", "After launch: ${readiness(scenario)}")
        }
    }

    data class Readiness(val activityState: Lifecycle.State, val interactive: Boolean, val keyguardLocked: Boolean, val deviceSecure: Boolean,
                         val windowFocused: Boolean, val attached: Boolean, val finishing: Boolean) {
        val ready get() = activityState == Lifecycle.State.RESUMED && interactive && !keyguardLocked && windowFocused && attached && !finishing
    }
    fun readiness(scenario: ActivityScenario<MainActivity>): Readiness {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        val keyguard = context.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
        return onActivity(scenario, 1_000) { activity ->
            Readiness(activity.lifecycle.currentState, power.isInteractive, keyguard.isKeyguardLocked,
                keyguard.isDeviceSecure, activity.hasWindowFocus(), activity.window.decorView.isAttachedToWindow, activity.isFinishing)
        } ?: Readiness(Lifecycle.State.INITIALIZED, power.isInteractive, keyguard.isKeyguardLocked,
            keyguard.isDeviceSecure, windowFocused = false, attached = false, finishing = false)
    }

    /** Run a short sample against the scenario's own activity without off-main queue-idle synchronization. */
    fun <T> onActivity(scenario: ActivityScenario<MainActivity>, timeoutMillis: Long, action: (MainActivity) -> T): T? {
        fun sample(): T? {
            var result: T? = null
            scenario.onActivity { activity -> result = action(activity) }
            return result
        }
        if (Looper.myLooper() == Looper.getMainLooper()) return sample()
        val task = FutureTask(::sample)
        Handler(Looper.getMainLooper()).post(task)
        return try {
            task.get(timeoutMillis, TimeUnit.MILLISECONDS)
        } catch (_: TimeoutException) {
            task.cancel(false)
            null
        }
    }

    private fun windowField(value: CharSequence?): String {
        if (value == null) return "unavailable"
        if (value.length <= 128) return value.toString()
        val end = if (Character.isHighSurrogate(value[126])) 126 else 127
        return value.subSequence(0, end).toString() + "…"
    }

    private fun rootIdentity(root: AccessibilityNodeInfo?): JSONObject {
        val result = JSONObject()
        if (root == null) return result.put("unavailable", true)
        try {
            result.put("package", windowField(root.packageName)).put("class", windowField(root.className))
        } catch (_: Exception) { result.put("unavailable", true) }
        finally {
            try { root.recycle() } catch (_: Exception) { result.put("recycleUnavailable", true) }
        }
        return result
    }

    // Failure-only window metadata: no node text, descendants, DOM or input actions.
    fun windowDiagnostics(): String {
        return try {
            val result = JSONObject()
            val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
            val info = automation.serviceInfo ?: return "unavailable"
            val originalFlags = info.flags
            val inspectionFlag = AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
            val restore = originalFlags and inspectionFlag == 0
            try {
                if (restore) {
                    info.flags = originalFlags or inspectionFlag
                    automation.serviceInfo = info
                }
                try { result.put("activeRoot", rootIdentity(automation.rootInActiveWindow)) }
                catch (_: Exception) { result.put("activeRootUnavailable", true) }
                val windows = automation.windows
                try {
                    val identities = JSONArray()
                    for (window in windows.take(8)) {
                        val identity = JSONObject()
                        try {
                            identity.put("type", window.type).put("title", windowField(window.title))
                                .put("focused", window.isFocused).put("active", window.isActive)
                                .put("root", rootIdentity(window.root))
                        } catch (_: Exception) { identity.put("unavailable", true) }
                        identities.put(identity)
                    }
                    result.put("windows", identities).put("truncated", windows.size > 8)
                } finally {
                    for (window in windows) {
                        try { window.recycle() } catch (_: Exception) { result.put("recycleUnavailable", true) }
                    }
                }
            } catch (_: Exception) { result.put("unavailable", true) }
            finally {
                if (restore) {
                    try { info.flags = originalFlags; automation.serviceInfo = info }
                    catch (_: Exception) { result.put("restorationUnavailable", true) }
                }
            }
            result.toString()
        } catch (_: Exception) { "unavailable" }
    }

    /**
     * Failure-only view of what Android draws: the labelled or clickable accessibility nodes of every window with their screen
     * bounds, which names an overlay or a row off screen that the page's own geometry cannot see. Bounded; fixtures hold synthetic data only.
     */
    fun hierarchyDiagnostics(limit: Int = 6_000): String = try {
        val xml = ByteArrayOutputStream().also { UiDevice.getInstance(InstrumentationRegistry.getInstrumentation()).dumpWindowHierarchy(it) }
            .toByteArray().toString(Charsets.UTF_8)
        fun attribute(node: String, name: String) = Regex("\\b$name=\"([^\"]*)\"").find(node)?.groupValues?.get(1).orEmpty()
        Regex("""<node [^>]*>""").findAll(xml).map { it.value }
            .filter { attribute(it, "text").isNotEmpty() || attribute(it, "content-desc").isNotEmpty() || attribute(it, "clickable") == "true" }
            .joinToString("|") { node ->
                listOf(attribute(node, "class").substringAfterLast('.'), attribute(node, "text").take(40), attribute(node, "content-desc").take(40),
                    attribute(node, "bounds"), if (attribute(node, "clickable") == "true") "click" else "").joinToString(",")
            }.take(limit)
    } catch (_: Exception) { "unavailable" }
}
