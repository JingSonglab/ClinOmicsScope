#!/usr/bin/env python3
"""Global compute gate for CPU-heavy analysis endpoints.

Why this exists
---------------
The backend is a single uvicorn process: every analysis handler runs in a
worker thread, and the heavy ones — GSEA permutation slices, network builds,
spatial slide assembly (zstd decode + per-spot matrices), scRNA marker
heatmaps — keep a core busy for seconds to a minute each. Without a gate, a
burst of a few tab switches multiplies threads and resident matrices until
the box (8 cores / 14 GB / no swap) saturates and the OOM killer takes the
whole site down instead of just slowing one request.

Design notes
------------
- The semaphore is acquired inside the worker thread, never on the event
  loop, so a waiting request blocks its thread instead of starving request
  handling (all call sites go through ``asyncio.to_thread``).
- Re-entrancy uses a thread-local depth counter: some gated functions call
  each other (``lr_scores`` -> ``tumor_stroma_interface``). With a plain
  non-re-entrant semaphore, threads holding a slot while waiting for their
  own inner acquire would deadlock once every slot is taken.
- Budget: HEAVY_SLOTS concurrent heavy jobs of ~1 core each. Moran's I keeps
  a tighter private gate (2 runs x 3 threads) in spatial_engine, so the
  combined worst case stays at or below the 8 available cores.
- The slot count comes from config (HEAVY_SLOTS, default 2): the analysis
  service runs as its own process next to the corpus backend, and the two gates
  split one box's budget instead of each assuming all of it. The gate is
  per-process, so it cannot coordinate across the two services.
"""
import functools
import threading

from config import HEAVY_SLOTS

_sem = threading.Semaphore(HEAVY_SLOTS)
_local = threading.local()
_counter_lock = threading.Lock()
_waiting = 0        # threads currently blocked on the gate
_running = 0        # threads currently inside the gate


def gate_stats() -> dict:
    """Snapshot for debugging / a future /health probe."""
    with _counter_lock:
        return {'slots': HEAVY_SLOTS, 'running': _running, 'waiting': _waiting}


def heavy(fn):
    """Run `fn` under the global heavy-compute gate (re-entrant per thread).

    Wrap the *synchronous* engine function, not the async route handler: the
    engine function is the one that runs in a worker thread.
    """

    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        depth = getattr(_local, 'depth', 0)
        if depth:
            # Already inside the gate on this thread — do not acquire again.
            _local.depth = depth + 1
            try:
                return fn(*args, **kwargs)
            finally:
                _local.depth = depth

        global _waiting, _running
        with _counter_lock:
            _waiting += 1
        try:
            _sem.acquire()
        finally:
            with _counter_lock:
                _waiting -= 1
                _running += 1
        _local.depth = 1
        try:
            return fn(*args, **kwargs)
        finally:
            _local.depth = 0
            with _counter_lock:
                _running -= 1
            _sem.release()

    return wrapper
