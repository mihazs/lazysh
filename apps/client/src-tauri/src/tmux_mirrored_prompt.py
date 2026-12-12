"""Owned Claude-shaped editor: hidden physical caret, inverse virtual cell, logical End."""
import os
import signal
import sys
import tty

text, log = sys.argv[1:]
caret = 5


def repaint(*_):
    width = os.get_terminal_size().columns
    rule = "─" * width
    row = "❯ " + text[:caret] + "\x1b[7m" + (text[caret:caret + 1] or " ") + "\x1b[27m" + text[caret + 1:]
    screen = f"\x1b[?25l\x1b[2J\x1b[2;1H{rule}\x1b[3;1H{row}\x1b[4;1H{rule}\x1b[5;1H  ⏸ manual mode on\x1b[3;{caret + 3}H"
    os.write(1, screen.encode())


tty.setraw(0)
signal.signal(signal.SIGWINCH, repaint)
repaint()
with open(log, "wb", buffering=0) as delivered:
    while key := os.read(0, 1):
        delivered.write(key)
        if key == b"\x05":
            caret = len(text)
            repaint()
        elif key == b"\r":
            break
