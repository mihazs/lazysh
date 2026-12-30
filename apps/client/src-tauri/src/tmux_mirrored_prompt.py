"""Owned Claude-shaped editor: hidden physical caret, inverse virtual cell, logical End."""
import os
import signal
import sys
import time
import tty

text, log, profile, *options = sys.argv[1:]
bracketed = "\x1b[?2004l" if options == ["0"] else "\x1b[?2004h"
# "literal:changed" is an editor that shows something else once printable input arrives.
literal_change = text == "literal:changed"
if literal_change:
    text = ""
rejection = text.startswith("reject:")
behavior = text.removeprefix("reject:") if rejection else ""
if rejection:
    text = "[Pasted Content 1106477 chars]"
error = "■ Message exceeds the maximum length of 1048576 characters (1106477 provided)."
claude_clear = text.startswith("clear:")
clear_behavior = ""
if claude_clear:
    text = text.removeprefix("clear:")
    if text.startswith("change:"):
        clear_behavior = "changed"
        text = text.removeprefix("change:")
line = text.count("\n")
caret = 0 if rejection else min(5, len(text.split("\n")[line]))
# OpenCode, Gemini CLI and Grok Build show one token for a large paste.
pasting_profile = profile in ("opencode", "gemini", "grok")
opencode_behavior = text if pasting_profile else ""
opencode_marker = ""
opencode_separator = False
opencode_pending = bytearray()
opencode_pasting = False
caret_in_box = 0
if pasting_profile:
    text = "changed draft" if opencode_behavior == "changed" else ""


def repaint(*_):
    size = os.get_terminal_size()
    width = size.columns
    if profile in ("gemini", "grok"):
        y = size.lines - 6
        body = opencode_marker or text
        if profile == "gemini":
            x = 3 + len(opencode_marker)
            box = ["▄" * width, " > " + (body or "  Type your message or @path/to/file"), "▀" * width,
                   " workspace (/directory)   sandbox"]
            cursor = "\x1b[?25l"
        else:
            # The typed draft is left with the caret at Home until End moves it.
            x = 6 + caret_in_box
            box = ["  ╭" + "─" * (width - 6) + "╮", "  │ ❯ " + body.ljust(width - 9) + "│",
                   "  ╰" + "─" * (width - 16) + " stand-in ─╯"]
            cursor = "\x1b[?25h"
        screen = "\x1b[2J" + cursor + bracketed
        screen += "".join(f"\x1b[{y + offset};1H{row}" for offset, row in enumerate(box))
        screen += f"\x1b[{y + 1};{x + 1}H"
        os.write(1, screen.encode())
        return
    if profile == "opencode":
        y = size.lines - 6
        body = opencode_marker or text
        x = 5 + len(body) + int(opencode_separator)
        box = ["  ┃", "  ┃  " + body + (" " if opencode_separator else ""), "  ┃",
               "  ┃  Build · Owned model Owned local", "  ╹" + "▀" * (width - 5),
               "  /owned/project   ctrl+p commands"]
        screen = "\x1b[2J\x1b[?25h" + bracketed
        screen += "".join(f"\x1b[{y + offset};1H{row}" for offset, row in enumerate(box))
        screen += f"\x1b[{y + 1};{x + 1}H"
        os.write(1, screen.encode())
        return
    rule = "─" * width
    top = bottom = rule
    shift = 0

    def clipped(direction, hidden):
        marker = f"─── {direction} {hidden} more "
        return marker + "─" * (width - len(marker))

    if claude_clear:
        parts = text.split("\n")
        last = parts[-1]
        parts[-1] = last[:caret] + "\x1b[7m" + (last[caret:caret + 1] or " ") + "\x1b[27m" + last[caret + 1:]
        lines = ["❯ " + parts[0]] + ["  " + part for part in parts[1:]]
        height = len(lines) + 3
        screen = f"\x1b[2J\x1b[?25l{bracketed}\x1b[2;1H{rule}\x1b[3;1H" + "\r\n".join(lines) + f"\x1b[{height};1H{rule}\x1b[{height+1};1H  ⏸ manual mode on\x1b[{height-1};{caret+3}H"
        os.write(1, screen.encode())
        return
    if profile == "claude":
        lines = text.split("\n")
        lines[line] = lines[line][:caret] + "\x1b[7m" + (lines[line][caret:caret + 1] or " ") + "\x1b[27m" + lines[line][caret + 1:]
        rows = [("❯ " if index == 0 else "  ") + shown for index, shown in enumerate(lines)]
        footer = "  ⏸ manual mode on"
        display = "\x1b[?25l"
        # Claude clips its editor after seven rows and follows the caret with the visible window.
        count = min(len(rows), 7)
        shift = min(line, len(rows) - count)
        if count < len(rows):
            below_hidden = len(rows) - shift - count
            top = clipped("↑", shift) if shift else rule
            bottom = clipped("↓", below_hidden) if below_hidden else rule
            rows = rows[shift:shift + count]
    else:
        rows = ["› " + (text or "\x1b[2mAsk Codex to do anything\x1b[0m")]
        footer = "  gpt-5.4 default · /owned\x1b[6;1H  ← for agents · ? for shortcuts"
        display = "\x1b[?25h"
    if behavior == "padded":
        top = bottom = ""
    if rejection:
        if text:
            rows = ["› \x1b[38;5;6m" + text + "\x1b[0m" if behavior != "literal" else "› " + text]
        footer = footer if not text else "  gpt-5.4 default · /owned"
        display += ("\x1b[1;1H\x1b[38;5;1m" + error + "\x1b[0m")
    body = "".join(f"\x1b[{3 + index};1H{shown}" for index, shown in enumerate(rows))
    below = len(rows) + 3
    screen = f"\x1b[2J{display}{bracketed}\x1b[2;1H{top}{body}\x1b[{below};1H{bottom}\x1b[{below + 1};1H{footer}\x1b[{line - shift + 3};{caret + 3}H"
    os.write(1, screen.encode())


def marker(payload):
    lines = payload.count(b"\n") + 1 + int(opencode_behavior == "wrong-marker")
    if profile == "opencode":
        return f"[Pasted ~{lines} lines]"
    if profile == "grok":
        return "[Pasted: owned]"
    units = len(payload.decode().encode("utf-16-le")) // 2
    return f"[Pasted Text: {lines} lines]" if lines > 5 else f"[Pasted Text: {units} chars]"


def disable_bracketed(*_):
    global bracketed
    bracketed = "\x1b[?2004l"
    repaint()


tty.setraw(0)
signal.signal(signal.SIGWINCH, repaint)
last_input = 0.0
signal.signal(signal.SIGUSR1, disable_bracketed)
repaint()
with open(log, "wb", buffering=0) as delivered:
    while key := os.read(0, 65536):
        # Gemini CLI 0.74.1 takes an Enter within 30 ms of other input as a newline, so it is logged as one.
        now = time.monotonic()
        if profile == "gemini" and key.endswith(b"\r") and (key != b"\r" or now - last_input < 0.03):
            delivered.write(b"!newline")
        last_input = now
        delivered.write(key)
        if pasting_profile:
            opencode_pending.extend(key)
            start, end = b"\x1b[200~", b"\x1b[201~"
            while opencode_pending:
                if opencode_pasting:
                    at = opencode_pending.find(end)
                    if at < 0:
                        break
                    payload = opencode_pending[:at]
                    del opencode_pending[:at + len(end)]
                    opencode_pasting = False
                    opencode_marker = marker(payload)
                    opencode_separator = True
                    repaint()
                elif start.startswith(opencode_pending):
                    if len(opencode_pending) < len(start):
                        break
                    del opencode_pending[:len(start)]
                    opencode_pasting = True
                elif opencode_pending.startswith(start):
                    del opencode_pending[:len(start)]
                    opencode_pasting = True
                else:
                    byte = opencode_pending.pop(0)
                    if byte == 127 and opencode_behavior != "separator-stuck":
                        opencode_separator = False
                    if byte == 5 and not opencode_marker:
                        caret_in_box = len(text)
                    repaint()
            continue
        if not rejection and all(32 <= byte <= 126 for byte in key):
            text = "different" if literal_change else text[:caret] + key.decode("ascii") + text[caret:]
            caret = len(text)
            repaint()
        if key in (b"\x01", b"\x1b[A", b"\x1b[B"):
            line = min(max(line + (key == b"\x1b[B") - (key == b"\x1b[A"), 0), text.count("\n"))
            caret = 0 if key == b"\x01" else min(caret, len(text.split("\n")[line]))
            repaint()
        if key in (b"\x1b[D", b"\x1b[C"):
            caret = min(max(caret + (key == b"\x1b[C") - (key == b"\x1b[D"), 0), len(text.split("\n")[line]))
            repaint()
        if b"\x05" in key:
            caret = len(text.split("\n")[line])
            if clear_behavior == "changed":
                text = "other"
                line = 0
                caret = len(text)
            if behavior == "changed-after-end":
                text = "[Pasted Content 1106478 chars]"
            repaint()
        if b"\x15" in key and claude_clear:
            parts = text.split("\n")
            if parts[-1]:
                parts[-1] = ""
            elif len(parts) > 1:
                parts.pop()
            text = "\n".join(parts)
            line = len(parts) - 1
            caret = len(parts[-1])
            repaint()
        if b"\x15" in key and rejection and behavior != "stuck":
            text = ""
            caret = 0
            repaint()
