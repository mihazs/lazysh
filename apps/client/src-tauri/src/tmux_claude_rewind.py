"""Owned Claude-shaped confirmation: visible selected row, hidden physical cursor, raw key ledger."""
import os
import signal
import sys
import tty

capture, log, misplaced = sys.argv[1:]
rows = open(capture, encoding="utf8").read().splitlines()
selected = next((index, row.index("❯")) for index, row in enumerate(rows) if "❯" in row)


def redraw(*_):
    y, x = selected
    os.write(1, ("\x1b[?2004h\x1b[?25l\x1b[2J\x1b[H" + "\r\n".join(rows) + f"\x1b[{y + 1 + int(misplaced)};{x + 1}H").encode())


tty.setraw(0)
signal.signal(signal.SIGWINCH, redraw)
redraw()
with open(log, "wb", buffering=0) as ledger:
    while key := os.read(0, 1):
        ledger.write(key)
