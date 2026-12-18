import json
import os
import subprocess
import sys
import threading
import time
import unittest

from throttle import AllOf, SlidingWindowLog, TokenBucket

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def yielding_clock():
    time.sleep(0)  # hand the GIL to another thread mid-call
    return 1000.0


class SlowKey:
    """A key whose hashing lets other threads run, as a user-defined key might."""

    def __init__(self, name):
        self.name = name

    def __hash__(self):
        time.sleep(0)
        return hash(self.name)

    def __eq__(self, other):
        return isinstance(other, SlowKey) and other.name == self.name


def hammer(fn, threads=8, calls=400, timeout=30):
    results = []
    lock = threading.Lock()
    start = threading.Barrier(threads)

    def work(n):
        mine = []
        start.wait()
        for i in range(calls):
            mine.append(fn(n, i))
        with lock:
            results.extend(mine)

    old = sys.getswitchinterval()
    sys.setswitchinterval(1e-6)
    try:
        ts = [threading.Thread(target=work, args=(n,), daemon=True) for n in range(threads)]
        for t in ts:
            t.start()
        deadline = time.monotonic() + timeout
        for t in ts:
            t.join(max(0.0, deadline - time.monotonic()))
        if any(t.is_alive() for t in ts):
            raise AssertionError("threads did not finish: deadlock?")
    finally:
        sys.setswitchinterval(old)
    return results


def timed(code, timeout=40):
    p = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, cwd=ROOT, timeout=timeout)
    if p.returncode:
        raise AssertionError(p.stderr[-2000:])
    return json.loads(p.stdout)


class Concurrency(unittest.TestCase):
    def test_window_exact_total_under_threads(self):
        lim = SlidingWindowLog(1000, 60, clock=yielding_clock)
        results = hammer(lambda n, i: lim.allow(SlowKey("shared")))
        self.assertEqual(sum(results), 1000)

    def test_bucket_exact_totals_under_threads(self):
        bucket = TokenBucket(10, 0.001, clock=yielding_clock)
        results = hammer(lambda n, i: (i % 40, bucket.allow(SlowKey(i % 40))))
        per_key = {}
        for key, ok in results:
            per_key[key] = per_key.get(key, 0) + ok
        self.assertEqual(per_key, {k: 10 for k in range(40)})

    def test_overlapping_all_of_atomic_and_deadlock_free(self):
        a = SlidingWindowLog(500, 600, clock=yielding_clock)
        b = TokenBucket(300, 0.0001, clock=yielding_clock)
        x, y = AllOf(a, b), AllOf(b, a)

        def call(n, i):
            if n >= 6:
                return ("direct", a.allow(SlowKey("k")))
            return ("all", (x if (n + i) % 2 else y).allow(SlowKey("k")))

        results = hammer(call, threads=8, calls=200)
        both = sum(ok for kind, ok in results if kind == "all")
        direct = sum(ok for kind, ok in results if kind == "direct")
        self.assertLessEqual(both, 300)
        self.assertLessEqual(both + direct, 500)
        self.assertTrue(both == 300 or both + direct == 500, (both, direct))


class Performance(unittest.TestCase):
    def test_many_entries_in_one_window(self):
        code = (
            "import json, time\n"
            "from throttle import SlidingWindowLog\n"
            "t = [0.0]\n"
            "lim = SlidingWindowLog(10**6, 10**6, clock=lambda: t[0])\n"
            "start = time.perf_counter()\n"
            "ok = 0\n"
            "for i in range(200000):\n"
            "    t[0] = i * 0.001\n"
            "    ok += lim.allow('k')\n"
            "print(json.dumps([ok, time.perf_counter() - start]))\n"
        )
        ok, seconds = timed(code)
        self.assertEqual(ok, 200000)
        self.assertLess(seconds, 15)

    def test_many_idle_keys(self):
        code = (
            "import json, time\n"
            "from throttle import TokenBucket\n"
            "t = [0.0]\n"
            "b = TokenBucket(5, 1, clock=lambda: t[0], idle_ttl=5)\n"
            "start = time.perf_counter()\n"
            "for i in range(200000):\n"
            "    t[0] = i * 0.001\n"
            "    b.allow(i)\n"
            "print(json.dumps([len(b.tracked_keys()), time.perf_counter() - start]))\n"
        )
        kept, seconds = timed(code)
        self.assertEqual(kept, 5000)
        self.assertLess(seconds, 15)

    def test_retry_after_on_a_long_log(self):
        code = (
            "import json, time\n"
            "from throttle import SlidingWindowLog\n"
            "t = [0.0]\n"
            "lim = SlidingWindowLog(10**6, 10**6, clock=lambda: t[0])\n"
            "for i in range(100000):\n"
            "    t[0] = i * 0.25\n"
            "    lim.allow('k')\n"
            "t[0] = 30000.0\n"
            "start = time.perf_counter()\n"
            "out = [lim.retry_after('k', 950000 + (j % 1000)) for j in range(20000)]\n"
            "print(json.dumps([out[0], out[999], time.perf_counter() - start]))\n"
        )
        first, last, seconds = timed(code)
        # cost 950000 needs the oldest 50000 entries gone: entry 49999 was at 12499.75
        self.assertEqual(first, 12499.75 + 10**6 - 30000.0)
        self.assertEqual(last, 12749.5 + 10**6 - 30000.0)
        self.assertLess(seconds, 10)
