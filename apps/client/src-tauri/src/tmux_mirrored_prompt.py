"""Owned Claude-shaped editor: hidden physical caret, inverse virtual cell, logical End."""
import os
import signal
import sys
import tty

text, log, profile, *options = sys.argv[1:]
bracketed = "\x1b[?2004l" if options == ["0"] else "\x1b[?2004h"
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
caret = 0 if rejection else min(5, len(text.split("\n")[-1]))


def repaint(*_):
    width = os.get_terminal_size().columns
    rule = "─" * width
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
        row = "❯ " + text[:caret] + "\x1b[7m" + (text[caret:caret + 1] or " ") + "\x1b[27m" + text[caret + 1:]
        footer = "  ⏸ manual mode on"
        display = "\x1b[?25l"
    else:
        row = "› " + (text or "\x1b[2mAsk Codex to do anything\x1b[0m")
        footer = "  gpt-5.4 default · /owned\x1b[6;1H  ← for agents · ? for shortcuts"
        display = "\x1b[?25h"
    if rejection:
        if text:
            row = "› \x1b[38;5;6m" + text + "\x1b[0m" if behavior != "literal" else "› " + text
        footer = footer if not text else "  gpt-5.4 default · /owned"
        display += ("\x1b[1;1H\x1b[38;5;1m" + error + "\x1b[0m")
    screen = f"\x1b[2J{display}{bracketed}\x1b[2;1H{rule}\x1b[3;1H{row}\x1b[4;1H{rule}\x1b[5;1H{footer}\x1b[3;{caret + 3}H"
    os.write(1, screen.encode())


def disable_bracketed(*_):
    global bracketed
    bracketed = "\x1b[?2004l"
    repaint()


tty.setraw(0)
signal.signal(signal.SIGWINCH, repaint)
signal.signal(signal.SIGUSR1, disable_bracketed)
repaint()
with open(log, "wb", buffering=0) as delivered:
    while key := os.read(0, 65536):
        delivered.write(key)
        if b"\x05" in key:
            caret = len(text.split("\n")[-1])
            if clear_behavior == "changed":
                text = "other"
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
            caret = len(parts[-1])
            repaint()
        if b"\x15" in key and rejection and behavior != "stuck":
            text = ""
            caret = 0
            repaint()
