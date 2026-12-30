package app.lazysh.client

import android.content.ClipboardManager
import android.os.Bundle
import android.graphics.Bitmap
import android.graphics.Rect
import android.net.Uri
import android.os.Build
import android.os.Debug
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.regex.Pattern
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import kotlin.math.roundToInt

/**
 * The first native terminal session through the real UI (#2093, #1327): the real page of the real MainActivity chooses Native in Settings,
 * connects to an owned OpenSSH on this host (reached over `adb reverse`) as a user would, and the Rust core's output is drawn by the renderer
 * on the surface below the transparent WebView. The case looks at the pixels of that surface and of the composited screen, types into the
 * session through the surface's own `InputConnection` (the keyboard side replayed in the process, as `NativeTerminalInputTest` does),
 * scrolls it with a finger and stops and starts the window. The page is driven with DOM events, not touch (`window.__lz`): it is the real
 * UI, not a real finger. The CI emulator has no GPU the shipping policy accepts, so it runs with the debug software switch (instrumentation
 * argument `lazyshSoftwareGpu`); the Waydroid lane runs it without. What it leaves for the job is `native-session.json` and two pictures.
 */
@RunWith(AndroidJUnit4::class)
class NativeTerminalSessionTest {
    private val driver = NativeSessionDriver()

    @Before fun theUnlockedPage() = driver.theUnlockedPage()

    @After fun leaveTheAppAsFound() = driver.leaveTheAppAsFound()

    private fun NativeSessionDriver.surfaceBounds(): Rect {
        val view = checkNotNull(surfaceView())
        return ui { IntArray(2).also(view::getLocationOnScreen).let { Rect(it[0], it[1], it[0] + view.width, it[1] + view.height) } }
    }

    @Test fun ownedSwiftKeyHistorySuggestion() { driver.verifySwiftKeyHistorySuggestion() }

    private fun NativeSessionDriver.verifySwiftKeyHistorySuggestion() {
        val arguments = InstrumentationRegistry.getArguments()
        val x = arguments.getString("lazyshSwiftKeyTapX")?.toIntOrNull()
        val y = arguments.getString("lazyshSwiftKeyTapY")?.toIntOrNull()
        org.junit.Assume.assumeTrue("An owned SwiftKey key position is required", x != null && y != null)
        val selected = android.provider.Settings.Secure.getString(
            instrumentation.targetContext.contentResolver, android.provider.Settings.Secure.DEFAULT_INPUT_METHOD
        )
        assertTrue("The owned device is using SwiftKey", selected?.startsWith("com.touchtype.swiftkey/") == true)
        val id = startNativeSession()
        val prompt = "probe>"
        val command = "printf 'SWIFTKEY_%s\\n' HISTORY"
        typeIntoTheSurface("exec env ZDOTDIR=. zsh -i")
        PageDriver.poll("the owned zsh prompt", 30) { cursorRow(id).takeIf { it == prompt } }
        typeIntoTheSurface(command)
        PageDriver.poll("the history seed and fresh prompt", 30) {
            true.takeIf { cursorRow(id) == prompt && coreText(id).lines().any { it.trim() == "SWIFTKEY_HISTORY" } }
        }
        if (!ui { SoftKeyboard.visible(it.window) }) click("button[aria-label='Show keyboard'], button[aria-label='Toggle keyboard']")
        PageDriver.poll("the SwiftKey keyboard", 15) { ui { SoftKeyboard.visible(it.window) }.takeIf { it } }
        val device = UiDevice.getInstance(instrumentation)
        val tapX = checkNotNull(x)
        val tapY = checkNotNull(y)
        assertTrue("The configured SwiftKey position is inside the owned display",
            tapX in 0 until device.displayWidth && tapY in 0 until device.displayHeight)
        assertTrue(device.click(tapX, tapY))
        PageDriver.poll("the inline history suggestion from a real SwiftKey p tap", 15) {
            cursorRow(id).takeIf { it == "$prompt $command" }
        }
        assertTrue(device.pressDPadRight())
        assertTrue(device.pressEnter())
        PageDriver.poll("the accepted history command output and fresh prompt", 15) {
            true.takeIf { cursorRow(id) == prompt && coreText(id).lines().count { it.trim() == "SWIFTKEY_HISTORY" } == 2 }
        }
    }

    private fun NativeSessionDriver.cursorRow(id: String): String {
        val snapshot = JSONObject(PageDriver.invoke("terminal_core_snapshot", "{sessionId:${quoted(id)},window:100}"))
        val state = snapshot.getJSONObject("state")
        val rows = snapshot.getJSONObject("window")
        val index = state.getJSONObject("viewport").getInt("top") + state.getJSONObject("cursor").getInt("y") - rows.getInt("first")
        return rows.getJSONArray("rows").getString(index).trim()
    }

    @Test fun ownedRealKeyboardTyping() { driver.verifyRealKeyboardTyping() }

    /**
     * The keys of the selected Gboard or SwiftKey, tapped and swiped on screen, so the real keyboard process drives the native editor over its remote
     * `InputConnection` (#1793). The shell's line must hold exactly what was tapped after every step: a lost, doubled or reordered edit shows.
     * Runs only with `-e lazyshRealKeyboard true`, on a device or an emulator image that has one of the two keyboards.
     */
    private fun NativeSessionDriver.verifyRealKeyboardTyping() {
        org.junit.Assume.assumeTrue("A real keyboard was asked for",
            InstrumentationRegistry.getArguments().getString("lazyshRealKeyboard") == "true")
        val keyboard = android.provider.Settings.Secure.getString(
            instrumentation.targetContext.contentResolver, android.provider.Settings.Secure.DEFAULT_INPUT_METHOD
        ).orEmpty().substringBefore('/')
        assertTrue("Gboard or SwiftKey is selected, not $keyboard",
            keyboard == "com.google.android.inputmethod.latin" || keyboard.startsWith("com.touchtype.swiftkey"))
        val id = startNativeSession()
        val prompt = "probe>"
        typeIntoTheSurface("PS1='$prompt '")
        PageDriver.poll("the owned prompt", 30) { true.takeIf { cursorRow(id) == prompt } }
        if (!ui { SoftKeyboard.visible(it.window) }) click("button[aria-label='Show keyboard'], button[aria-label='Toggle keyboard']")
        PageDriver.poll("the keyboard", 15) { true.takeIf { ui { SoftKeyboard.visible(it.window) } } }
        val device = UiDevice.getInstance(instrumentation)
        fun key(label: String) = checkNotNull(
            device.wait(Until.findObject(By.pkg(keyboard).desc(Pattern.compile(label, Pattern.CASE_INSENSITIVE))), 15_000)
        ) { "the $label key of $keyboard" }
        fun tap(vararg labels: String) = labels.forEach { key(it).click() }
        // SwiftKey arms shift by itself on an empty line (in the WebView too); turn it off before a lower-case letter.
        fun unshift(letter: Char) {
            var presses = 0
            while (letter.isLetter() && presses++ < 2 && key("(capital )?$letter").contentDescription.startsWith("capital", ignoreCase = true)) {
                // A second press inside the double-tap time would lock the capitals instead of releasing them.
                if (presses > 1) android.os.SystemClock.sleep(600)
                tap("shift.*|double tap for .*")
            }
        }
        fun word(text: String) = text.forEach { unshift(it); tap(if (it == ' ') "space.*" else it.toString()) }
        fun line(expected: String) {
            var seen = ""
            try { PageDriver.poll("the line '$expected'", 15) { seen = cursorRow(id); true.takeIf { seen == "$prompt $expected".trim() } } }
            catch (error: AssertionError) { throw AssertionError("${error.message}; the line read '$seen'", error) }
        }
        word("echo git git")
        line("echo git git")
        tap("delete.*", "delete.*")
        line("echo git g")
        word("it two")
        line("echo git git two")
        tap("delete.*", "delete.*", "delete.*", "delete.*")
        line("echo git git")
        // The autospace shape: a word, its space, a dot, then one erase.
        word(" a")
        tap("\\.|period")
        line("echo git git a.")
        // SwiftKey puts its own space after a full stop, so it takes one more erase.
        if (keyboard.startsWith("com.touchtype.swiftkey")) tap("delete.*")
        tap("delete.*")
        line("echo git git a")
        tap("shift.*|double tap for .*", "(capital )?b")
        line("echo git git aB")
        tap("delete.*", "delete.*", "delete.*")
        line("echo git git")
        tap("enter|return")
        PageDriver.poll("one run of the command", 30) {
            true.takeIf { cursorRow(id) == prompt && coreText(id).lines().count { it.trim() == "git git" } == 1 }
        }
        tap("delete.*")
        word("ok ")
        // A swipe across the keys: the keyboard decides the word and commits it through the same connection.
        unshift('h')
        device.swipe("hello".map { key(it.toString()).visibleCenter }.toTypedArray(), 8)
        line("ok hello")
        assertEquals("Enter ran the command once", 1, coreText(id).lines().count { it.trim() == "git git" })
    }

    private fun NativeSessionDriver.herdrSwitchKeepsKeyboardClosed(id: String, keyboardVisible: () -> Boolean) {
        val columns = JSONObject(invoke("terminal_core_snapshot", id)).getJSONObject("state").getInt("columns")
        typeIntoTheSurface("printf '\\033[2J\\033[2;${columns - 8}H│ switch\\033[3;1H'")
        awaitRow(id, "the Herdr switch button", { it == "│ switch" })
        val preferenceKey = "lazysh.preferences.v1"
        val stored = js("localStorage.getItem('$preferenceKey')")
        // The app reads the stored preferences again only on a storage event.
        fun update(script: String) = js("(() => {$script; window.dispatchEvent(new StorageEvent('storage', {key: '$preferenceKey'})); return true;})()")
        try {
            update("const p=JSON.parse(localStorage.getItem('$preferenceKey') ?? '{}'); p.bodyGestures={...p.bodyGestures,tap:'keyboard'}; localStorage.setItem('$preferenceKey',JSON.stringify(p))")
            val state = JSONObject(invoke("terminal_core_snapshot", id)).getJSONObject("state")
            val bounds = surfaceBounds()
            val x = bounds.left + ((columns - 4.5) * bounds.width() / columns).roundToInt()
            val y = bounds.top + (1.5 * bounds.height() / state.getInt("rows")).roundToInt()
            val device = UiDevice.getInstance(instrumentation)
            assertEquals("the screen received the Herdr switch tap", true, device.click(x, y))
            device.waitForIdle()
            assertEquals("the Herdr switch tap leaves the keyboard closed", false, keyboardVisible())
            evidence.put("herdrSwitchKeepsKeyboardClosed", true)
        } finally {
            js(PageDriver.restoreStorageScript(preferenceKey, stored))
        }
    }

    /**
     * Who owns the keyboard (#2489, #2490): the terminal's editor takes Android's view focus when the page asks for it and the keyboard
     * is served to it, a field of the page that takes DOM focus gets the keys instead (the editor lets go), and the terminal gets them
     * back when it asks again. The oracle is the keys themselves, injected by the shell as a keyboard would: where they land says who
     * holds the focus.
     */
    private fun NativeSessionDriver.keyboardOwnership(id: String) {
        val prompt = fixture.getString("prompt").trim()
        val input = checkNotNull(ui { activity ->
            (EdgeGestureExclusion.webView(activity.window.decorView)?.parent as? ViewGroup)?.let { frame -> (0 until frame.childCount).map(frame::getChildAt).filterIsInstance<TerminalInputView>().firstOrNull() }
        }) { "the session's keyboard editor" }
        val imm = instrumentation.targetContext.getSystemService(android.view.inputmethod.InputMethodManager::class.java)

        fun keyboardVisible() = ui { activity ->
            ViewCompat.getRootWindowInsets(activity.window.decorView)?.isVisible(WindowInsetsCompat.Type.ime()) == true
        }
        PageDriver.invoke("native_terminal_surface_focus", "{session:${quoted(id)},focused:false}")
        PageDriver.poll("the editor and keyboard to be closed before the tap", 30) {
            (ui { !input.hasFocus() } && !keyboardVisible()).takeIf { it }
        }
        herdrSwitchKeepsKeyboardClosed(id, ::keyboardVisible)
        val bounds = surfaceBounds()
        assertEquals("the screen received the plain terminal tap", true, UiDevice.getInstance(instrumentation).click(bounds.centerX(), bounds.centerY()))
        try {
            PageDriver.poll("the native editor to be served and the keyboard to open after the tap", 30) {
                (ui { input.hasFocus() && imm.isActive(input) } && keyboardVisible()).takeIf { it }
            }
        } catch (error: AssertionError) {
            val keyboard = keyboardVisible()
            val editor = ui { "focus=${input.hasFocus()}, served=${imm.isActive(input)}, attached=${input.isAttachedToWindow}" }
            throw AssertionError("${error.message}; editor $editor, keyboardVisible=$keyboard", error)
        }
        evidence.put("keyboardOpenedOnTap", true)
        evidence.put("keyboardEditorServed", true)
        shell("input text ab")
        awaitRow(id, "the keys typed at the focused editor", { it.startsWith(prompt) && it.endsWith("ab") })

        // A field of the page takes DOM focus, as the composer, a dialog or the search box does.
        js("(() => { const f = document.createElement('input'); f.id = 'lz-probe'; document.body.appendChild(f); f.focus(); return true; })()")
        PageDriver.poll("the editor to let go of the focus", 30) { ui { !input.hasFocus() }.takeIf { it } }
        // The WebView takes Android's focus and the page then reports itself focused; keys sent before that have no document to reach.
        try { PageDriver.poll("the page to be the focused document", 30) { js("document.hasFocus() && document.activeElement && document.activeElement.id === 'lz-probe'").takeIf { it == "true" } } }
        catch (error: AssertionError) {
            val web = ui { activity -> EdgeGestureExclusion.webView(activity.window.decorView)?.let { "webViewFocus=${it.hasFocus()} windowFocus=${it.hasWindowFocus()} editorFocus=${input.hasFocus()}" } }
            throw AssertionError("${error.message}; $web; page=${js("JSON.stringify({focus: document.hasFocus(), active: document.activeElement && document.activeElement.tagName + '#' + document.activeElement.id})")}", error)
        }
        shell("input text zz")
        PageDriver.poll("the keys to reach the page's field", 30) { js("document.getElementById('lz-probe').value").takeIf { it == "\"zz\"" } }
        assertEquals("the terminal got none of the page field's keys", false, coreText(id).lines().any { it.trim().endsWith("abzz") || it.trim().endsWith("zz") })
        js("(() => { const f = document.getElementById('lz-probe'); f.blur(); f.remove(); return true; })()")

        // The terminal asks again and the keys come back to it.
        PageDriver.invoke("native_terminal_surface_focus", "{session:${quoted(id)},focused:true}")
        PageDriver.poll("the editor to hold the focus again", 30) { ui { input.hasFocus() }.takeIf { it } }
        shell("input text cd")
        awaitRow(id, "the keys typed after the page's field", { it.startsWith(prompt) && it.endsWith("abcd") })
        typeIntoTheSurface("")
        evidence.put("keyboardHandedBackAndForth", true)

        val key = "lazysh.preferences.v1"
        val previous = js("localStorage.getItem('$key')")
        try {
            js("""(() => {
                const prefs = JSON.parse(localStorage.getItem('$key') || '{}');
                localStorage.setItem('$key', JSON.stringify({...prefs, dismissKeyboardOnOverscroll: true}));
                window.dispatchEvent(new StorageEvent('storage', {key: '$key'}));
                return true;
            })()""")
            awaitRow(id, "the prompt after the input was sent", { it == prompt })
            PageDriver.poll("the keyboard to be open before the swipe", 30) { keyboardVisible().takeIf { it } }
            drag(0.8, 0.2)
            PageDriver.poll("the swipe to dismiss the native keyboard", 30) {
                (ui { !input.hasFocus() } && !keyboardVisible()).takeIf { it }
            }
            evidence.put("keyboardDismissedByOverscroll", true)
        } finally {
            js(PageDriver.restoreStorageScript(key, previous))
        }
        PageDriver.invoke("native_terminal_surface_focus", "{session:${quoted(id)},focused:true}")
        PageDriver.poll("the editor to regain focus after the overscroll check", 30) { ui { input.hasFocus() }.takeIf { it } }
    }

    /**
     * The toolbar's keys on the native session (#2493): `cat -vT` shows what the shell receives. Esc, Tab, Home, End and Shift+Tab are pressed on
     * the page's toolbar, then Ctrl and a letter the soft keyboard commits (the toolbar's modifier applies to the next character typed), then
     * Enter; Ctrl+D ends cat. The answer is the one row of caret notation the bytes make.
     */
    private fun NativeSessionDriver.toolbarKeys(id: String) {
        // The keys go to cat, not to the shell's line editor: wait until the shell has printed the marker and so started it.
        typeIntoTheSurface("echo catv-started; cat -vT")
        awaitRow(id, "cat to have started", { it == "catv-started" })
        Thread.sleep(500)
        for (key in listOf("esc", "tab", "Home", "End")) click("button", key)
        click("button", "Shift")
        click("button", "tab")
        armModifier("ctrl")
        typeIntoTheSurface("a", enter = false)
        click("button", "enter")
        try { awaitRow(id, "cat -vT's caret notation of the toolbar's keys", { it == "^[^I^[[H^[[F^[[Z^A" }) }
        catch (error: AssertionError) { throw AssertionError("${error.message}; the screen held:\n${coreText(id)}", error) }
        armModifier("Alt")
        typeIntoTheSurface("a", enter = false)
        click("button", "enter")
        awaitRow(id, "cat to receive the Alt-modified IME commit before Enter", { it == "^[a" })
        click("button", "ctrl")
        click("button", "d")
        awaitRow(id, "the prompt after cat ended", { it == fixture.getString("prompt").trim() })
        evidence.put("toolbarKeysThroughCatV", true)
    }


    /**
     * A hardware chord at the focused native editor reaches the app as it does from xterm.js (#1328): the page never sees the key itself,
     * so what the bridge hands over has to be raised there. Ctrl+Shift+W opens Workspaces and a second press returns.
     */
    private fun NativeSessionDriver.hardwareShortcuts(id: String) {
        typeIntoTheSurface("")
        val ctrlShift = KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON or KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON
        fun chord() {
            PageDriver.invoke("native_terminal_surface_focus", "{session:${quoted(id)},focused:true}")
            val now = android.os.SystemClock.uptimeMillis()
            for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) {
                instrumentation.sendKeySync(KeyEvent(now, now, action, KeyEvent.KEYCODE_W, 0, ctrlShift))
            }
        }
        chord()
        until("Workspaces to open from a hardware chord on the native terminal", 30, "Boolean(document.querySelector('.sidebar.sidebar-open[data-navigation=workspaces]'))")
        chord()
        until("the terminal to return on a second press", 30, "!document.querySelector('.sidebar.sidebar-open')")
        evidence.put("hardwareShortcutFromNativeTerminal", true)
    }

    private fun NativeSessionDriver.armModifier(label: String) {
        click("button", label)
        PageDriver.poll("the $label toolbar modifier to arm", 15) {
            js("window.__lz.find('button', ${quoted(label)})?.getAttribute('aria-pressed') === 'true'")
                .takeIf { it == "true" }
        }
    }

    private fun NativeSessionDriver.screenPoint(selector: String, label: String? = null): Pair<Int, Int> {
        val point = PageDriver.poll("visible touch target $selector", 15) {
            val result = js("""
                (() => {
                    const target = window.__lz.find(${quoted(selector)}${label?.let { ", ${quoted(it)}" } ?: ""});
                    if (!target) return null;
                    const rect = target.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
                    if (!target.contains(document.elementFromPoint(x,y))) return null;
                    window.__lz.copyTouch?.measure(rect, x, y);
                    return [x,y,innerWidth];
                })()
            """.trimIndent())
            result.takeIf { it.startsWith("[") }?.let(::JSONArray)
        }
        return ui { activity ->
            val web = checkNotNull(EdgeGestureExclusion.webView(activity.window.decorView))
            val origin = IntArray(2).also(web::getLocationOnScreen)
            val scale = web.width / point.getDouble(2)
            (origin[0] + point.getDouble(0) * scale).roundToInt() to
                (origin[1] + point.getDouble(1) * scale).roundToInt()
        }
    }

    private fun NativeSessionDriver.verifySelectionCopy(id: String) {
        val clipboard = instrumentation.targetContext.getSystemService(ClipboardManager::class.java)
        val previous = ui { clipboard.primaryClip }
        val marker = "lazysh${fixture.getString("nonce").take(8)}"
        val line = "$marker next"
        val device = UiDevice.getInstance(instrumentation)
        fun tap(selector: String, label: String) {
            val (x, y) = screenPoint(selector, label)
            assertEquals("the screen received the $label tap", true, device.click(x, y))
        }
        fun clipboardText() = ui { clipboard.primaryClip?.getItemAt(0)?.text?.toString() }
        fun expectCopy(expected: String) = PageDriver.poll("exact text on the Android clipboard", 15) {
            clipboardText()?.takeIf { it == expected }
        }
        fun copySelection(expected: String) {
            js("""
                (() => {
                    const events = [], observer = new AbortController();
                    const geometry = (rect, x, y) => {
                        const view = window.visualViewport;
                        return {
                            point: [x, y],
                            rect: rect ? [rect.left, rect.top, rect.width, rect.height] : null,
                            viewport: view ? [view.width, view.height, view.offsetLeft, view.offsetTop, view.scale] : null,
                            layoutWidth: innerWidth,
                        };
                    };
                    const receipt = {events, observer, beforeTap: null, measure: (rect, x, y) => {
                        receipt.beforeTap = geometry(rect, x, y);
                    }};
                    window.__lz.copyTouch = receipt;
                    for (const type of ['pointerdown', 'click']) document.addEventListener(type, event => {
                        if (events.length >= 8) return;
                        const copy = window.__lz.find('.terminal-selection-tools button', 'Copy');
                        events.push({
                            type,
                            selectionButton: Boolean(event.target.closest?.('.terminal-selection-tools button')),
                            copyButton: Boolean(copy?.contains(event.target)),
                            trusted: event.isTrusted,
                            geometry: geometry(copy?.getBoundingClientRect(), event.clientX, event.clientY),
                        });
                    }, {capture: true, signal: observer.signal});
                    return true;
                })()
            """.trimIndent())
            try {
                tap(".terminal-selection-tools button", "Copy")
                expectCopy(expected)
            } catch (failure: AssertionError) {
                runCatching {
                    val touch = JSONObject(js("""
                        ({
                            beforeTap: window.__lz.copyTouch.beforeTap,
                            events: window.__lz.copyTouch.events,
                            toolbarVisible: Boolean(document.querySelector('.terminal-selection-tools')),
                            documentFocused: document.hasFocus(),
                        })
                    """.trimIndent()))
                    val observed = clipboardText()
                    touch.put("clipboard", when (observed) {
                        null -> "absent"
                        expected -> "expected"
                        else -> "different"
                    })
                    evidence.put("nativeSelectionCopyFailure", touch)
                }
                throw failure
            } finally {
                runCatching { js("window.__lz.copyTouch.observer.abort(); delete window.__lz.copyTouch; true") }
            }
        }
        fun printAtTop(text: String): Triple<Int, Int, Double> {
            typeIntoTheSurface("printf '\\033[2J\\033[H%s\\n' '$text'")
            awaitRow(id, "the marker on the first row", { it == text })
            val state = JSONObject(invoke("terminal_core_snapshot", id)).getJSONObject("state")
            val bounds = surfaceBounds()
            val width = bounds.width().toDouble() / state.getInt("columns")
            return Triple((bounds.left + 2.5 * width).roundToInt(),
                (bounds.top + 0.5 * bounds.height() / state.getInt("rows")).roundToInt(), width)
        }
        try {
            val (x, y, width) = printAtTop(line)
            fun selectWord(atX: Int = x, atY: Int = y) {
                assertEquals("the long press reached the native pane", true, device.swipe(atX, atY, atX, atY, 150))
                until("both native selection handles", 15, "document.querySelectorAll('[data-selection-handle]').length === 2")
            }
            selectWord()
            copySelection(marker)
            evidence.put("nativeWordCopy", true)
            until("the copied selection to close", 15, "!document.querySelector('.terminal-selection-tools')")
            selectWord()
            val (handleX, handleY) = screenPoint("[data-selection-handle='end']")
            assertEquals("the finger dragged the end selection handle", true,
                device.swipe(handleX, handleY, handleX + ((line.length - marker.length) * width).roundToInt(), handleY, 20))
            // Let WebView settle the drag before starting the next, separate tap.
            device.waitForIdle()
            copySelection(line)
            evidence.put("nativeSelectionHandleCopy", true)
            until("the copied range to close", 15, "!document.querySelector('.terminal-selection-tools')")

            // A keyboard visibility change must not act as an outside tap or change the selected text.
            val imeSetting = "show_ime_with_hard_keyboard"
            val previousIme = shell("settings get secure $imeSetting").decodeToString().trim()
            fun keyboardVisible() = ui { activity -> SoftKeyboard.visible(activity.window) }
            try {
                shell("settings put secure $imeSetting 1")
                val beforeHide = coreGrid(id)
                val wasVisible = keyboardVisible()
                ui { activity -> SoftKeyboard.set(activity.window, false) }
                PageDriver.poll("the keyboard to hide before selection", 30) {
                    (!keyboardVisible() && (!wasVisible || coreGrid(id).second > beforeHide.second)).takeIf { it }
                }
                val (selectionX, selectionY) = printAtTop(line)
                selectWord(selectionX, selectionY)
                val unoccluded = coreGrid(id)
                val editor = terminalEditor()
                ui { activity -> editor.requestFocus(); SoftKeyboard.set(activity.window, true) }
                PageDriver.poll("the real keyboard to reduce the selected terminal grid", 30) {
                    (keyboardVisible() && coreGrid(id).second < unoccluded.second).takeIf { it }
                }
                // The previous clipboard contains the full line, so stale clipboard text cannot pass this assertion.
                copySelection(marker)
                evidence.put("nativeSelectionCopyAfterKeyboardOpen", true)
                until("the resized word selection to close", 15, "!document.querySelector('.terminal-selection-tools')")

                ui { activity -> editor.requestFocus(); SoftKeyboard.set(activity.window, true) }
                PageDriver.poll("the keyboard to show before selecting again", 30) { keyboardVisible().takeIf { it } }
                val (closeX, closeY, closeWidth) = printAtTop(line)
                selectWord(closeX + ((marker.length + 1) * closeWidth).roundToInt(), closeY)
                val occluded = coreGrid(id)
                ui { activity -> SoftKeyboard.set(activity.window, false) }
                PageDriver.poll("hiding the keyboard to give the selected terminal rows back", 30) {
                    (!keyboardVisible() && coreGrid(id).second > occluded.second).takeIf { it }
                }
                copySelection("next")
                evidence.put("nativeSelectionCopyAfterKeyboardClose", true)
            } finally {
                ui { activity -> SoftKeyboard.set(activity.window, false) }
                shell("settings ${if (previousIme == "null") "delete secure $imeSetting" else "put secure $imeSetting $previousIme"}")
                PageDriver.poll("the keyboard to return to hidden", 30) { (!keyboardVisible()).takeIf { it } }
            }

            val url = "https://example.com/lazysh"
            val (linkX, linkY) = printAtTop(url)
            // Holding a URL asks for the link menu; a tap would open it at once.
            assertEquals("the long press reached the native pane over the link", true, device.swipe(linkX, linkY, linkX, linkY, 150))
            val link = "[role='menu']"
            until("the terminal link menu", 15, "document.querySelector('.terminal-link-url')?.textContent === ${quoted(url)}")
            tap("$link [role='menuitem']", "Copy")
            expectCopy(url)
            evidence.put("nativeLinkCopy", true)

            val remote = "lazyshclipboard"
            val encoded = android.util.Base64.encodeToString(remote.toByteArray(), android.util.Base64.NO_WRAP)
            typeIntoTheSurface("printf '\\033]52;c;$encoded\\007'")
            val consent = "[aria-label='Remote clipboard request']"
            until("the remote clipboard confirmation", 15, "document.querySelector(${quoted("$consent pre")})?.textContent === ${quoted(remote)}")
            assertEquals("the clipboard stays unchanged before consent", url, clipboardText())
            tap("$consent button", "Allow this copy")
            expectCopy(remote)
            evidence.put("nativeOsc52ConsentCopy", true)
        } finally {
            ui { if (previous == null) clipboard.clearPrimaryClip() else clipboard.setPrimaryClip(previous) }
        }
    }

    private fun NativeSessionDriver.startNativeBenchmark(port: Int): String {
        require(port in 1..65535)
        val probe = JSONObject(PageDriver.invoke("native_terminal_probe"))
        assertEquals("the native benchmark has an adapter", true, probe.getBoolean("available"))
        instrumentation.sendStatus(2, Bundle().apply { putString("lazyshNativeBenchmarkGpu", probe.getJSONObject("adapter").toString()) })
        return startNativeSession()
    }

    private val xtermRowsSelector = ".terminal-canvas .xterm-screen .xterm-rows"

    private fun NativeSessionDriver.startXtermBenchmark(expectPrompt: Boolean = true) {
        openTerminalSettings()
        choose("input[name='terminal-engine'][value='xterm']")
        click("button[aria-label='Close Preferences']")
        connect()
        val prompt = fixture.getString("prompt").trim()
        PageDriver.poll("the packaged xterm SSH terminal", 60) {
            val rows = xtermRows()
            true.takeIf { if (expectPrompt) rows.joinToString("").trimEnd() == prompt else rows.isNotEmpty() }
        }
        assertTrue("the xterm test has no native terminal surface", ui { TerminalSurfaces.ids().isEmpty() })
        instrumentation.sendStatus(2, Bundle().apply { putString("lazyshPackagedXterm", "true") })
    }

    private fun NativeSessionDriver.xtermRows(): List<String> {
        val rows = JSONArray(js("""Array.from(
            window.__lz.find(${quoted(xtermRowsSelector)})?.children ?? [],
            row => row.textContent.replace(/\u00a0/g, " ").trimEnd())"""))
        return List(rows.length()) { rows.getString(it) }
    }

    private fun NativeSessionDriver.typeIntoXterm(command: String) {
        click("button[aria-label='Compose']")
        set(".terminal-compose textarea", command)
        val (x, y) = screenPoint(".terminal-compose button[aria-label='Send']:not(:disabled)")
        assertTrue("the composer receives the Send tap", UiDevice.getInstance(instrumentation).click(x, y))
    }

    private val streamDisplayColor: Int?
        get() = InstrumentationRegistry.getArguments().getString("lazyshStreamDisplayColor")?.toInt()

    private fun NativeSessionDriver.xtermDisplayBounds(): Rect {
        val box = JSONArray(js("""(() => {
            const r = window.__lz.find(${quoted(xtermRowsSelector)})?.getBoundingClientRect();
            return r ? [r.left, r.top, r.right, r.bottom, innerWidth] : null;
        })()"""))
        return ui { activity ->
            val web = checkNotNull(EdgeGestureExclusion.webView(activity.window.decorView))
            val origin = IntArray(2).also(web::getLocationOnScreen)
            val scale = web.width / box.getDouble(4)
            Rect(
                origin[0] + (box.getDouble(0) * scale).roundToInt(),
                origin[1] + (box.getDouble(1) * scale).roundToInt(),
                origin[0] + (box.getDouble(2) * scale).roundToInt(),
                origin[1] + (box.getDouble(3) * scale).roundToInt(),
            )
        }
    }

    private fun NativeSessionDriver.streamDisplayPixels(bounds: Rect, columns: Int, rows: Int, bottom: Boolean = false): TerminalEchoPixels {
        // The end marker paints the last cell of the first row. Include its neighbors for padding and rounding.
        val region = Rect(bounds)
        region.left = bounds.right - (bounds.width().toDouble() * 3 / columns).roundToInt()
        val band = (bounds.height().toDouble() * 2 / rows).roundToInt()
        if (bottom) region.top = bounds.bottom - band else region.bottom = bounds.top + band
        return TerminalEchoPixels(instrumentation.uiAutomation, region)
    }

    private fun NativeSessionDriver.closeXtermBenchmark(remaining: Int = 0) {
        val close = ".session-tabs button[aria-label='Disconnect $hostName']"
        val active = ".session-tab-active button[aria-label='Disconnect $hostName']"
        act("""(() => {
            const button = document.querySelector(${quoted(active)});
            if (!button || button.disabled) return false;
            button.click();
            return true;
        })()""", "disconnect the active owned xterm benchmark tab")
        until("the owned xterm tab and renderer to close", 30,
            "document.querySelectorAll(${quoted(close)}).length === $remaining && " +
            "document.querySelectorAll('.terminal-pane .xterm-screen').length === $remaining")
    }

    private fun NativeSessionDriver.measureIdle(port: Int, xterm: Boolean) {
        require(port in 1..65535)
        val prompt = fixture.getString("prompt").trim()
        val nonce = fixture.getString("nonce")
        val id = if (xterm) {
            startXtermBenchmark()
            null
        } else startNativeBenchmark(port).also {
            awaitRow(it, "the prompt before measuring idle", { row -> row.startsWith(prompt) })
            awaitInk("the prompt before measuring idle") { picture -> ink(picture, 0 until picture.height / 6) > 40 }
        }
        fun screenText() = if (id == null) xtermRows().joinToString("\n") else coreText(id)
        for ((variant, cursor) in listOf("blink-on" to 1, "blink-off" to 2)) {
            val marker = "lazysh-idle-$variant"
            val command = "printf '\\033[$cursor q%s\\n' '$marker'"
            if (id == null) {
                typeIntoXterm(command)
                PageDriver.poll("the xterm idle cursor marker") { true.takeIf { marker in xtermRows() } }
                val cursorConfigured = """(() => {
                    const cursor = window.__lz.find(${quoted(xtermRowsSelector)})?.querySelector('.xterm-cursor');
                    return !!cursor && document.hasFocus() && cursor.closest('.xterm').contains(document.activeElement)
                        && cursor.classList.contains('xterm-cursor-blink') === ${cursor == 1};
                })()"""
                until("the requested xterm cursor mode", 15, cursorConfigured)
            } else {
                typeIntoTheSurface(command)
                awaitRow(id, "the idle cursor mode", { it == marker })
            }
            repeat(3) { sample ->
                val before = screenText()
                Socket().use { socket ->
                    socket.connect(InetSocketAddress("127.0.0.1", port), 5000)
                    socket.soTimeout = 45_000
                    socket.getOutputStream().write("$nonce $variant $sample\n".toByteArray(Charsets.US_ASCII))
                    // The host samples the guest while this thread blocks and the terminal is untouched.
                    assertEquals("the host completed the idle window", "done", socket.getInputStream().bufferedReader(Charsets.US_ASCII).readLine())
                }
                assertEquals("the idle screen text stays unchanged", before, screenText())
            }
        }
        if (xterm) closeXtermBenchmark()
    }

    private fun NativeSessionDriver.fillBenchmarkHistory(id: String, prompt: String) {
        awaitRow(id, "the owned shell prompt", { it == prompt })
        typeIntoTheSurface("stty -opost; cat bench-memory.bin; printf 'lazysh-memory-filled\\r\\n'")
        awaitRow(id, "the end of 5000 lines of history", { it == "lazysh-memory-filled" })
        assertTrue("the last generated line reached the native core", coreText(id).contains("background session line 004999"))
    }

    private fun NativeSessionDriver.streamConfiguration(port: Int, columns: Int, rows: Int) = Socket().use { socket ->
        socket.connect(InetSocketAddress("127.0.0.1", port), 5000)
        socket.soTimeout = 15_000
        val nonce = fixture.getString("nonce")
        socket.getOutputStream().write("$nonce $columns $rows\n".toByteArray(Charsets.US_ASCII))
        JSONObject(socket.getInputStream().bufferedReader(Charsets.UTF_8).readLine())
    }

    private fun <T> NativeSessionDriver.measureStream(port: Int, kind: String, index: Int, measure: (java.io.BufferedReader, java.io.OutputStream) -> T): T = Socket().use { socket ->
        socket.connect(InetSocketAddress("127.0.0.1", port), 5000)
        socket.soTimeout = 60_000
        val input = socket.getInputStream().bufferedReader(Charsets.US_ASCII)
        val output = socket.getOutputStream()
        val nonce = fixture.getString("nonce")
        output.write("$nonce measure $kind $index\n".toByteArray(Charsets.US_ASCII))
        assertEquals("the host counters started", "go", input.readLine())
        measure(input, output)
    }

    private fun NativeSessionDriver.checkXtermStreams(port: Int) {
        startXtermBenchmark(expectPrompt = false)
        val backgroundCount = InstrumentationRegistry.getArguments().getString("lazyshBackgroundSessions")?.toInt() ?: 0
        repeat(backgroundCount) { position ->
            until("the xterm session at position $position", 45,
                "Array.from(document.querySelectorAll('.session-tabs [role=tab]')).length === ${position + 1}")
            PageDriver.poll("the background xterm SSH worker at position $position", 45) {
                true.takeIf { "lazysh-background-ready" in xtermRows() }
            }
            connectSavedHost()
        }
        if (backgroundCount > 0) {
            until("the foreground xterm session", 45, "document.querySelectorAll('.session-tabs [role=tab]').length === ${backgroundCount + 1}")
            PageDriver.poll("the foreground xterm SSH PTY grid") {
                true.takeIf { xtermRows().any { it.startsWith("lazysh-grid ") } }
            }
        }
        val showKeyboard = InstrumentationRegistry.getArguments().getString("lazyshShowBenchmarkKeyboard") == "true"
        if (showKeyboard) {
            val editable = "document.hasFocus() && document.activeElement?.matches('.terminal-canvas .xterm-helper-textarea:not([readonly])') === true"
            if (js(editable) != "true") {
                val (x, y) = screenPoint("button[aria-label='Show keyboard'], button[aria-label='Toggle keyboard']")
                assertTrue("the xterm keyboard button receives the tap", UiDevice.getInstance(instrumentation).click(x, y))
            }
            until("the active xterm input", 15, editable)
            PageDriver.poll("the Android keyboard to be visible", 15) {
                true.takeIf {
                    ui { activity ->
                        ViewCompat.getRootWindowInsets(activity.window.decorView)?.isVisible(WindowInsetsCompat.Type.ime()) == true
                    }
                }
            }
        }
        val requestedRows = InstrumentationRegistry.getArguments().getString("lazyshBenchmarkRows")?.toInt() ?: 0
        val requestedColumns = InstrumentationRegistry.getArguments().getString("lazyshBenchmarkColumns")?.toInt() ?: 0
        val reported = Regex("lazysh-grid ([1-9][0-9]*) ([1-9][0-9]*)")
        fun reportedGrid(): Pair<Int, Int>? {
            val visible = xtermRows()
            return visible.firstNotNullOfOrNull { row ->
                reported.matchEntire(row)?.destructured?.let { (rows, columns) ->
                    (rows.toInt() to columns.toInt()).takeIf { it.first == visible.size }
                }
            }
        }
        val (initialRows, initialColumns) = PageDriver.poll("the packaged xterm SSH PTY and viewport to agree") {
            reportedGrid()?.takeIf { (rows, columns) -> rows >= requestedRows && columns >= requestedColumns }
        }
        val rows = requestedRows.takeIf { it > 0 } ?: initialRows
        val columns = requestedColumns.takeIf { it > 0 } ?: initialColumns
        if (rows < initialRows || columns < initialColumns) {
            act("""(() => {
                const canvas = window.__lz.find(${quoted(xtermRowsSelector)})?.closest('.terminal-canvas');
                const screen = canvas?.querySelector('.xterm-screen');
                if (!screen) return false;
                const available = canvas.getBoundingClientRect();
                const grid = screen.getBoundingClientRect();
                if ($rows < $initialRows) {
                    const cell = grid.height / $initialRows;
                    canvas.style.maxHeight = (available.height - cell * ($initialRows - $rows)) + 'px';
                }
                if ($columns < $initialColumns) {
                    const cell = grid.width / $initialColumns;
                    canvas.style.maxWidth = (available.width - cell * ($initialColumns - $columns)) + 'px';
                }
                return true;
            })()""", "cap the xterm benchmark pane to ${columns}×$rows")
            PageDriver.poll("the packaged xterm SSH PTY to match the requested grid") {
                true.takeIf { reportedGrid() == (rows to columns) }
            }
        }
        val configuration = streamConfiguration(port, columns, rows)
        val order = configuration.getJSONArray("order")
        val screens = configuration.getJSONObject("screens")
        if (configuration.has("thermalMs")) {
            checkXtermThermalStreams(port, configuration.getLong("thermalMs"), screens.getJSONObject("plain"))
            closeXtermBenchmark()
            return
        }
        for (index in 0 until order.length()) {
            val kind = order.getString(index)
            require(kind in listOf("plain", "ansi", "redraw", "shell", "flood"))
            val marker = "lazysh-stream-$index-ready"
            val workload = screens.getJSONObject(kind)
            fun rowsFrom(json: JSONArray) = List(json.length()) { json.getString(it) }
            val expected = rowsFrom(workload.getJSONArray("rows"))
            val keys = workload.optJSONArray("keys")
            val checkpoints = workload.optJSONArray("checkpoints")
            val burstMs = JSONArray()
            PageDriver.poll("the staged xterm stream at the benchmark grid") {
                val visible = xtermRows()
                true.takeIf { marker in visible && visible.size == expected.size }
            }
            val color = streamDisplayColor
            val displayColors = workload.optJSONArray("displayColors")
            val displayBounds = color?.let { xtermDisplayBounds() }
            val display = displayBounds?.takeIf { displayColors == null }?.let { streamDisplayPixels(it, columns.toInt(), rows.toInt()) }
            val displayBursts = JSONArray()
            var streamDisplayMs: Double? = null
            val elapsed = measureStream(port, kind, index) { input, output ->
                val observedMs = if (keys != null) {
                    var totalMs = 0.0
                    repeat(keys.length()) { key ->
                        val capture = streamDisplayPixels(checkNotNull(displayBounds), columns.toInt(), rows.toInt(), bottom = true)
                        output.write("start\n".toByteArray(Charsets.US_ASCII))
                        assertEquals("the host armed the next xterm flood echo", "ready", input.readLine())
                        val started = ui { activity ->
                            val web = checkNotNull(EdgeGestureExclusion.webView(activity.window.decorView))
                            val editor = checkNotNull(web.onCreateInputConnection(EditorInfo()))
                            val began = System.nanoTime()
                            assertTrue("the WebView accepts flood key $key", editor.commitText(keys.getString(key), 1))
                            began
                        }
                        val elapsed = capture.awaitColor(checkNotNull(displayColors).getInt(key), started)
                        displayBursts.put(elapsed)
                        burstMs.put(elapsed)
                        totalMs += elapsed
                        assertTrue("the fixture echoed flood key $key", input.readLine().toLong() > 0)
                        output.write("done\n".toByteArray(Charsets.US_ASCII))
                    }
                    PageDriver.poll("the exact packaged xterm flood screen") { true.takeIf { xtermRows() == expected } }
                    totalMs
                } else if (checkpoints == null) {
                    val started = System.nanoTime()
                    output.write("start\n".toByteArray(Charsets.US_ASCII))
                    if (display != null) streamDisplayMs = display.awaitColor(checkNotNull(color), started)
                    PageDriver.poll("the exact packaged xterm $kind screen", 30) { true.takeIf { xtermRows() == expected } }
                    val elapsed = (System.nanoTime() - started) / 1_000_000.0
                    output.write("done\n".toByteArray(Charsets.US_ASCII))
                    elapsed
                } else {
                    var totalMs = 0.0
                    repeat(checkpoints.length()) { burst ->
                        val screen = rowsFrom(checkpoints.getJSONArray(burst))
                        val capture = displayBounds?.let { streamDisplayPixels(it, columns.toInt(), rows.toInt()) }
                        val started = System.nanoTime()
                        output.write("start\n".toByteArray(Charsets.US_ASCII))
                        if (capture != null) displayBursts.put(capture.awaitColor(checkNotNull(displayColors).getInt(burst), started))
                        while (xtermRows() != screen) {
                            assertTrue("the exact xterm shell screen for burst $burst", System.nanoTime() - started < 5_000_000_000L)
                            Thread.sleep(4)
                        }
                        val elapsed = (System.nanoTime() - started) / 1_000_000.0
                        burstMs.put(elapsed)
                        totalMs += elapsed
                        output.write("done\n".toByteArray(Charsets.US_ASCII))
                    }
                    assertEquals("the final xterm shell screen", expected, xtermRows())
                    totalMs
                }
                assertEquals("the host captured the counters", "done", input.readLine())
                output.write("verified\n".toByteArray(Charsets.US_ASCII))
                assertEquals("the host released the verified screen", "verified", input.readLine())
                observedMs
            }
            val sample = JSONObject().put("workload", kind).put("domObservationMs", elapsed).put("fixtureBytes", workload.getLong("bytes"))
            if (checkpoints != null || keys != null) sample.put("burstMs", burstMs)
            if (displayColors != null) sample.put("streamDisplayBurstsMs", displayBursts)
            streamDisplayMs?.let { sample.put("streamDisplayMs", it) }
            instrumentation.sendStatus(2, Bundle().apply { putString("lazyshXtermStreamObservation", sample.toString()) })
        }
        for (remaining in backgroundCount downTo 0) closeXtermBenchmark(remaining)
    }

    private fun NativeSessionDriver.checkStreamedBenchmarkScreens(port: Int) {
        var id = startNativeBenchmark(port)
        val prompt = fixture.getString("prompt").trim()
        awaitRow(id, "the prompt before the streamed benchmark", { it.startsWith(prompt) })
        awaitInk("the prompt before the streamed benchmark") { ink(it, 0 until it.height / 6) > 40 }
        val background = mutableListOf<String>()
        val backgroundCount = InstrumentationRegistry.getArguments().getString("lazyshBackgroundSessions")?.toInt() ?: 0
        require(backgroundCount in listOf(0, 4, 9))
        repeat(backgroundCount) { slot ->
            fillBenchmarkHistory(id, prompt)
            if (streamDisplayColor != null) {
                typeIntoTheSurface("sh bench-background.sh ${slot + 1}")
                awaitRow(id, "the background SSH worker", { it == "lazysh-background-ready" })
            } else {
                val index = "\$index"
                val chunk = "\$chunk"
                typeIntoTheSurface("index=0; while :; do while [ ! -f bench-$index.go-background ]; do sleep .01; done; " +
                    "chunk=0; while [ -f bench-$index.go-background ]; do dd if=bench-memory.bin bs=16384 count=1 status=none; " +
                    "chunk=\$((chunk+1)); printf \"\\r\\nw9-$index-$chunk\\r\\n\"; sleep .01; done; index=\$((index+1)); done")
            }
            background.add(id)
            connectSavedHost()
            id = PageDriver.poll("a new native session", 45) { ui { TerminalSurfaces.ids().singleOrNull { it !in background } } }
        }
        if (background.isNotEmpty()) fillBenchmarkHistory(id, prompt)
        fun terminalGrid() = JSONObject(invoke("terminal_core_snapshot", id)).getJSONObject("state")
        val showKeyboard = InstrumentationRegistry.getArguments().getString("lazyshShowBenchmarkKeyboard") == "true"
        fun keyboardVisible() = ui { activity ->
            ViewCompat.getRootWindowInsets(activity.window.decorView)?.isVisible(WindowInsetsCompat.Type.ime()) == true
        }
        fun settledGrid(): JSONObject {
            var previous: Triple<Int, Int, Boolean>? = null
            var stableSince = System.nanoTime()
            return PageDriver.poll("the native benchmark grid to settle", 15) {
                val state = terminalGrid()
                val size = Triple(state.getInt("columns"), state.getInt("rows"), keyboardVisible())
                if (size != previous) {
                    previous = size
                    stableSince = System.nanoTime()
                }
                state.takeIf {
                    (!showKeyboard || size.third) && size.first > 0 && size.second > 0 &&
                        System.nanoTime() - stableSince >= 500_000_000
                }
            }
        }
        val target = InstrumentationRegistry.getArguments().getString("lazyshBenchmarkRows")?.toInt() ?: 0
        val grid = if (showKeyboard || target > 0) {
            if (showKeyboard && !keyboardVisible()) click("button[aria-label='Show keyboard'], button[aria-label='Toggle keyboard']")
            val initial = settledGrid()
            val initialRows = initial.getInt("rows")
            require(target in 0..initialRows) { "Requested $target rows, but only $initialRows fit" }
            if (target == 0 || target == initialRows) initial else {
                // Let the normal surface placement resize both the renderer and the SSH PTY.
                act("""(() => {
                    const pane = window.__lz.find(${quoted(nativePane)});
                    if (!pane) return false;
                    pane.style.maxHeight = (pane.getBoundingClientRect().height * $target / $initialRows) + 'px';
                    return true;
                })()""", "cap the benchmark pane to $target rows")
                PageDriver.poll("the resized native grid to report $target rows", 15) {
                    true.takeIf { terminalGrid().getInt("rows") == target }
                }
                settledGrid().also {
                    assertEquals("the requested benchmark rows", target, it.getInt("rows"))
                    assertEquals("the original benchmark columns", initial.getInt("columns"), it.getInt("columns"))
                }
            }
        } else settledGrid()
        if (showKeyboard || target > 0) {
            val expectedSize = "lazysh-grid ${grid.getInt("rows")} ${grid.getInt("columns")}"
            typeIntoTheSurface("printf 'lazysh-grid %s\\r\\n' \"\$(stty size)\"")
            awaitRow(id, "the remote benchmark PTY to match the rendered grid", { it == expectedSize })
        }
        val configuration = streamConfiguration(port, grid.getInt("columns"), grid.getInt("rows"))
        val screens = configuration.getJSONObject("screens")
        if (configuration.has("thermalMs")) {
            checkThermalStreams(id, port, configuration.getLong("thermalMs"), screens.getJSONObject("plain"))
            return
        }
        val runs = configuration.getInt("runs")
        require(runs in 1..5)
        val order = configuration.getJSONArray("order")
        for (index in 0 until order.length()) {
            val kind = order.getString(index)
            require(kind in listOf("plain", "ansi", "redraw", "shell", "input", "repeat", "ime", "commit", "flood"))
            val workload = screens.getJSONObject(kind)
            val rows = workload.getJSONArray("rows")
            val expected = List(rows.length()) { rows.getString(it) }
            val flood = kind == "flood"
            val inputRun = flood || kind in listOf("input", "repeat", "ime", "commit")
            val marker = if (inputRun) "lazysh-input-ready" else "lazysh-stream-$index-ready"
            val reset = "\u001b[2 q\u001b[2J\u001b[H"
            val resetOutput = "printf '\\033[2 q\\033[2J\\033[H${if (kind == "commit") "\\033[?25l" else ""}'"
            val burstSizes = workload.optJSONArray("bursts")
            val keys = workload.optJSONArray("keys")
            val parts = if (keys != null) List(keys.length()) { keys.getString(it).toByteArray(Charsets.UTF_8).size.toLong() }
                else if (burstSizes == null) listOf(workload.getLong("bytes"))
                else List(burstSizes.length()) { burstSizes.getLong(it) }
            val gate = "bench-$index.go"
            val payload = if (burstSizes == null) {
                "while [ ! -f $gate ]; do sleep .01; done; $resetOutput; dd if=bench-$kind.bin bs=16384 status=none"
            } else {
                val burst = "${'$'}burst"
                "burst=0; while [ $burst -lt ${parts.size} ]; do while [ ! -f $gate-$burst ]; do sleep .002; done; " +
                    "if [ $burst -eq 0 ]; then $resetOutput; printf '%s' '${'$'} '; fi; " +
                    "cat bench-shell-$burst.bin; burst=\$((burst+1)); done"
            }
            // Stage the command and its echo before opening the host counter window.
            if (inputRun) {
                val command = if (flood) "python3 bench-flood.py $gate bench-flood.bin ${parts.size}" +
                    if (workload.has("displayColors")) " bench-flood-markers.json" else ""
                    else "dd bs=1 count=${workload.getLong("bytes")} status=none"
                typeIntoTheSurface("stty -icanon -echo -opost; $resetOutput; printf '%s\\r\\n' '$marker'; $command; while [ -f $gate ]; do sleep .01; done; stty icanon echo; printf '\\r\\n'")
            }
            else typeIntoTheSurface("stty -opost; printf '%s\\r\\n' '$marker'; $payload; while [ -f $gate ]; do sleep .01; done; printf '\\r\\n'")
            awaitRow(id, "the staged stream", { it == marker })
            val before = PageDriver.poll("the staged stream marker to be presented", 5) {
                NativeBenchmark.presented(id)?.takeIf { it[0] == it[2] }
            }
            val stagedScreen = surfacePixels()
            var target = before[2] + if (inputRun) 0 else reset.length + if (burstSizes != null) 2 else 0
            val timings = mutableListOf<Double>()
            val displayTimings = mutableListOf<Double>()
            val backgroundChunks = JSONArray()
            val color = streamDisplayColor
            val displayColors = workload.optJSONArray("displayColors")
            val displayBounds = color?.let { surfaceBounds() }
            val display = displayBounds?.takeIf { displayColors == null }?.let { streamDisplayPixels(it, grid.getInt("columns"), grid.getInt("rows")) }
            val displayBursts = JSONArray()
            var streamDisplayMs: Double? = null
            val presented = measureStream(port, kind, index) { input, output ->
                val editor = if (inputRun) terminalEditor() else null
                if (inputRun && !flood) {
                    output.write("start\n".toByteArray(Charsets.US_ASCII))
                    assertEquals("the host armed the input run", "ready", input.readLine())
                }
                val progress = Regex("w9-$index-([1-9][0-9]*)")
                fun backgroundProgress(session: String, previous: Long = 0): Long {
                    var last = ""
                    try {
                        return PageDriver.poll("W9 background output during run $index", 20) {
                            last = coreText(session)
                            last.lineSequence().mapNotNull { row -> progress.matchEntire(row.trim())?.groupValues?.get(1)?.toLong() }
                                .maxOrNull()?.takeIf { it > previous }
                        }
                    } catch (error: AssertionError) {
                        throw AssertionError("W9 background screen after chunk $previous: ${last.takeLast(420)}", error)
                    }
                }
                val initialProgress = if (flood) emptyList() else background.map { backgroundProgress(it) }
                val visibleEcho = if (kind == "commit") {
                    val bounds = surfaceBounds()
                    val columns = grid.getInt("columns")
                    val rows = grid.getInt("rows")
                    val echoRows = (parts.size + columns - 1) / columns
                    val rowHeight = bounds.height().toDouble() / rows
                    val top = bounds.top
                    bounds.top = top + rowHeight.roundToInt()
                    bounds.bottom = top + ((echoRows + 1) * rowHeight).roundToInt()
                    TerminalEchoPixels(instrumentation.uiAutomation, bounds)
                } else null
                val connection = if (kind == "ime" || kind == "commit" || (flood && displayColors != null)) ui {
                    checkNotNull(editor?.onCreateInputConnection(EditorInfo()))
                } else null
                val submissions = parts.mapIndexed { keyIndex, size ->
                    if (flood) {
                        output.write("start\n".toByteArray(Charsets.US_ASCII))
                        assertEquals("the host armed the next flood echo", "ready", input.readLine())
                    } else target += size
                    val capture = displayBounds?.takeIf { displayColors != null }?.let {
                        streamDisplayPixels(it, grid.getInt("columns"), grid.getInt("rows"), bottom = flood)
                    }
                    val started = if (editor == null) System.nanoTime().also {
                        output.write("start\n".toByteArray(Charsets.US_ASCII))
                    } else ui {
                        val key = checkNotNull(keys).getString(keyIndex)
                        if (connection != null) {
                            if (kind == "ime") assertTrue("the native editor accepted composition", connection.setComposingText(key, 1))
                            val began = System.nanoTime()
                            assertTrue("the native editor accepted IME commit", connection.commitText(key, 1))
                            began
                        } else {
                            val code = KeyEvent.KEYCODE_A + (key.single() - 'a')
                            val uptime = android.os.SystemClock.uptimeMillis()
                            val repeat = if (kind == "repeat") keyIndex / 10 else 0
                            val began = System.nanoTime()
                            assertTrue("the native editor accepted a key down",
                                editor.dispatchKeyEvent(KeyEvent(uptime, uptime, KeyEvent.ACTION_DOWN, code, repeat)))
                            if (kind != "repeat" || keyIndex == parts.lastIndex)
                                editor.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
                            began
                        }
                    }
                    if (capture != null) displayBursts.put(capture.awaitColor(checkNotNull(displayColors).getInt(keyIndex), started))
                    if (display != null) streamDisplayMs = display.awaitColor(checkNotNull(color), started)
                    if (visibleEcho != null) displayTimings.add(visibleEcho.awaitEcho(started / 1e6))
                    if (flood) target = before[2] + input.readLine().toLong()
                    var sample: LongArray?
                    do {
                        sample = NativeBenchmark.presented(id)
                        if (sample != null && sample[0] == target && sample[2] == target && sample[1] >= started) break
                        assertTrue("the full $kind stream reaches watermark $target", System.nanoTime() - started < 5_000_000_000L)
                        Thread.sleep(4)
                    } while (true)
                    val completed = checkNotNull(sample)
                    timings.add((completed[1] - started) / 1_000_000.0)
                    if (!inputRun || flood) output.write("done\n".toByteArray(Charsets.US_ASCII))
                    if (burstSizes != null) Thread.sleep(4)
                    if (kind == "repeat") {
                        val remaining = 33 - (System.nanoTime() - started) / 1_000_000
                        if (remaining > 0) Thread.sleep(remaining)
                    }
                    completed
                }
                background.take(initialProgress.size).forEachIndexed { position, session ->
                    val initial = initialProgress[position]
                    backgroundChunks.put(backgroundProgress(session, initial) - initial)
                }
                if (inputRun && !flood) output.write("done\n".toByteArray(Charsets.US_ASCII))
                assertEquals("the host captured the counters", "done", input.readLine())
                var observed = emptyList<String>()
                var readback = "unavailable"
                try {
                    PageDriver.poll("the exact $kind benchmark screen", 45) {
                        val snapshot = JSONObject(invoke("terminal_core_snapshot", id))
                        val window = snapshot.getJSONObject("window")
                        val texts = window.getJSONArray("rows")
                        val top = snapshot.getJSONObject("state").getJSONObject("viewport").getInt("top")
                        val first = top - window.getInt("first")
                        val state = snapshot.getJSONObject("state")
                        readback = "${state.getInt("columns")}x${state.getInt("rows")} first=$first available=${texts.length()} ime=${keyboardVisible()}"
                        if (first < 0 || first + expected.size > texts.length()) return@poll null
                        observed = List(expected.size) { texts.getString(first + it).trimEnd() }
                        observed.takeIf { it == expected }
                    }
                } catch (error: AssertionError) {
                    val differing = expected.zip(observed).count { (want, got) -> want != got }
                    throw AssertionError("$kind grid compared ${observed.size}/${expected.size} rows, $differing different; grid=$readback; last row=${observed.lastOrNull()}", error)
                }
                if (showKeyboard) {
                    val current = terminalGrid()
                    for (dimension in listOf("columns", "rows")) {
                        assertEquals("the native grid keeps its $dimension during IME input", grid.getInt(dimension), current.getInt(dimension))
                    }
                }
                settledAfter("the rendered $kind benchmark screen", stagedScreen)
                output.write("verified\n".toByteArray(Charsets.US_ASCII))
                assertEquals("the host released the verified screen", "verified", input.readLine())
                submissions.last()
            }
            evidence.put("$kind-$index", timings.sum())
            val sample = JSONObject().put("workload", kind).put("submittedMs", timings.sum())
                .put("presentedBytes", presented[0]).put("processedBytes", presented[2])
            if (displayColors != null) sample.put("streamDisplayBurstsMs", displayBursts)
            streamDisplayMs?.let { sample.put("streamDisplayMs", it) }
            if (background.isNotEmpty() && !flood) sample.put("backgroundChunks", backgroundChunks)
            if (kind == "commit") sample.put("androidDispatchToDisplayCaptureMs", JSONArray(displayTimings))
            if (inputRun || burstSizes != null) sample.put("burstMs", JSONArray(timings))
            instrumentation.sendStatus(2, Bundle().apply { putString("lazyshNativeBenchmarkSubmission", sample.toString()) })
            awaitRow(id, "the returned shell prompt", { it == prompt })
        }
        if (background.isNotEmpty()) {
            background.add(id)
            closeBenchmarkSessions(background)
        }
        Evidence.record("native-streamed-benchmark", evidence)
    }

    private fun NativeSessionDriver.checkThermalStreams(id: String, port: Int, durationMs: Long, workload: JSONObject) {
        val rows = workload.getJSONArray("rows")
        val expected = List(rows.length()) { rows.getString(it) }
        val payloadBytes = workload.getLong("bytes")
        val reset = "\u001b[2 q\u001b[2J\u001b[H"
        val gate = "bench-0.go"
        typeIntoTheSurface("stty -echo -icanon -opost; printf 'lazysh-thermal-ready\\r\\n'; " +
            "while [ ! -f $gate ]; do sleep .01; done; while :; do " +
            "printf '\\033[2 q\\033[2J\\033[H'; dd if=bench-plain.bin bs=16384 status=none; " +
            "c=\$(dd bs=1 count=1 status=none); [ \"\$c\" = q ] && break; done; stty icanon echo; printf '\\r\\n'")
        awaitRow(id, "the staged thermal stream", { it == "lazysh-thermal-ready" })
        val before = PageDriver.poll("the thermal marker to be presented", 5) {
            NativeBenchmark.presented(id)?.takeIf { it[0] == it[2] }
        }
        var target = before[2]
        measureStream(port, "plain", 0) { input, output ->
            output.write("start\n".toByteArray(Charsets.US_ASCII))
            repeatThermalStreams(durationMs, payloadBytes, {
                target += reset.length + payloadBytes
                val streamStarted = System.nanoTime()
                do {
                    val sample = NativeBenchmark.presented(id)
                    if (sample != null && sample[0] == target && sample[2] == target) break
                    assertTrue("the thermal stream reaches watermark $target", System.nanoTime() - streamStarted < 45_000_000_000L)
                    Thread.sleep(4)
                } while (true)
                PageDriver.poll<Boolean>("the exact thermal benchmark screen", 45) {
                    val snapshot = JSONObject(invoke("terminal_core_snapshot", id))
                    val window = snapshot.getJSONObject("window")
                    val texts = window.getJSONArray("rows")
                    val first = snapshot.getJSONObject("state").getJSONObject("viewport").getInt("top") - window.getInt("first")
                    if (first < 0 || first + expected.size > texts.length()) return@poll null
                    true.takeIf { List(expected.size) { texts.getString(first + it).trimEnd() } == expected }
                }
            }) { finished ->
                PageDriver.invoke("write_stdin", "{sessionId:${quoted(id)},data:${quoted(if (finished) "q" else "\n")}}")
            }
            output.write("done\n".toByteArray(Charsets.US_ASCII))
            assertEquals("the host accepted the thermal stream", "verified", input.readLine())
        }
        awaitRow(id, "the returned shell prompt after thermal output", { it == fixture.getString("prompt").trim() })
    }

    /** Calls [stream] until [durationMs] passed, then [resume], and reports the payload drawn in windows of about 30 s. */
    private fun NativeSessionDriver.repeatThermalStreams(durationMs: Long, payloadBytes: Long, stream: () -> Unit, resume: (finished: Boolean) -> Unit) {
        require(durationMs in 1000..1_800_000)
        // The seeded final line may extend beyond the requested 4 MiB by one grid row.
        require(payloadBytes in (4L shl 20)..((4L shl 20) + 202))
        val started = System.nanoTime()
        var windowStart = started
        var streams = 0L
        var bytes = 0L
        val intervalMs = if (durationMs <= 2000) 1000L else 30_000L
        do {
            stream()
            streams++
            bytes += payloadBytes
            val now = System.nanoTime()
            val elapsedMs = (now - started) / 1_000_000.0
            if ((now - windowStart) / 1_000_000 >= intervalMs || elapsedMs >= durationMs) {
                val sample = JSONObject().put("elapsedMs", elapsedMs).put("windowMs", (now - windowStart) / 1_000_000.0)
                    .put("streams", streams).put("bytes", bytes)
                instrumentation.sendStatus(2, Bundle().apply { putString("lazyshNativeThermalWindow", sample.toString()) })
                windowStart = now
                streams = 0
                bytes = 0
            }
            val finished = elapsedMs >= durationMs
            resume(finished)
        } while (!finished)
    }

    /** The same sustained workload through the packaged xterm.js: the host clears the screen and draws it again on each `next`. */
    private fun NativeSessionDriver.checkXtermThermalStreams(port: Int, durationMs: Long, workload: JSONObject) {
        val rows = workload.getJSONArray("rows")
        val expected = List(rows.length()) { rows.getString(it) }
        measureStream(port, "plain", 0) { input, output ->
            fun next(what: String, drawn: (List<String>) -> Boolean) {
                output.write("next\n".toByteArray(Charsets.US_ASCII))
                val started = System.nanoTime()
                while (!drawn(xtermRows())) {
                    assertTrue(what, System.nanoTime() - started < 45_000_000_000L)
                    Thread.sleep(16)
                }
            }
            output.write("start\n".toByteArray(Charsets.US_ASCII))
            // A drawn screen equals the one before it, so it is cleared first: only the new stream can bring it back.
            repeatThermalStreams(durationMs, workload.getLong("bytes"), {
                next("the cleared xterm thermal screen") { screen -> screen.all { it.isEmpty() } }
                next("the exact xterm thermal screen") { it == expected }
            }) {}
            output.write("done\n".toByteArray(Charsets.US_ASCII))
            assertEquals("the host accepted the thermal stream", "verified", input.readLine())
        }
    }

    private fun NativeSessionDriver.closeBenchmarkSessions(ids: MutableList<String>) {
        while (ids.isNotEmpty()) {
            val id = PageDriver.poll("the active native surface before closing") {
                ui { TerminalSurfaces.ids().singleOrNull { it in ids } }
            }
            click("button.mobile-tools, button[aria-label='Workspace tools']")
            click(".workspace-tools-end", "End $hostName connection")
            ids.remove(id)
            until("the closed terminal tab to disappear", 30, "document.querySelectorAll('.session-tabs [role=tab]').length === ${ids.size}")
            PageDriver.poll("the closed Android surface to retire") { ui { true.takeIf { id !in TerminalSurfaces.ids() } } }
            PageDriver.poll("the closed native core to retire") {
                true.takeIf { invoke("terminal_core_text", id) == "error No native terminal core for this session" }
            }
        }
    }

    private fun NativeSessionDriver.checkSessionMemory(port: Int, xterm: Boolean) {
        val ids = mutableListOf<String>()
        if (xterm) startXtermBenchmark() else ids.add(startNativeBenchmark(port))
        val prompt = fixture.getString("prompt").trim()
        val nonce = fixture.getString("nonce")
        val marker = "lazysh-memory-filled"
        fun measure(count: Int, cycle: Int = 0) {
            Socket().use { socket ->
                socket.connect(InetSocketAddress("127.0.0.1", port), 5000)
                socket.soTimeout = 20_000
                socket.getOutputStream().write("$nonce memory $count $cycle\n".toByteArray(Charsets.US_ASCII))
                assertEquals("the host captured PSS with $count sessions", "done", socket.getInputStream().bufferedReader(Charsets.US_ASCII).readLine())
            }
        }
        fun awaitXtermHistory(count: Int) {
            PageDriver.poll("each of the $count xterm sessions to receive its history", 45) {
                val result = js("""Array.from(document.querySelectorAll(${quoted(xtermRowsSelector)}))
                    .filter(rows => Array.from(rows.children).some(row => row.textContent.trim() === ${quoted(marker)})).length""")
                true.takeIf { result == count.toString() }
            }
            assertTrue("the active xterm session receives the final history line",
                xtermRows().any { it.startsWith("background session line 004999") })
            assertTrue("xterm allocates no native surface", ui { TerminalSurfaces.ids().isEmpty() })
        }
        if (!xterm) awaitRow(ids.single(), "the first owned shell prompt", { it == prompt })
        measure(1)
        var count = 1
        if (xterm) awaitXtermHistory(count) else fillBenchmarkHistory(ids.single(), prompt)
        fun openFilled() {
            connectSavedHost()
            count++
            if (xterm) awaitXtermHistory(count) else {
                val id = PageDriver.poll("a new native session", 45) { ui { TerminalSurfaces.ids().singleOrNull { it !in ids } } }
                ids.add(id)
                fillBenchmarkHistory(id, prompt)
            }
        }
        fun closeAll() {
            if (xterm) while (count > 0) closeXtermBenchmark(--count)
            else closeBenchmarkSessions(ids)
            count = 0
        }
        for (sessions in 2..10) {
            openFilled()
            if (sessions == 5 || sessions == 10) {
                for (id in ids) assertTrue("a retained native session still has its history", coreText(id).contains(marker))
                measure(sessions)
            }
        }
        closeAll()
        for (cycle in 1..5) {
            repeat(5) { openFilled() }
            closeAll()
            measure(0, cycle)
        }
    }

    // The W12 idle variants of the native arm (`--check-input`) through packaged xterm, and the letter commits of `--check-commit`.
    private fun NativeSessionDriver.checkXtermSshEcho(kind: String) {
        val choice = "input[name='terminal-engine'][value='xterm']"
        openTerminalSettings()
        choose(choice)
        until("xterm chosen", 30, "document.querySelector(${quoted(choice)}).checked")
        click("button[aria-label='Close Preferences']")
        val screen = ".terminal-canvas .xterm-screen"
        val prompt = quoted(fixture.getString("prompt").trim())
        val ready = """(() => {
            const screen = window.__lz.find(${quoted(screen)});
            return screen?.querySelector('.xterm-rows')?.textContent.trimEnd() === $prompt
                && !document.querySelector(${quoted(nativePane)});
        })()"""
        connect(ready)
        until("the owned SSH prompt on xterm", 60, ready)

        require(kind in listOf("commit", "input", "repeat", "ime"))
        val keys = if (kind == "ime") List(50) { "word$it" }
            else List(if (kind == "repeat") 150 else 200) { "abcdefghij"[it % 10].toString() }
        val expected = keys.joinToString("")
        val marker = "lazysh-xterm-echo-ready"
        val command = "stty -icanon -echo -opost; printf '\\033[?25l\\033[2J\\033[H%s %s\\r\\n' '$marker' \"\$(stty size)\"; " +
            "dd bs=1 count=${expected.length} status=none; stty icanon echo; printf '\\r\\nlazysh-grid %s\\r\\n' \"\$(stty size)\""
        click("button[aria-label='Compose']")
        set(".terminal-compose textarea", command)
        val (sendX, sendY) = screenPoint(".terminal-compose button[aria-label='Send']:not(:disabled)")
        assertTrue("the composer receives the Send tap", UiDevice.getInstance(instrumentation).click(sendX, sendY))
        val firstRow = "window.__lz.find(${quoted(screen)})?.querySelector('.xterm-rows > div')?.textContent.trimEnd()"
        until("the remote raw echo program", 60, "$firstRow?.startsWith(${quoted("$marker ")}) === true")
        val size = Regex("$marker ([1-9][0-9]*) ([1-9][0-9]*)").matchEntire(JSONTokener(js(firstRow)).nextValue() as String)
        val (promptRows, cols) = checkNotNull(size) { "the SSH PTY's rows and columns" }.destructured
        val editorReady = """(() => {
            const editor = document.activeElement;
            return editor.matches('.terminal-canvas .xterm-helper-textarea') && !editor.readOnly;
        })()"""
        if (js(editorReady) != "true") click("button[aria-label='Show keyboard'], button[aria-label='Toggle keyboard']")
        until("the active xterm keyboard editor", 15, editorReady)

        fun keyboardVisible() = ui { activity ->
            ViewCompat.getRootWindowInsets(activity.window.decorView)?.isVisible(WindowInsetsCompat.Type.ime()) == true
        }
        var lastRows = 0
        var stableSince = 0L
        PageDriver.poll("the xterm grid to settle with the keyboard visible", 15) {
            val keyboardVisible = keyboardVisible()
            val rows = js("window.__lz.find(${quoted(screen)})?.querySelector('.xterm-rows')?.children.length").toIntOrNull() ?: 0
            if (!keyboardVisible || rows != lastRows) {
                lastRows = rows
                stableSince = System.nanoTime()
            }
            true.takeIf { keyboardVisible && rows > 0 && System.nanoTime() - stableSince >= 500_000_000 }
        }

        // Each WebView timestamp falls inside its Android call interval.
        fun clockOffset() = List(8) {
            val before = System.nanoTime() / 1e6
            val web = js("performance.now()").toDouble()
            val after = System.nanoTime() / 1e6
            (before - web) to (after - web)
        }.reduce { left, right -> maxOf(left.first, right.first) to minOf(left.second, right.second) }
        val beforeClock = clockOffset()

        assertEquals("observe trusted keys and rendered echoes", "true", js("""(() => {
            const screen = window.__lz.find(${quoted(screen)});
            const rows = screen.querySelector('.xterm-rows');
            const editor = screen.parentElement.querySelector('.xterm-helper-textarea');
            const keys = ${JSONArray(keys)};
            const proof = { samples: [], renderedAt: [], rows: 0, stable: true };
            let started, framePort;
            const connectPort = event => {
                if (event.data !== 'lazysh-xterm-frame-probe' || event.ports.length !== 1) return;
                framePort = event.ports[0];
                window.removeEventListener('message', connectPort);
                proof.framePortReady = true;
            };
            window.addEventListener('message', connectPort);
            const key = ${kind == "input" || kind == "repeat"};
            // A composition has no trusted compositionend here: its last beforeinput is the commit.
            editor.addEventListener(key ? 'keydown' : 'beforeinput', event => {
                if (event.isTrusted && (key ? event.key : event.data) === keys[proof.samples.length]) started = event.timeStamp;
            }, true);
            const observer = new MutationObserver(() => {
                if (started === undefined) return;
                const count = proof.samples.length + 1;
                const lines = Array.from(rows.children, row => row.textContent.trimEnd());
                if (lines[0] !== ${quoted("$marker $promptRows $cols")} || !lines.slice(1).join('').startsWith(keys.slice(0, count).join(''))) return;
                if (count === 1) proof.rows = rows.children.length;
                else proof.stable &&= rows.children.length === proof.rows;
                const renderedAt = performance.now();
                proof.samples.push(renderedAt - started);
                proof.renderedAt.push(renderedAt);
                framePort.postMessage(String(count));
                started = undefined;
                if (count === keys.length) observer.disconnect();
            });
            observer.observe(rows, { subtree: true, childList: true, characterData: true });
            window.__lazyshXtermEcho = proof;
            return true;
        })()"""))
        check(Build.VERSION.SDK_INT >= 29) { "Frame submission measurement requires Android 10" }
        val frames = LinkedBlockingQueue<Pair<Int, Double>>()
        val port = ui { activity ->
            val web = checkNotNull(EdgeGestureExclusion.webView(activity.window.decorView)) as WebView
            check(web.isAttachedToWindow && web.isHardwareAccelerated)
            val (local, page) = web.createWebMessageChannel()
            local.setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
                override fun onMessage(port: WebMessagePort, message: WebMessage) {
                    val echo = checkNotNull(message.data?.toIntOrNull())
                    web.postVisualStateCallback(echo.toLong(), object : WebView.VisualStateCallback() {
                        override fun onComplete(requestId: Long) {
                            web.viewTreeObserver.registerFrameCommitCallback {
                                frames.add(requestId.toInt() to System.nanoTime() / 1e6)
                            }
                            web.invalidate()
                        }
                    })
                }
            })
            web.postWebMessage(WebMessage("lazysh-xterm-frame-probe", arrayOf(page)), Uri.parse(checkNotNull(web.url)))
            local
        }
        val echoBounds = JSONArray(js("""(() => {
            const rows = window.__lz.find(${quoted(screen)}).querySelectorAll('.xterm-rows > div');
            const first = rows[1].getBoundingClientRect();
            const last = rows[${(expected.length + cols.toInt() - 1) / cols.toInt()}].getBoundingClientRect();
            return [first.left, first.top, first.right, last.bottom, innerWidth];
        })()"""))
        val pixels = ui { activity ->
            val web = checkNotNull(EdgeGestureExclusion.webView(activity.window.decorView))
            val origin = IntArray(2).also(web::getLocationOnScreen)
            val scale = web.width / echoBounds.getDouble(4)
            val bounds = Rect(
                origin[0] + (echoBounds.getDouble(0) * scale).roundToInt(),
                origin[1] + (echoBounds.getDouble(1) * scale).roundToInt(),
                origin[0] + (echoBounds.getDouble(2) * scale).roundToInt(),
                origin[1] + (echoBounds.getDouble(3) * scale).roundToInt(),
            )
            bounds
        }.let { TerminalEchoPixels(instrumentation.uiAutomation, it) }
        val displayTimings = mutableListOf<Double>()
        val dispatches = mutableListOf<Double>()
        val frameTimings = mutableListOf<Double>()
        try {
            until("the WebView frame probe port", 10, "window.__lazyshXtermEcho.framePortReady === true")
            for ((index, key) in keys.withIndex()) {
                val dispatchedAt = ui { activity ->
                    val web = checkNotNull(EdgeGestureExclusion.webView(activity.window.decorView))
                    if (kind == "input" || kind == "repeat") {
                        val code = KeyEvent.KEYCODE_A + (key.single() - 'a')
                        val uptime = android.os.SystemClock.uptimeMillis()
                        val repeat = if (kind == "repeat") index / 10 else 0
                        val started = System.nanoTime() / 1e6
                        assertTrue("the WebView receives key ${index + 1}",
                            web.dispatchKeyEvent(KeyEvent(uptime, uptime, KeyEvent.ACTION_DOWN, code, repeat)))
                        if (kind != "repeat" || index == keys.lastIndex) web.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
                        started
                    } else {
                        val editor = checkNotNull(web.onCreateInputConnection(EditorInfo()))
                        if (kind == "ime") assertTrue("the WebView accepts composition", editor.setComposingText(key, 1))
                        val started = System.nanoTime() / 1e6
                        assertTrue("the WebView receives commit ${index + 1}", editor.commitText(key, 1))
                        started
                    }
                }
                dispatches.add(dispatchedAt)
                // The composition view and a paced repeat have no shared ink endpoint: only the letter commits are captured.
                if (kind == "commit") displayTimings.add(pixels.awaitEcho(dispatchedAt))
                val (echo, committedAt) = checkNotNull(frames.poll(10, TimeUnit.SECONDS)) {
                    "The WebView did not submit a frame for echo ${index + 1}"
                }
                assertEquals("the committed frame corresponds to the current echo", index + 1, echo)
                frameTimings.add(committedAt - dispatchedAt)
                // About 30 Hz, the pacing of the native arm.
                if (kind == "repeat") (33 - (System.nanoTime() / 1e6 - dispatchedAt).toLong()).let { if (it > 0) Thread.sleep(it) }
            }
        } finally {
            ui { port.close() }
        }
        val afterClock = clockOffset()
        val lower = maxOf(beforeClock.first, afterClock.first)
        val upper = minOf(beforeClock.second, afterClock.second)
        // WebView coarsens performance.now() to 0.1 ms, so the intersection of the call intervals can come out just below empty.
        assertTrue("Android and WebView clocks agree to within 2 ms: $lower..$upper", upper - lower in -0.2..2.0)
        val proof = JSONObject(js("window.__lazyshXtermEcho"))
        val rendered = proof.getJSONArray("renderedAt")
        val androidTimings = dispatches.mapIndexed { index, dispatch ->
            val elapsed = rendered.getDouble(index) + (lower + upper) / 2 - dispatch
            assertTrue("the DOM update follows Android dispatch", elapsed >= 0)
            elapsed
        }
        assertTrue("each committed frame follows its row update within clock uncertainty",
            frameTimings.zip(androidTimings).all { (frame, dom) -> frame + (upper - lower) / 2 >= dom })
        val timings = proof.getJSONArray("samples")
        assertTrue("the rendered row count stayed stable", proof.getInt("rows") > 0 && proof.getBoolean("stable"))
        assertEquals("every echo was rendered", keys.size, timings.length())
        assertTrue("all echo latencies are valid", (0 until timings.length()).all { timings.getDouble(it).let { ms -> ms.isFinite() && ms >= 0 } })
        val finalGrid = quoted("lazysh-grid ${proof.getInt("rows")} $cols")
        until("the final SSH PTY size to match the xterm grid", 15, """Array.from(
            window.__lz.find(${quoted(screen)}).querySelectorAll('.xterm-rows > div'),
            row => row.textContent.trimEnd()).includes($finalGrid)""")
        assertTrue("xterm did not create a native surface", ui { TerminalSurfaces.ids().isEmpty() })
        closeOwnedXtermTab()
        val inputSha256 = java.security.MessageDigest.getInstance("SHA-256")
            .digest(expected.toByteArray(Charsets.US_ASCII)).joinToString("") { "%02x".format(it) }
        val record = JSONObject().put("engine", "xterm").put("transport", "ssh").put("echo", kind).put("inputSha256", inputSha256)
            .put("ptyRowsBeforeFocus", promptRows.toInt()).put("ptyColumns", cols.toInt())
            .put("renderedRows", proof.getInt("rows")).put("ptyRowsAfterInput", proof.getInt("rows"))
            .put("webViewBeforeInputToDomMs", timings)
            .put("clockUncertaintyMs", (upper - lower) / 2).put("androidDispatchToDomMs", JSONArray(androidTimings))
            .put("androidDispatchToFrameCommitMs", JSONArray(frameTimings))
            .put("androidDispatchToDisplayCaptureMs", JSONArray(displayTimings))
        Evidence.record("xterm-ssh-echo", record)
        instrumentation.sendStatus(2, android.os.Bundle().apply { putString("lazyshXtermSshEcho", record.toString()) })
    }

    private fun NativeSessionDriver.closeOwnedXtermTab() {
        val ownedTabClose = ".session-tabs button[aria-label='Disconnect $hostName']"
        act("""(() => {
            const buttons = document.querySelectorAll(${quoted(ownedTabClose)});
            if (buttons.length !== 1 || buttons[0].disabled) return false;
            buttons[0].click();
            return true;
        })()""", "disconnect the exact owned SSH tab")
        until("the owned xterm session to close", 30, "!document.querySelector(${quoted(ownedTabClose)})")
    }

    private fun NativeSessionDriver.checkBuildTimeKillSwitch() {
        val override = js("localStorage.getItem('lazysh.terminal.backend')")
        js("""(() => {
            const key = 'lazysh.preferences.v1';
            const preferences = JSON.parse(localStorage.getItem(key) ?? '{}');
            localStorage.setItem(key, JSON.stringify({...preferences, version: 1, terminalEngine: 'native'}));
            localStorage.setItem('lazysh.terminal.backend', 'native');
            return true;
        })()""")
        try {
            scenario.recreate()
            PageDriver.awaitStartPage()
            PageDriver.js(pageScript)
            val probe = JSONObject(PageDriver.invoke("native_terminal_probe"))
            assertEquals("the app build cannot offer the native core", false, probe.getBoolean("available"))
            val cell = PageDriver.invoke("native_terminal_surface_cell", "{fontSize:14,dpr:1}")
            assertEquals("the surface command reports the build-time switch", "error The native terminal is disabled in this build", cell)
            openTerminalSettings()
            until("Native disabled in Preferences", 30, "document.querySelector(${quoted(native)})?.disabled === true")
            click("button[aria-label='Close Preferences']")
            val prompt = quoted(fixture.getString("prompt").trim())
            val ready = """(() => {
                const rows = document.querySelector('.terminal-canvas .xterm-rows');
                return rows?.textContent.trimEnd() === $prompt && !document.querySelector(${quoted(nativePane)});
            })()"""
            connect(ready)
            until("the real SSH prompt in xterm", 30, ready)
            closeOwnedXtermTab()
            Evidence.record("native-kill-switch", JSONObject().put("probe", probe).put("nativeChoiceDisabled", true).put("sshPromptDrawnInXterm", true))
        } finally {
            js("(() => { const prior = $override; if (prior === null) localStorage.removeItem('lazysh.terminal.backend'); else localStorage.setItem('lazysh.terminal.backend', prior); return true; })()")
        }
    }

    @Test fun aNativeSessionDrawsTheShellTakesTypingAndIsDrawnAgainAfterStopAndStart() { with(driver) {
        if (fixture.optBoolean("mosh", false)) {
            checkMoshResize()
            return
        }
        val recoveryEngine = InstrumentationRegistry.getArguments().getString("lazyshRendererRecovery")
        if (recoveryEngine != null) {
            org.junit.Assume.assumeTrue(android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q)
            val previousSession = if (recoveryEngine == "native") startNativeSession() else {
                startXtermBenchmark()
                null
            }
            PageDriver.terminateRendererAndAwaitReplacement()
            theUnlockedPage()
            if (previousSession != null) {
                PageDriver.poll("the retired core", 30) {
                    invoke("terminal_core_text", previousSession).takeIf { it == "error No native terminal core for this session" }
                }
            }
            revealHosts()
            connectSavedHost(trustNewKey = false)
            val command = "printf '%s\\n' renderer-recovered"
            if (previousSession != null) {
                val restarted = session(replaced = previousSession)
                typeIntoTheSurface(command)
                awaitRow(restarted, "new native SSH echo", { it == "renderer-recovered" })
            } else {
                PageDriver.poll("new xterm SSH prompt", 30) {
                    true.takeIf { xtermRows().any { row -> row.contains(fixture.getString("prompt").trim()) } }
                }
                typeIntoXterm(command)
                PageDriver.poll("new xterm SSH echo", 30) { true.takeIf { "renderer-recovered" in xtermRows() } }
            }
            return
        }
        if (InstrumentationRegistry.getArguments().getString("lazyshKillSwitch") == "true") {
            checkBuildTimeKillSwitch()
            return
        }
        val memoryPort = InstrumentationRegistry.getArguments().getString("lazyshMemoryBenchPort")
        if (memoryPort != null) {
            checkSessionMemory(memoryPort.toInt(), InstrumentationRegistry.getArguments().getString("lazyshPackagedXterm") == "true")
            return
        }
        val idlePort = InstrumentationRegistry.getArguments().getString("lazyshIdleBenchPort")
        if (idlePort != null) {
            measureIdle(idlePort.toInt(), InstrumentationRegistry.getArguments().getString("lazyshPackagedXterm") == "true")
            return
        }
        val streamPort = InstrumentationRegistry.getArguments().getString("lazyshStreamBenchPort")
        if (streamPort != null) {
            if (InstrumentationRegistry.getArguments().getString("lazyshPackagedXterm") == "true") {
                checkXtermStreams(streamPort.toInt())
            } else checkStreamedBenchmarkScreens(streamPort.toInt())
            return
        }
        InstrumentationRegistry.getArguments().getString("lazyshXtermSshEcho")?.let { echo ->
            checkXtermSshEcho(if (echo == "true") "commit" else echo)
            return
        }
        val started = System.nanoTime()
        fun elapsed() = (System.nanoTime() - started) / 1_000_000
        evidence.put("probe", JSONObject(PageDriver.invoke("native_terminal_probe")))
        try {
            val id = startNativeSession()
            evidence.put("sessionOpenedMs", elapsed())

            // The core's own output: the owned shell's prompt, and a surface the renderer drew it on.
            val prompt = fixture.getString("prompt").trim()
            awaitRow(id, "the prompt", { it == prompt || it.startsWith(prompt) })
            val drawn = awaitInk("the prompt") { ink(it, 0 until it.height / 6) > 40 }
            evidence.put("promptDrawnMs", elapsed()).put("inkAfterPrompt", ink(drawn)).put("inkInTopRows", ink(drawn, 0 until drawn.height / 6))
            assertEquals("nothing is drawn far below the one row of output", 0, ink(drawn, drawn.height / 2 until drawn.height))
            Evidence.recordPicture("native-session-surface-prompt", drawn)
            // The page over the surface is what a user sees: the WebView lets it through (A4), so the screen holds the same ink.
            val screen = checkNotNull(instrumentation.uiAutomation.takeScreenshot()) { "the screenshot" }
            Evidence.recordPicture("native-session-screen-prompt", screen)

            // Typing through the keyboard's InputConnection reaches the shell and its answer is drawn. A steady cursor keeps the picture the same from frame to frame.
            typeIntoTheSurface("printf '\\033[2 q'; ${fixture.getString("challenge")}")
            val answer = fixture.getString("expected")
            awaitRow(id, "the program's answer", { it == answer })
            // The typed line and the answer add far more ink than a steady cursor does.
            val typed = settled("the answer") { ink(it) > ink(drawn) + 200 }
            evidence.put("answerDrawnMs", elapsed()).put("inkAfterAnswer", ink(typed))

            // Output that does not fit the screen, then a finger scrolls the pane back through it.
            typeIntoTheSurface("seq 1 150")
            awaitRow(id, "the last number", { it == "150" })
            val bottom = settledAfter("the numbers", typed)
            val atBottom = coreText(id)
            drag(0.25, 0.85)
            val scrolled = PageDriver.poll("the viewport to move back through the output", 60) { coreText(id).takeIf { text -> !text.lines().any { it.trim() == "150" } } }
            val moved = settledAfter("the scrolled screen", bottom)
            evidence.put("scrolledBack", scrolled.lines().firstOrNull { it.trim().toIntOrNull() != null }?.trim() ?: "").put("bottomRows", atBottom.lines().size)
            Evidence.recordPicture("native-session-surface-scrolled", moved)
            drag(0.85, 0.15)
            awaitRow(id, "the bottom again", { it == "150" })
            val back = settledAfter("the bottom again", moved)
            assertEquals("the same rows are drawn the same way after the finger came back", checksum(bottom), checksum(back))

            // Stop and start: the window takes the surface and gives a new one, and the session is drawn again from the core's state.
            scenario.moveToState(Lifecycle.State.CREATED)
            scenario.moveToState(Lifecycle.State.RESUMED)
            // The page is the session's workspace now, not the start page `awaitStartPage` waits for.
            PageDriver.poll("the resumed window", 120) { if (NativeActivityFixture.readiness(scenario).ready && js("Boolean(window.__TAURI_INTERNALS__?.invoke)") == "true") true else null }
            PageDriver.poll("a new generation of the surface", 90) {
                JSONObject(PageDriver.invoke("native_terminal_surface_state", "{session:${quoted(id)}}")).takeIf { it.getBoolean("ready") && it.getInt("generation") >= 2 }
            }
            val again = settled("the session after stop and start") { true }
            evidence.put("afterStopAndStartMs", elapsed()).put("sameChecksum", checksum(again) == checksum(back))
            Evidence.recordPicture("native-session-surface-restarted", again)
            assertEquals("the new surface shows the session as the old one did", checksum(back), checksum(again))

            keyboardOwnership(id)
            toolbarKeys(id)
            verifySelectionCopy(id)
            // Unicode text in its cells with the device's fonts (#2507).
            unicodeInTheirCells(id)
            // The pane follows a rotation, the keyboard and a recreated Activity (#2502).
            val fresh = followsTheDevice(id)

            // After the layout checks: a visited destination stays docked beside the terminal once the device is wide.
            hardwareShortcuts(fresh)

            // A multiplexer in the reconnected session, drawn by the core on its new surface.
            hostTmux(fresh)
            handsBackTheOwnedShell(fresh)
            endedSessionsGiveBackTheirMemory()
        } catch (error: Throwable) {
            evidence.put("failure", (error.message ?: error.toString()).take(700))
            throw error
        } finally {
            Evidence.record("native-session", evidence)
        }
    } }

    /** Each session draws with a renderer of its own, and an ended session must give its memory back (#5429). */
    private fun NativeSessionDriver.endedSessionsGiveBackTheirMemory() {
        val tabs = "document.querySelectorAll('.session-tabs [role=tab]').length"
        fun openAndEnd() {
            val open = js(tabs).toInt()
            connectSavedHost()
            val id = PageDriver.poll("a new native session that draws", 90) {
                ui { TerminalSurfaces.ids().singleOrNull { TerminalSurfaces.state(it).drawing == true } }
            }
            click("button.mobile-tools, button[aria-label='Workspace tools']")
            click(".workspace-tools-end", "End $hostName connection")
            until("the ended terminal tab to disappear", 30, "$tabs === $open")
            PageDriver.poll("the ended surface to retire") { ui { true.takeIf { id !in TerminalSurfaces.ids() } } }
        }
        // The first sessions fill the driver's and the app's own caches.
        repeat(2) { openAndEnd() }
        val before = Debug.getNativeHeapAllocatedSize()
        repeat(6) { openAndEnd() }
        val grown = (Debug.getNativeHeapAllocatedSize() - before) shr 20
        evidence.put("nativeHeapGrownMiBOverSixSessions", grown)
        assertTrue("six more sessions, each ended, grew the native heap by $grown MiB", grown < 16)
    }

    private fun NativeSessionDriver.handsBackTheOwnedShell(id: String) {
        val before = Regex("before_[0-9]+")
        typeIntoTheSurface("printf 'before_%s\\n' \"\$\$\"")
        val marker = try {
            awaitRow(id, "the original shell PID before handback", before::matches).lineSequence().map(String::trim).first(before::matches)
        } catch (error: AssertionError) { throw explainMissingMarker(id, error) }
        val action = "Switch this session to xterm.js"
        click("button.mobile-tools, button[aria-label='Workspace tools']")
        act("""(() => {
            const dialog = document.querySelector('[role=dialog]:has(.workspace-tools-content)');
            const control = Array.from(dialog?.querySelectorAll('.workspace-tools-page button') ?? [])
                .find(button => button.textContent.trim() === ${quoted(action)});
            const page = control?.closest('.workspace-tools-page');
            if (!page) return false;
            const tab = Array.from(dialog.querySelectorAll('[role=tab]')).find(tab => tab.getAttribute('aria-controls') === page.id);
            if (tab?.getAttribute('aria-selected') === 'false') { tab.click(); return false; }
            return page.getAttribute('aria-hidden') !== 'true';
        })()""", "the Workspace tools page with the engine switch")
        click(".workspace-tools-page button", action)
        PageDriver.poll("xterm.js replays the original shell PID", 45) { true.takeIf { marker in xtermRows() } }
        val command = "printf 'after_%s\\n' \"\$\$\"\r"
        PageDriver.invoke("write_stdin", "{sessionId:${quoted(id)},data:${quoted(command)}}")
        val expected = marker.replace("before_", "after_")
        PageDriver.poll("xterm.js receives new output from the same shell", 45) { true.takeIf { expected in xtermRows() } }
        PageDriver.poll("the retired native surface to be removed", 30) {
            true.takeIf { ui { id !in TerminalSurfaces.ids() } }
        }
        evidence.put("sameShellAfterHandback", true).put("nativeSurfaceRetiredAfterHandback", true)
    }

    /**
     * The marker never showed (#3192): keep what the core's screen held, then send a second marker once through `write_stdin`, past the editor and
     * the keyboard. If that one shows, the typed marker was lost on the way in; if it does not, the shell does not draw on this screen. Bounded output.
     */
    private fun NativeSessionDriver.explainMissingMarker(id: String, error: AssertionError): AssertionError {
        val screen = runCatching { coreText(id).lines().map { it.trim().take(80) }.filter(String::isNotEmpty).takeLast(12) }.getOrDefault(emptyList())
        val delivered = runCatching {
            PageDriver.invoke("write_stdin", "{sessionId:${quoted(id)},data:${quoted("printf 'probe_%s\\n' \"\$\$\"\r")}}")
            PageDriver.poll("the probe marker written past the editor", 20) { true.takeIf { coreText(id).lines().any { Regex("probe_[0-9]+").matches(it.trim()) } } }
        }.isSuccess
        evidence.put("typedMarkerOnScreen", screen.any { it.startsWith("before_") }).put("probeViaWriteStdinOnScreen", delivered).put("screenTail", JSONArray(screen))
        return AssertionError("${error.message}; a marker sent with write_stdin ${if (delivered) "showed, so the typed one was lost before the shell" else "did not show, so the shell does not draw on this screen"}; last rows: ${screen.joinToString(" | ")}".take(700), error)
    }

    private fun NativeSessionDriver.checkMoshResize() {
        val device = UiDevice.getInstance(instrumentation)
        val imeSetting = "show_ime_with_hard_keyboard"
        val previousIme = shell("settings get secure $imeSetting").decodeToString().trim()
        try {
            // The emulator has a hardware keyboard, so this setting decides whether its soft keyboard shows. The page asks for the keyboard whenever the
            // pane takes focus, so hiding it once is undone; kept off, the landscape pane keeps the rows the remote pty's answer needs (it was one row).
            shell("settings put secure $imeSetting 0")
            device.setOrientationNatural()
            val id = startNativeSession()
            val transport = ".workspace-footer > span:last-child"
            try {
                until("Mosh transport on the native pane", 30,
                    "document.querySelector('$transport')?.textContent.trimStart().startsWith('Mosh')")
            } catch (error: AssertionError) {
                throw AssertionError("${error.message}: ${text(transport)}", error)
            }
            typeIntoTheSurface("printf 'native-%s:%s\\n' mosh \"\$\$\"")
            val pid = awaitRow(id, "the original Mosh shell PID", { Regex("native-mosh:\\d+").matches(it) })
                .lineSequence().map(String::trim).last { Regex("native-mosh:\\d+").matches(it) }.substringAfter(':')
            val portrait = assertThePaneHoldsItsGrid(id, "mosh-portrait", "ma")
            device.setOrientationLeft()
            awaitTheGridToFollow(id, true, portrait, "rotate-landscape")
            val landscape = assertThePaneHoldsItsGrid(id, "mosh-landscape", "mb")
            assertTrue("Mosh changed columns and rows in landscape", landscape.first > portrait.first && landscape.second < portrait.second)
            typeIntoTheSurface("printf 'rotated-%s:%s\\n' mosh \"\$\$\"")
            awaitRow(id, "the same Mosh shell after rotation", { it == "rotated-mosh:$pid" })
            assertEquals("The original native surface still owns the session", id, session())
            Evidence.record("native-mosh-resize", evidence.put("sameShell", true).put("transport", "mosh"))
        } finally {
            runCatching { device.setOrientationNatural(); device.unfreezeRotation() }
            runCatching { shell("settings ${if (previousIme == "null") "delete secure $imeSetting" else "put secure $imeSetting $previousIme"}") }
        }
    }

    /** The grid the core holds, as the pane told it (columns, rows). */
    private fun NativeSessionDriver.coreGrid(session: String) = JSONObject(invoke("terminal_core_snapshot", session)).getJSONObject("state").let { it.getInt("columns") to it.getInt("rows") }

    /** What the remote pty answers to `stty size` (rows, columns), read from the core's text under a tag that nothing else prints. */
    private fun NativeSessionDriver.ptyGrid(session: String, tag: String): Pair<Int, Int> {
        val command = "echo $tag=\$(stty size)"
        val reply = Regex("$tag=\\d+ \\d+")
        typeIntoTheSurface(command)
        var commandEchoSeen = false
        var otherTaggedLineSeen = false
        val row = try {
            awaitRow(session, "the pty's size for $tag") { line ->
                val isReply = reply.matches(line)
                val isEcho = command in line
                commandEchoSeen = commandEchoSeen || isEcho
                otherTaggedLineSeen = otherTaggedLineSeen || (!isEcho && !isReply && "$tag=" in line)
                isReply
            }.lineSequence().map(String::trim).last(reply::matches)
        } catch (error: AssertionError) {
            evidence.put("ptyGridReplyFailure", JSONObject().put("tag", tag)
                .put("commandEchoSeen", commandEchoSeen).put("otherTaggedLineSeen", otherTaggedLineSeen))
            throw error
        }
        val (rows, columns) = row.substringAfter("=").split(" ").map(String::toInt)
        return columns to rows
    }

    /** The cell the renderer draws for the page's configured font size, in device pixels (`native_terminal_surface_cell`). */
    private fun NativeSessionDriver.cellOfTheSession(): Pair<Int, Int> {
        val dpr = JSONTokener(js("window.devicePixelRatio")).nextValue().toString().toDouble()
        val fontSize = js("JSON.parse(localStorage.getItem('lazysh.preferences.v1'))?.fontSize ?? 14").toInt()
        return JSONObject(PageDriver.invoke("native_terminal_surface_cell", "{fontSize:$fontSize,dpr:$dpr}")).let { it.getInt("width") to it.getInt("height") }
    }

    /**
     * The pane holds the grid the session has (#2502): the core's grid is the whole cells of the surface, the remote pty has the same size, the
     * prompt is drawn (no blank frame) and the session still answers. `name` labels the evidence of the step.
     */
    private fun NativeSessionDriver.assertThePaneHoldsItsGrid(session: String, name: String, tag: String): Pair<Int, Int> {
        val cell = cellOfTheSession()
        val bitmap = settled("$name: a drawn surface") { ink(it) > 40 }
        val (columns, rows) = coreGrid(session)
        val fits = columns to rows
        evidence.put("$name-surface", "${bitmap.width}x${bitmap.height}").put("$name-cell", "${cell.first}x${cell.second}").put("$name-grid", "$columns x $rows")
        Evidence.recordPicture("native-session-$name", bitmap)
        assertTrue("$name: the grid is whole cells of the surface: $columns columns of ${cell.first}px in ${bitmap.width}px", columns >= bitmap.width / cell.first - 1 && columns <= bitmap.width / cell.first)
        assertTrue("$name: the grid is whole rows of the surface: $rows rows of ${cell.second}px in ${bitmap.height}px", rows >= bitmap.height / cell.second - 1 && rows <= bitmap.height / cell.second)
        if (rows < 3) throw AssertionError("$name: $rows rows are too few to read the remote pty's answer: ${paneState(session)}")
        assertEquals("$name: the remote pty has the grid the pane holds", fits, ptyGrid(session, tag))
        return fits
    }

    /** What decides the pane's size right now, for the evidence and for a failure: the keyboard's inset, the surface on screen and the page's anchor. */
    private fun NativeSessionDriver.paneState(session: String): String {
        val view = surfaceView()
        val screen = ui { activity ->
            val decor = activity.window.decorView
            val insets = androidx.core.view.ViewCompat.getRootWindowInsets(decor)
            val ime = androidx.core.view.WindowInsetsCompat.Type.ime()
            val content = activity.findViewById<View>(android.R.id.content)
            val webView = EdgeGestureExclusion.webView(decor)
            "imeVisible=${insets?.isVisible(ime)} imeBottom=${insets?.getInsets(ime)?.bottom} decor=${decor.width}x${decor.height}" +
                " contentPaddingBottom=${content?.paddingBottom} webView=${webView?.width}x${webView?.height}" +
                (view?.let { v -> IntArray(2).also(v::getLocationOnScreen).let { " surface@${it[0]},${it[1]} ${v.width}x${v.height}" } } ?: " no surface")
        }
        val anchor = js("(() => { const r = document.querySelector(${quoted(nativePane)})?.getBoundingClientRect(); return r ? [r.x, r.y, r.width, r.height, window.innerHeight, window.devicePixelRatio].join(' ') : 'no anchor'; })()")
        return "$screen anchor(x y w h innerHeight dpr)=$anchor grid=${coreGrid(session)}"
    }

    /** Waits for the window orientation and a new grid. The keyboard can make a portrait surface wider than it is tall. */
    private fun NativeSessionDriver.awaitTheGridToFollow(session: String, landscape: Boolean, previous: Pair<Int, Int>, stage: String) {
        try {
            PageDriver.poll("the pane to be ${if (landscape) "landscape" else "portrait"} with a new grid", 90) {
                val view = surfaceView()
                val sideways = ui { activity -> activity.window.decorView.let { it.width > it.height } }
                if (view != null && sideways == landscape && coreGrid(session) != previous) true else null
            }
        } catch (error: AssertionError) {
            val state = runCatching { paneState(session) }.getOrNull() ?: "unavailable"
            val failureState = "$stage previous=$previous $state"
            evidence.put("gridTransitionFailure", failureState)
            throw AssertionError("${error.message}; $failureState", error)
        }
    }

    /**
     * No row of the grid is under the key bar (#5270): with one and two rows of keys, the keyboard closed and open, after a rotation and back from
     * the background, the surface ends above the bar, the grid is the whole cells of that surface and the remote pty has the same size.
     */
    private fun NativeSessionDriver.rowsStayAboveTheKeyBar(id: String, input: TerminalInputView) {
        val device = UiDevice.getInstance(instrumentation)
        val preferenceKey = "lazysh.preferences.v1"
        val stored = js("localStorage.getItem('$preferenceKey')")
        // The app reads the stored preferences again only on a storage event.
        fun update(script: String) = js("(() => {$script; window.dispatchEvent(new StorageEvent('storage', {key: '$preferenceKey'})); return true;})()")
        val keyBar = "[...document.querySelectorAll('.terminal-keys')].find(bar => bar.getClientRects().length)"
        var step = 0

        fun keyboard(open: Boolean) {
            ui { activity -> if (open) input.requestFocus(); SoftKeyboard.set(activity.window, open) }
            PageDriver.poll("the soft keyboard to be ${if (open) "open" else "closed"}", 60) {
                true.takeIf { ui { activity -> SoftKeyboard.visible(activity.window) } == open }
            }
        }

        fun check(name: String, keys: Int) {
            val cell = cellOfTheSession()
            // The bar's top edge on screen, from the page's own box of it.
            fun barTop(): Int {
                val top = JSONTokener(js("$keyBar.getBoundingClientRect().top * window.devicePixelRatio")).nextValue().toString().toDouble()
                return ui { activity -> IntArray(2).also(checkNotNull(EdgeGestureExclusion.webView(activity.window.decorView))::getLocationOnScreen)[1] } + top.roundToInt()
            }
            fun surfaceBottom() = surfaceView()?.let { view -> ui { IntArray(2).also(view::getLocationOnScreen)[1] + view.height } }
            try {
                PageDriver.poll("$name: the grid to end above a bar of $keys rows", 60) {
                    val view = surfaceView() ?: return@poll null
                    val bottom = surfaceBottom() ?: return@poll null
                    val shown = js("$keyBar?.querySelectorAll('[data-toolbar-page=keys] .terminal-keys-row').length ?? 0")
                    true.takeIf { shown == keys.toString() && bottom <= barTop() + 1 && coreGrid(id).second == view.height / cell.second }
                }
            } catch (error: AssertionError) {
                throw AssertionError("${error.message}; barTop=${barTop()} surfaceBottom=${surfaceBottom()} ${paneState(id)}", error)
            }
            evidence.put("bar-$name", "keys=$keys barTop=${barTop()} surfaceBottom=${surfaceBottom()} ${paneState(id)}")
            assertThePaneHoldsItsGrid(id, "bar-$name", "kb${step++}")
        }

        fun backgroundAndResume() {
            val generation = JSONObject(PageDriver.invoke("native_terminal_surface_state", "{session:${quoted(id)}}")).getInt("generation")
            scenario.moveToState(Lifecycle.State.CREATED)
            scenario.moveToState(Lifecycle.State.RESUMED)
            PageDriver.poll("a new generation of the surface after the background", 90) {
                JSONObject(PageDriver.invoke("native_terminal_surface_state", "{session:${quoted(id)}}")).takeIf { it.getBoolean("ready") && it.getInt("generation") > generation }
            }
        }

        try {
            for (keys in 1..2) {
                val toolbar = if (keys == 1) "['keyboard','esc','tab']" else "['keyboard','esc','tab','row-break','ctrl','c']"
                update("const p=JSON.parse(localStorage.getItem('$preferenceKey') ?? '{}'); p.toolbar=$toolbar; localStorage.setItem('$preferenceKey',JSON.stringify(p))")
                check("$keys-closed", keys)
                backgroundAndResume()
                check("$keys-closed-resumed", keys)
                val portrait = coreGrid(id)
                device.setOrientationLeft()
                awaitTheGridToFollow(id, true, portrait, "bar-$keys-landscape")
                check("$keys-landscape", keys)
                val landscape = coreGrid(id)
                device.setOrientationNatural()
                awaitTheGridToFollow(id, false, landscape, "bar-$keys-portrait")
                check("$keys-rotated-back", keys)
                keyboard(true)
                check("$keys-open", keys)
                backgroundAndResume()
                check("$keys-open-resumed", keys)
                keyboard(false)
                check("$keys-closed-again", keys)
            }
        } finally {
            js(PageDriver.restoreStorageScript(preferenceKey, stored))
        }
    }

    /**
     * The native pane follows the device (#2502): a rotation, the soft keyboard and a recreated Activity each leave the grid the core holds at the
     * whole cells of the surface, the remote pty the same size, the prompt drawn and the session taking input; the keyboard leaves the last row
     * of the pane above itself. A step of the one session case (a second case would start from the page the first leaves).
     */
    private fun NativeSessionDriver.followsTheDevice(id: String): String {
        val device = UiDevice.getInstance(instrumentation)
        val imeSetting = "show_ime_with_hard_keyboard"
        val previousIme = shell("settings get secure $imeSetting").decodeToString().trim()
        try {
            ui { activity -> SoftKeyboard.set(activity.window, false) }
            PageDriver.poll("the soft keyboard to be hidden before layout checks", 30) {
                ui { activity -> SoftKeyboard.visible(activity.window) }.takeIf { !it }
            }
            val portrait = assertThePaneHoldsItsGrid(id, "portrait", "pa")

            // A rotation: the window turns, the pane is placed again at its new size and the core is refitted to it.
            device.setOrientationLeft()
            awaitTheGridToFollow(id, true, portrait, "rotate-landscape")
            val landscape = assertThePaneHoldsItsGrid(id, "landscape", "pb")
            assertTrue("landscape is wider than portrait ($landscape, $portrait)", landscape.first > portrait.first && landscape.second < portrait.second)
            device.setOrientationNatural()
            awaitTheGridToFollow(id, false, landscape, "rotate-portrait")
            val portraitAgain = assertThePaneHoldsItsGrid(id, "portrait-again", "pc")

            // The soft keyboard shows over the lower part of the window: the pane gives way, and its last row stays above the keyboard.
            shell("settings put secure $imeSetting 1")
            typeIntoTheSurface("seq 1 200")
            awaitRow(id, "the numbers", { it == "200" })
            val input = checkNotNull(ui { activity ->
                (EdgeGestureExclusion.webView(activity.window.decorView)?.parent as? ViewGroup)?.let { frame -> (0 until frame.childCount).map(frame::getChildAt).filterIsInstance<TerminalInputView>().firstOrNull() }
            }) { "the session's keyboard editor" }
            ui { activity -> input.requestFocus(); SoftKeyboard.set(activity.window, true) }
            PageDriver.poll("the soft keyboard to show", 60) { ui { activity -> SoftKeyboard.visible(activity.window) }.takeIf { it } }
            evidence.put("keyboardShown", paneState(id))
            awaitTheGridToFollow(id, false, portraitAgain, "keyboard-show")
            val withKeyboard = assertThePaneHoldsItsGrid(id, "keyboard", "pd")
            assertTrue("the keyboard took rows from the pane ($withKeyboard, $portraitAgain)", withKeyboard.second < portraitAgain.second)
            val paneView = checkNotNull(surfaceView())
            val above = ui { activity ->
                val view = paneView
                val bottom = IntArray(2).also(view::getLocationOnScreen).let { it[1] + view.height }
                val keyboardTop = activity.window.decorView.height - (androidx.core.view.ViewCompat.getRootWindowInsets(activity.window.decorView)?.getInsets(androidx.core.view.WindowInsetsCompat.Type.ime())?.bottom ?: 0)
                bottom to keyboardTop
            }
            evidence.put("keyboardPaneBottomAndTop", "${above.first} ${above.second}")
            assertTrue("the pane ends above the keyboard (${above.first} <= ${above.second})", above.first <= above.second)
            val last = settled("the last row with the keyboard up") { true }
            val cell = cellOfTheSession()
            assertTrue("the last row of the pane is drawn", ink(last, (withKeyboard.second - 1) * cell.second until withKeyboard.second * cell.second) > 0)
            val recording = runCatching { NativeResizeReceipt.arm(id) }.getOrDefault(false)
            try {
                ui { activity -> SoftKeyboard.set(activity.window, false) }
                PageDriver.poll("the soft keyboard to hide", 60) { ui { activity -> SoftKeyboard.visible(activity.window) }.takeIf { !it } }
                awaitTheGridToFollow(id, false, withKeyboard, "keyboard-hide")
            } finally {
                val receipt = if (recording) runCatching {
                    NativeResizeReceipt.take(id)?.let(::JSONObject)
                }.getOrNull() else null
                evidence.put("keyboardHideResize", receipt ?: "unavailable")
            }
            val withoutKeyboard = assertThePaneHoldsItsGrid(id, "keyboard-away", "pe")
            assertTrue("hiding the keyboard gives rows back", withoutKeyboard.second > withKeyboard.second)
            evidence.put("keyboardHidden", paneState(id))

            rowsStayAboveTheKeyBar(id, input)

            // Renderer replacement retires its sessions. Reconnect through the new page with fresh SSH authentication.
            typeIntoTheSurface("echo before-recreate")
            awaitRow(id, "the marker", { it == "before-recreate" })
            scenario.recreate()
            PageDriver.awaitStartPage()
            PageDriver.js(pageScript)
            val retired = PageDriver.poll("the old core to retire", 30) {
                invoke("terminal_core_text", id).takeIf { it == "error No native terminal core for this session" }
            }
            evidence.put("oldCoreRetired", retired.startsWith("error "))
            PageDriver.poll("the old native surface to retire", 30) { ui { true.takeIf { id !in TerminalSurfaces.ids() } } }
            assertEquals("the new page has no old terminal pane", "false", js("Boolean(document.querySelector(${quoted(nativePane)}))"))

            revealHosts()
            connectSavedHost(trustNewKey = false)
            val fresh = try {
                session(replaced = id)
            } catch (error: AssertionError) {
                runCatching {
                    evidence.put("reconnectSurfaceStates", JSONArray(ui {
                        TerminalSurfaces.ids().map { sessionId ->
                            val state = TerminalSurfaces.state(sessionId)
                            JSONObject().put("oldSession", sessionId == id)
                                .put("placed", state.placed).put("ready", state.ready)
                        }
                    }))
                    evidence.put("reconnectNativePane", js("Boolean(document.querySelector(${quoted(nativePane)}))") == "true")
                    evidence.put("reconnectXtermPane", js("Boolean(document.querySelector('.terminal-canvas .xterm-screen'))") == "true")
                    val failure = js("""JSON.parse(localStorage.getItem('lazysh.terminal.failure.native') ?? 'null')?.reason ?? ''""")
                    evidence.put("reconnectNativeFailure", JSONTokener(failure).nextValue())
                }
                throw error
            }
            awaitRow(fresh, "the new shell prompt", { it == fixture.getString("prompt").trim() })
            val pane = checkNotNull(surfaceView())
            val centre = ui {
                val origin = IntArray(2).also(pane::getLocationOnScreen)
                (origin[0] + pane.width / 2) to (origin[1] + pane.height / 2)
            }
            device.click(centre.first, centre.second)
            PageDriver.poll("the new pane to open the keyboard", 30) {
                ui { activity -> SoftKeyboard.visible(activity.window) }.takeIf { it }
            }
            typeIntoTheSurface("echo after-recreate")
            awaitRow(fresh, "the new session taking input", { it == "after-recreate" })
            assertTrue("the new session does not show the old screen", coreText(fresh).lines().none { it.trim() == "before-recreate" })
            assertThePaneHoldsItsGrid(fresh, "recreated", "pf")
            return fresh
        } finally {
            runCatching { device.setOrientationNatural(); device.unfreezeRotation() }
            runCatching { shell("settings ${if (previousIme == "null") "delete secure $imeSetting" else "put secure $imeSetting $previousIme"}") }
        }
    }

    /** The pixels of `columns` cells starting at `column` of screen row `row` that are not the pane's background. */
    private fun NativeSessionDriver.cellInk(bitmap: Bitmap, cell: Pair<Int, Int>, row: Int, column: Int, columns: Int = 1): Int {
        val background = bitmap.getPixel(bitmap.width - 1, bitmap.height - 1)
        var count = 0
        for (y in row * cell.second until minOf(bitmap.height, (row + 1) * cell.second))
            for (x in column * cell.first until minOf(bitmap.width, (column + columns) * cell.first)) if (bitmap.getPixel(x, y) != background) count++
        return count
    }

    /** The picture of `columns` cells of a row, to tell two glyphs from each other (a missing glyph's box is the same for every character). */
    private fun NativeSessionDriver.cellPicture(bitmap: Bitmap, cell: Pair<Int, Int>, row: Int, column: Int, columns: Int): Int {
        val pixels = IntArray(cell.first * columns * cell.second)
        bitmap.getPixels(pixels, 0, cell.first * columns, column * cell.first, row * cell.second, cell.first * columns, cell.second)
        return pixels.contentHashCode()
    }

    /** Whether some pixel of the cells is a colour and not a grey of the text colour: an emoji is drawn as it is. */
    private fun NativeSessionDriver.hasColour(bitmap: Bitmap, cell: Pair<Int, Int>, row: Int, column: Int, columns: Int): Boolean {
        for (y in row * cell.second until minOf(bitmap.height, (row + 1) * cell.second))
            for (x in column * cell.first until minOf(bitmap.width, (column + columns) * cell.first)) {
                val p = bitmap.getPixel(x, y)
                val channels = intArrayOf((p shr 16) and 0xff, (p shr 8) and 0xff, p and 0xff)
                if (channels.max() - channels.min() > 60) return true
            }
        return false
    }

    /**
     * Unicode on the real renderer with the device's fonts (#2507): the owned shell prints a CJK line, an emoji line, a combining-mark line and a
     * ZWJ family, each ended by a bar, and the surface's pixels are read cell by cell. Wide characters fill two cells, a combining mark and a ZWJ
     * sequence stay in their cells (the bar after them is where the core's widths put it, and nothing is drawn past it), and the CJK and emoji
     * glyphs are drawn with fallback fonts the device has (not a missing-glyph box, which is one picture for every character). The widths are the
     * core's (emoji two cells, a documented difference from xterm.js 5.5.0: `fixtures/divergences.json`, `emoji-presentation`). A step of the one
     * session case (a second case would start from the page the first leaves).
     */
    private fun NativeSessionDriver.unicodeInTheirCells(id: String) {
        run {
            evidence.put("systemFonts", shell("ls /system/fonts").decodeToString().lines().filter { it.isNotBlank() }.take(200).joinToString(" "))
            // The earlier steps leave the soft keyboard open, which leaves the pane about four rows (#3109): the lines scroll out of the viewport the core's
            // text covers. Hide it so the six rows the check needs are on screen; the next step hides it again for its own layout checks.
            ui { activity -> SoftKeyboard.set(activity.window, false) }
            PageDriver.poll("the soft keyboard to be hidden and the pane to hold the printed lines", 30) {
                (!ui { activity -> SoftKeyboard.visible(activity.window) } && coreGrid(id).second >= 8).takeIf { it }
            }
            // The SSH fixture runs POSIX sh, including dash, whose printf only supports octal byte escapes.
            typeIntoTheSurface(
                "printf '\\ncjk:\\346\\227\\245\\346\\234\\254\\350\\252\\236|\\nemo:\\360\\237\\230\\200\\360\\237\\232\\200|\\ncmb:e\\314\\201a\\314\\210|\\nzwj:\\360\\237\\221\\250\\342\\200\\215\\360\\237\\221\\251|\\nend:|\\n'"
            )
            val output = awaitRow(id, "the last printed line", { it == "end:|" }).lines().map(String::trim)
            for (expected in listOf("cjk:日本語|", "emo:😀🚀|", "cmb:e\u0301a\u0308|", "zwj:👨\u200d👩|")) {
                assertTrue("the SSH fixture printed $expected as UTF-8 before the pixel check; the core's screen of ${coreGrid(id).second} rows was $output", expected in output)
            }
            // Plain-text output joins wrapped lines. Search gives the current physical screen row.
            fun rowOf(prefix: String): Int {
                val state = JSONObject(invoke("terminal_core_snapshot", id)).getJSONObject("state")
                val top = state.getJSONObject("viewport").getInt("top")
                val rowCount = state.getInt("rows")
                val args = JSONObject().put("sessionId", id).put("query", prefix)
                    .put("direction", "backward").put("from", top + rowCount)
                val hit = JSONObject(PageDriver.invoke("terminal_core_search", args.toString()))
                return (hit.getInt("row") - top).also {
                    assertTrue("a visible screen row starting $prefix: $it", it in 0 until rowCount)
                }
            }
            val (cjk, emo, cmb, zwj) = listOf("cjk:", "emo:", "cmb:", "zwj:").map(::rowOf)
            val cell = cellOfTheSession()
            evidence.put("cellWidthPx", cell.first).put("cellHeightPx", cell.second)
            val bitmap = try {
                settled("the printed lines") { cellInk(it, cell, cjk, 10) > 0 && cellInk(it, cell, zwj, 6) > 0 }
            } catch (error: AssertionError) {
                runCatching {
                    val latest = surfacePixels()
                    Evidence.recordPicture("native-session-surface-unicode-timeout", latest)
                    evidence.put("unicodeSurfacePx", "${latest.width}x${latest.height}")
                    evidence.put("unicodeRows", JSONObject().put("cjk", cjk).put("emoji", emo).put("combining", cmb).put("zwj", zwj))
                    evidence.put("unicodeBars", JSONObject().put("cjk", cellInk(latest, cell, cjk, 10)).put("zwj", cellInk(latest, cell, zwj, 6)))
                    evidence.put("unicodeCoreText", coreText(id))
                }.onFailure(error::addSuppressed)
                throw error
            }
            Evidence.recordPicture("native-session-surface-unicode", bitmap)
            fun inked(row: Int, from: Int, count: Int) = (from until from + count).map { cellInk(bitmap, cell, row, it) }
            fun assertCells(what: String, row: Int, from: Int, count: Int, barAt: Int) {
                assertTrue("$what: every cell of the glyphs has ink ${inked(row, from, count)}", inked(row, from, count).all { it > 0 })
                assertTrue("$what: the bar is in column $barAt, where the core put it ${inked(row, barAt, 1)}", cellInk(bitmap, cell, row, barAt) > 0)
                assertEquals("$what: nothing is drawn past the bar", 0, cellInk(bitmap, cell, row, barAt + 1, 6))
            }
            // CJK: three ideographs in six cells, each pair its own picture (not one missing-glyph box three times).
            assertCells("CJK", cjk, 4, 6, 10)
            val pictures = (0 until 3).map { cellPicture(bitmap, cell, cjk, 4 + 2 * it, 2) }
            evidence.put("cjkPictures", pictures.joinToString(","))
            assertEquals("three different ideographs are three different pictures", 3, pictures.toSet().size)
            assertTrue("the ideograph spans past its first cell", cellInk(bitmap, cell, cjk, 5) > 0)
            // Emoji: two cells each, drawn in colour.
            assertCells("emoji", emo, 4, 4, 8)
            assertTrue("the grinning face is a colour glyph", hasColour(bitmap, cell, emo, 4, 2))
            assertTrue("the rocket is a colour glyph", hasColour(bitmap, cell, emo, 6, 2))
            assertTrue("the two emoji are two pictures", cellPicture(bitmap, cell, emo, 4, 2) != cellPicture(bitmap, cell, emo, 6, 2))
            // Combining marks stay in their one cell.
            assertCells("combining", cmb, 4, 2, 6)
            // A ZWJ family is one glyph of two cells, not its members side by side.
            assertCells("ZWJ", zwj, 4, 2, 6)
            if (evidence.getString("systemFonts").contains("NotoSerifCJK-Regular.ttc")) {
                fun selectFallback(family: String) {
                    openTerminalSettings("Appearance and fonts")
                    act(
                        """(() => {
                            const label = [...document.querySelectorAll('label')].find(node => node.textContent.trim() === 'CJK fallback families');
                            const field = label?.querySelector('input');
                            if (!field) return false;
                            field.id = 'lz-cjk-fallback';
                            return true;
                        })()""".trimIndent(),
                        "the CJK fallback preference"
                    )
                    set("#lz-cjk-fallback", family)
                    click("button[aria-label='Close Preferences']")
                    assertEquals("the same native session after changing fonts", id, session())
                }

                fun captureFallback(what: String, match: (List<Int>) -> Boolean): List<Int> {
                    val row = rowOf("cjk:")
                    fun glyphs(image: Bitmap) = (0 until 3).map { cellPicture(image, cell, row, 4 + 2 * it, 2) }
                    val image = settled(what) {
                        cellInk(it, cell, row, 10) > 0 && match(glyphs(it))
                    }
                    Evidence.recordPicture("native-session-surface-$what", image)
                    return glyphs(image)
                }

                selectFallback("Noto Serif CJK JP")
                val serif = captureFallback("cjk-serif") { glyphs ->
                    glyphs.toSet().size == 3 && glyphs.zip(pictures).all { (after, before) -> after != before }
                }
                evidence.put("cjkSerifPictures", serif.joinToString(","))
                selectFallback("Noto Sans CJK SC")
                captureFallback("cjk-sans") { it == pictures }
            } else {
                evidence.put("cjkFallbackPreference", "Noto Serif CJK unavailable on this image")
            }
        }
    }
}
