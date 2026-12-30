"""Startup of two release builds on one hosted runner, launches interleaved (#2736).

Usage: measure-startup.py <windows|macos|android> <before> <after> <report.json>
Each launch starts from an empty profile. One warm-up launch per build is discarded.
"""
import glob, json, os, platform, shutil, statistics, subprocess, sys, time

RUNS, IDLE_SECONDS, PACKAGE = 8, 15, 'app.lazysh.client'


def run(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout


class Desktop:
    def __init__(self, system):
        import psutil
        self.psutil, self.system = psutil, system

    def reset(self):
        if self.system == 'windows':
            paths = [os.path.join(os.environ[key], PACKAGE) for key in ('APPDATA', 'LOCALAPPDATA')]
        else:
            paths = glob.glob(os.path.expanduser(f'~/Library/*/{PACKAGE}*')) + glob.glob(os.path.expanduser('~/Library/*/lazysh*'))
        for path in paths:
            for _ in range(20):
                if not os.path.exists(path):
                    break
                shutil.rmtree(path, ignore_errors=True) if os.path.isdir(path) else os.remove(path)
                time.sleep(0.5)
            assert not os.path.exists(path), f'profile still present: {path}'

    def webkit(self):
        # WKWebView's helpers are XPC services, not children of the app.
        return {p.pid for p in self.psutil.process_iter(['name']) if (p.info['name'] or '').startswith('com.apple.WebKit')}

    def start(self, binary):
        self.earlier = self.webkit() if self.system == 'macos' else set()
        self.seen = {}
        self.began = time.perf_counter()
        log = open('app-output.log', 'w')
        self.app = subprocess.Popen([binary], stdout=log, stderr=log)
        cold = None
        while cold is None and time.perf_counter() - self.began < 60:
            assert self.app.poll() is None, f'the application exited with {self.app.returncode}: {open("app-output.log").read()[-4000:]}'
            if self.window():
                cold = (time.perf_counter() - self.began) * 1000
            else:
                time.sleep(0.02)
        return cold

    def window(self):
        if self.system == 'macos':
            import Quartz
            listed = Quartz.CGWindowListCopyWindowInfo(Quartz.kCGWindowListOptionOnScreenOnly, Quartz.kCGNullWindowID)
            return any(w['kCGWindowOwnerPID'] == self.app.pid and w['kCGWindowLayer'] == 0 for w in listed)
        import ctypes
        from ctypes import wintypes
        user32, found = ctypes.windll.user32, []

        @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        def visit(handle, _):
            owner = wintypes.DWORD()
            user32.GetWindowThreadProcessId(handle, ctypes.byref(owner))
            if owner.value == self.app.pid and user32.IsWindowVisible(handle):
                rect = wintypes.RECT()
                user32.GetWindowRect(handle, ctypes.byref(rect))
                if rect.right - rect.left >= 360:  # the app's minimum width; skips helper windows
                    found.append(handle)
            return True

        user32.EnumWindows(visit, 0)
        return bool(found)

    def tree(self):
        processes = []
        try:
            root = self.psutil.Process(self.app.pid)
            processes = [root, *root.children(recursive=True)]
        except self.psutil.NoSuchProcess:
            pass
        if self.system == 'macos':
            for pid in self.webkit() - self.earlier:
                try:
                    processes.append(self.psutil.Process(pid))
                except self.psutil.NoSuchProcess:
                    pass
        return processes

    def sample(self):
        """(CPU seconds of every process seen so far, resident MiB now, live process count)"""
        rss, count = 0, 0
        for process in self.tree():
            try:
                times = process.cpu_times()
                rss += process.memory_info().rss
                self.seen[process.pid] = times.user + times.system
                count += 1
            except (self.psutil.NoSuchProcess, self.psutil.AccessDenied):
                pass
        return sum(self.seen.values()), rss / 2**20, count

    def stop(self):
        processes = self.tree()
        for process in processes:
            try:
                process.kill()
            except self.psutil.NoSuchProcess:
                pass
        self.psutil.wait_procs(processes, timeout=10)
        self.app.wait(timeout=10)
        time.sleep(2)


class Android:
    def adb(self, *args):
        return run('adb', *args)

    def reset(self):
        subprocess.run(['adb', 'uninstall', PACKAGE], capture_output=True)

    def processes(self):
        for line in self.adb('shell', 'ps', '-A', '-o', 'PID,TIME+,RSS,NAME').splitlines()[1:]:
            pid, spent, rss, name = line.split(None, 3)
            seconds = 0.0
            for part in spent.split(':'):
                seconds = seconds * 60 + float(part)
            yield int(pid), seconds, int(rss), name

    def mine(self):
        # The app, plus the WebView processes that appeared for this launch.
        return [row for row in self.processes() if row[3].startswith(PACKAGE)
                or (row[0] not in self.earlier and ('webview' in row[3] or 'sandboxed_process' in row[3]))]

    def start(self, apk):
        self.adb('install', apk)
        time.sleep(5)
        self.earlier = {row[0] for row in self.processes()}
        self.seen = {}
        self.began = time.perf_counter()
        output = self.adb('shell', 'am', 'start', '-W', '-n', f'{PACKAGE}/.MainActivity')
        fields = dict(line.split(': ', 1) for line in output.splitlines() if ': ' in line)
        assert fields.get('Status') == 'ok', output
        return float(fields['TotalTime'])

    def sample(self):
        rows = self.mine()
        for pid, seconds, _, _ in rows:
            self.seen[pid] = seconds
        assert any(row[3] == PACKAGE for row in rows), 'the application is not running'
        return sum(self.seen.values()), sum(row[2] for row in rows) / 1024, len(rows)

    def stop(self):
        self.adb('shell', 'am', 'force-stop', PACKAGE)
        time.sleep(2)


def measure(target, path):
    target.reset()
    try:
        cold = target.start(path)
        cpu, peak, count = target.sample()
        settled = startup_cpu = None
        quiet, previous, at = 0, cpu, time.perf_counter()
        # Startup is over once the tree stays below 5% of one core for three samples in a row.
        while settled is None and time.perf_counter() - target.began < 90:
            time.sleep(1)
            cpu, rss, count = target.sample()
            now = time.perf_counter()
            quiet = quiet + 1 if cpu - previous < 0.05 * (now - at) else 0
            previous, at, peak = cpu, now, max(peak, rss)
            if quiet == 3:
                settled, startup_cpu = (now - target.began) * 1000, cpu
        start_cpu, _, _ = target.sample()
        start_at = time.perf_counter()
        time.sleep(IDLE_SECONDS)
        end_cpu, rss, count = target.sample()
        idle = (end_cpu - start_cpu) / (time.perf_counter() - start_at) * 100
        return {'coldStartMs': cold, 'settledMs': settled, 'startupCpuSeconds': startup_cpu,
                'idleCpuPercent': idle, 'peakRssMiB': max(peak, rss), 'processes': count}
    finally:
        target.stop()


def main(system, before, after, report):
    target = Android() if system == 'android' else Desktop(system)
    paths = {'before': os.path.abspath(before), 'after': os.path.abspath(after)}
    for name in paths:
        print('warm-up', name, measure(target, paths[name]), flush=True)
    runs = {'before': [], 'after': []}
    for index in range(RUNS):
        for name in ('before', 'after') if index % 2 == 0 else ('after', 'before'):
            runs[name].append(measure(target, paths[name]))
            print(index + 1, name, json.dumps(runs[name][-1]), flush=True)
    summary = {}
    for name, results in runs.items():
        summary[name] = {}
        for key in results[0]:
            values = [r[key] for r in results if r[key] is not None]
            summary[name][key] = {'median': statistics.median(values), 'min': min(values), 'max': max(values), 'n': len(values)} if values else None
    out = {'system': system, 'runner': platform.platform(), 'cores': os.cpu_count(), 'idleSeconds': IDLE_SECONDS,
           'bytes': {name: os.path.getsize(path) for name, path in paths.items() if os.path.isfile(path)},
           'summary': summary, 'runs': runs}
    with open(report, 'w') as handle:
        json.dump(out, handle, indent=2)
    text = json.dumps({key: out[key] for key in ('system', 'runner', 'cores', 'bytes', 'summary')})
    print('SUMMARY', text)


if __name__ == '__main__':
    main(*sys.argv[1:])
