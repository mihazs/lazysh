"""The program inside a local terminal of bench/linuxNativeBench.ts: streams a file into the terminal and times its answer.

One JSON command per line arrives on the FIFO <directory>/cmd.<pid>; each answer is written to the command's "out" file.
"""

import json
import os
from pathlib import Path
import re
import select
import sys
import time
import tty

CHUNK = 16384
REPORT = re.compile(rb"\x1b\[(\d+);(\d+)R")


def cursor_report(timeout):
    """Ask for the cursor position. A terminal answers only after it has parsed every byte sent before the question."""
    os.write(1, b"\x1b[6n")
    reply, deadline = b"", time.monotonic() + timeout
    while not (found := REPORT.search(reply)):
        if not select.select([0], [], [], max(0, deadline - time.monotonic()))[0]:
            raise TimeoutError(f"no cursor report: {reply[-40:]!r}")
        data = os.read(0, 1024)
        if not data:
            raise EOFError("the terminal closed")
        reply += data
    return [int(found[1]), int(found[2])]


def write_all(data):
    view = memoryview(data)
    while view:
        view = view[os.write(1, view[:CHUNK]):]


def stream(path, timeout=120):
    data = Path(path).read_bytes()
    write_all(b"\x1bc")
    cursor_report(timeout)
    started = time.monotonic()
    write_all(data)
    cursor = cursor_report(timeout)
    return {"ms": (time.monotonic() - started) * 1000, "bytes": len(data), "cursor": cursor}


def answer(out, result):
    pending = Path(f"{out}.tmp")
    pending.write_text(json.dumps(result), encoding="ascii")
    pending.replace(out)


def main(directory):
    tty.setraw(0)
    fifo = Path(directory) / f"cmd.{os.getpid()}"
    os.mkfifo(fifo)
    write_all(b"\x1bcbench $ ")
    with open(Path(directory) / "agents", "a", encoding="ascii") as agents:
        agents.write(f"{os.getpid()}\n")
    while True:
        for line in fifo.read_text(encoding="ascii").splitlines():
            command = json.loads(line)
            try:
                if command["cmd"] == "size":
                    size = os.get_terminal_size()
                    result = {"cols": size.columns, "rows": size.lines}
                elif command["cmd"] == "stream":
                    result = stream(command["file"])
                else:
                    write_all(b"\x1bcbench $ ")
                    result = {}
            except (OSError, EOFError, TimeoutError) as error:
                result = {"error": str(error)}
            answer(command["out"], result)


if __name__ == "__main__":
    main(sys.argv[1])
