#!/usr/bin/env python3
"""Type with real input methods and listen to VoiceOver in the running app on a disposable macOS desktop.

It changes the desktop's input source and starts VoiceOver, so it refuses to run outside a CI runner."""

import argparse
import importlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import urllib.request

HERE = Path(__file__).resolve().parent
CLIENT = HERE.parents[4] / "apps" / "client"
sys.path[:0] = [str(HERE), str(HERE.parents[1] / "linux-surface" / "scripts")]
import app_driver
wait_for = importlib.import_module("check-app").wait_for

LATIN = "com.apple.keylayout.ABC"
JAPANESE = "com.apple.inputmethod.Kotoeri.RomajiTyping.Japanese"
PINYIN = "com.apple.inputmethod.SCIM.ITABC"
VOICEOVER = "/System/Library/CoreServices/VoiceOver.app/Contents/MacOS/VoiceOverStarter"
# The visible pane; the others stay mounted.
PANE = "const pane=[...document.querySelectorAll('.terminal-pane')].find(p=>p.style.display!=='none');"


class App:
    def __init__(self, path, out, tools, native_off=False):
        self.path, self.out, (self.keys, self.allow) = path, out, tools
        self.environment = dict(os.environ, **({"LAZYSH_NATIVE_TERMINAL": "off"} if native_off else {}))
        self.home = out / "home"
        self.home.mkdir(parents=True, exist_ok=True)

    def __enter__(self):
        self.server, self.commands, self.replies = app_driver.start(1421)
        self.log = (self.out / "app.log").open("w")
        self.vite = subprocess.Popen(["bun", "x", "vite", "--config", "e2e/macos/vite.config.ts"], cwd=CLIENT,
                                     env=self.environment, stdout=self.log, stderr=subprocess.STDOUT)

        def served():
            try:
                return urllib.request.urlopen("http://127.0.0.1:1420/", timeout=5).status
            except OSError:
                return None

        wait_for(served, "The dev server did not start", 90)
        self.app = subprocess.Popen([str(self.path)], stdin=subprocess.DEVNULL, stdout=self.log, stderr=subprocess.STDOUT,
                                    env=dict(self.environment, HOME=str(self.home)))
        self.page("return 1", 180)
        return self

    def __exit__(self, *failure):
        if failure[0]:
            subprocess.run(["screencapture", "-x", str(self.out / "failure.png")], check=False, timeout=15)
        for process in (self.app, self.vite):
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
        self.server.shutdown()
        self.server.server_close()
        self.log.close()

    def page(self, script, timeout=30):
        self.commands.put(script)
        answer = json.loads(self.replies.get(timeout=timeout))
        if "error" in answer:
            raise RuntimeError(f"{answer['error']} in {script}")
        return answer.get("value")

    def wait_page(self, script, message, timeout=30):
        return wait_for(lambda: self.page(script) or None, message, timeout)

    def type(self, source, *keys):
        subprocess.run([str(self.keys), str(self.app.pid), source, *keys], check=True, timeout=90)

    def line(self, text):
        self.type(LATIN, *["space" if c == " " else c for c in text], "return")

    def prefer_native(self):
        self.page("const p=await import('/src/preferences.ts');p.savePreferences({...p.getPreferences(),terminalEngine:'native'});")

    def open_local(self, editor):
        """Opens a local terminal with the app's own button and puts the keyboard in its `editor` element."""
        before = self.page("return document.querySelectorAll('.terminal-pane').length")
        self.wait_page("const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Open local terminal'&&!b.disabled);"
                       "if(!b)return false;b.click();return true;", "No enabled 'Open local terminal' button", 90)
        self.wait_page(PANE + f"return document.querySelectorAll('.terminal-pane').length>{before}&&!!pane?.querySelector('{editor}')",
                       f"No terminal with {editor}", 90)
        self.page(PANE + f"pane.querySelector('{editor}').focus();")

    def read(self, name, wanted):
        file = self.home / name

        def content():
            return True if file.exists() and file.read_text() == wanted else None

        try:
            wait_for(content, "", 20)
        except RuntimeError:
            got = file.read_text() if file.exists() else None
            raise RuntimeError(f"The program received {got!r}, not {wanted!r}") from None
        return wanted


def compose(app, source, letters):
    """Types `letters` into an input method and returns the composing text the terminal draws at its cursor."""
    app.type(source, *letters)
    return app.wait_page(PANE + "const p=pane.querySelector('[data-terminal-preedit]');return p&&!p.hidden&&p.textContent",
                         f"No composing text for {letters}")


def input_methods(app, report):
    app.prefer_native()
    app.open_local("textarea[data-terminal-editor]")
    report["devicePixelRatio"] = app.page("return window.devicePixelRatio")
    app.page(PANE + "const e=pane.querySelector('[data-terminal-editor]');window.lazyshSeen=[];"
             "for(const n of ['keydown','compositionstart','compositionend'])e.addEventListener(n,v=>window.lazyshSeen.push([n,v.key??v.data,v.keyCode??'',v.isComposing??''].join(' ')),true);")
    try:
        app.line("tee ime")
        report["japanesePreedit"] = compose(app, JAPANESE, "nihon")
        app.type(JAPANESE, "space", "return")
        committed = PANE + "return pane.querySelector('[data-terminal-preedit]').hidden"
        # Japanese input can keep the converted text marked after the first Return; a textarea in a bare WKWebView does the same.
        if not app.page(committed):
            app.type(JAPANESE, "return")
        app.wait_page(committed, "Return did not commit the Japanese text")
        app.type(JAPANESE, "return")
        report["pinyinPreedit"] = compose(app, PINYIN, "nihao")
        app.type(PINYIN, "space")
        app.type(LATIN, "return", "ctrl-d")
        report["received"] = app.read("ime", "日本\n你好\n")
    finally:
        report["events"] = app.page("return window.lazyshSeen")
    subprocess.run(["screencapture", "-x", str(app.out / "ime.png")], check=True, timeout=15)


def last_phrase(app):
    """What VoiceOver said last, asked through AppleScript."""
    ask = subprocess.Popen(["osascript", "-e", 'tell application "VoiceOver" to return content of last phrase'],
                           text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        output, error = ask.communicate(timeout=8)
    except subprocess.TimeoutExpired:
        # The first question waits for the desktop's user to allow it.
        subprocess.run([str(app.allow)], check=True, timeout=60)
        output, error = ask.communicate(timeout=20)
    return output.strip() or error.strip()


def spoken(app, word):
    """Waits until VoiceOver's own last phrase carries `word`."""
    heard = []

    def phrase():
        text = last_phrase(app)
        if text not in heard:
            heard.append(text)
        return text if word in text else None

    try:
        return wait_for(phrase, "", 40)
    except RuntimeError:
        raise RuntimeError(f"VoiceOver never said {word!r}; it said {heard}") from None


def voice_over(app, report):
    # The word VoiceOver has to say is printed by a program, never typed, so typing echo cannot satisfy the check.
    (app.home / "say").write_text("sleep 40\necho giraffe\n")
    (app.home / "again").write_text("sleep 3\necho pelican\n")
    app.line("clear")
    # Started before VoiceOver, so an open session gets its output while the reader is on with nothing typed in between.
    app.line("sh say")
    subprocess.run(["defaults", "write", "com.apple.VoiceOverTraining", "doNotShowSplashScreen", "-bool", "true"], check=True)
    subprocess.run(["defaults", "write", "com.apple.VoiceOver4/default", "SCREnableAppleScript", "-bool", "true"], check=True)
    subprocess.run(["sudo", "sh", "-c", "printf a > /private/var/db/Accessibility/.VoiceOverAppleScriptEnabled"], check=True)
    starter = subprocess.Popen([VOICEOVER])
    try:
        app.wait_page("const r=await import('/src/androidScreenReader.ts');return r.systemScreenReader()", "VoiceOver did not start", 60)
        last_phrase(app)
        app.wait_page(PANE + "return pane.textContent.includes('giraffe')", "The open native session exposes no rows to VoiceOver", 60)
        report["openSessionSpoke"] = spoken(app, "giraffe")
        # A new session takes the accessible backend although the preference says native.
        app.open_local("textarea.xterm-helper-textarea")
        report["refusal"] = app.page("const b=await import('/src/terminalBackends.ts');return b.backendRefusal('native',false)")
        if app.page(PANE + "return !!pane.querySelector('[data-terminal-surface]')") or not report["refusal"]:
            raise RuntimeError(f"The new session did not fall back to xterm.js: {report['refusal']}")
        app.line("sh again")
        report["fallbackSpoke"] = spoken(app, "pelican")
        subprocess.run(["screencapture", "-x", str(app.out / "voiceover.png")], check=True, timeout=15)
    finally:
        subprocess.run(["pkill", "-x", "VoiceOver"], check=False)
        starter.wait(timeout=10)


def kill_switch(app, report):
    app.prefer_native()
    app.open_local("textarea.xterm-helper-textarea")
    report["refusal"] = app.page("const b=await import('/src/terminalBackends.ts');return b.backendRefusal('native',false)")
    app.line("tee off")
    app.line("works")
    app.type(LATIN, "ctrl-d")
    report["received"] = app.read("off", "works\n")


def main(path, out):
    if os.environ.get("GITHUB_ACTIONS") != "true":
        raise SystemExit("Run this on a disposable CI desktop: it starts VoiceOver and changes the input source")
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    tools = [out / "keys", out / "allow"]
    for tool in tools:
        subprocess.run(["swiftc", str(HERE / f"{tool.name}.swift"), "-o", str(tool)], check=True, timeout=180)
    report = {}
    failed = []
    for name, checks, native_off in (("native", (input_methods, voice_over), False), ("kill-switch", (kill_switch,), True)):
        report[name] = {}
        try:
            with App(path, out / name, tools, native_off) as app:
                for check in checks:
                    check(app, report[name])
        except Exception as error:  # Every run reports: one failure must not hide the next one's result.
            report[name]["error"] = str(error)
            failed.append(name)
        print(json.dumps({name: report[name]}, ensure_ascii=False), flush=True)
    (out / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    return 1 if failed else 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path)
    parser.add_argument("output", type=Path)
    options = parser.parse_args()
    sys.exit(main(options.app.resolve(), options.output.resolve()))
