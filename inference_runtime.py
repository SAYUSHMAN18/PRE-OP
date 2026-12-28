"""Bounded inference admission, single-flight deduplication and privacy-safe metrics.

In-process limits for one worker; do not mistake these for a distributed queue.
Only successful provider JSON is cached, in RAM, keyed by complete model payload.
"""

from collections import OrderedDict, Counter
from contextlib import contextmanager
import copy
import hashlib
import json
import threading
import time


class CapacityError(Exception):
    def __init__(self, message, retry_after=2):
        super().__init__(message)
        self.retry_after = retry_after


class InferenceRuntime:
    def __init__(
        self,
        capacity=2,
        cache_entries=64,
        ttl=120,
        cooldown=20,
        failure_threshold=3,
        clock=time.monotonic,
    ):
        self.capacity = capacity
        self.slots = threading.BoundedSemaphore(capacity)
        self.lock = threading.RLock()
        self.cache = OrderedDict()
        self.pending = {}
        self.cache_entries = cache_entries
        self.ttl = ttl
        self.cooldown = cooldown
        self.failure_threshold = failure_threshold
        self.clock = clock
        self.failures = 0
        self.open_until = 0
        self.probe_active = False
        self.counts = Counter()

    @contextmanager
    def slot(self):
        if not self.slots.acquire(blocking=False):
            with self.lock:
                self.counts["capacityRejected"] += 1
            raise CapacityError(
                "Analysis capacity is full. Evidence is retained; retry shortly."
            )
        with self.lock:
            self.counts["active"] += 1
        try:
            yield
        finally:
            with self.lock:
                self.counts["active"] -= 1
            self.slots.release()

    def execute(self, model, payload, operation):
        digest = hashlib.sha256(
            json.dumps(
                {"model": model, "payload": payload},
                sort_keys=True,
                separators=(",", ":"),
                allow_nan=False,
            ).encode()
        ).hexdigest()
        with self.lock:
            cached = self.cache.get(digest)
            if cached and cached[0] > self.clock():
                self.cache.move_to_end(digest)
                self.counts["cacheHits"] += 1
                return copy.deepcopy(cached[1])
            self.cache.pop(digest, None)
            existing = self.pending.get(digest)
            owner = existing is None
            if existing:
                self.counts["deduplicated"] += 1
            else:
                existing = {"event": threading.Event()}
                self.pending[digest] = existing
        if not owner:
            if not existing["event"].wait(50):
                raise CapacityError(
                    "The earlier analysis is still running. Retry shortly."
                )
            if "error" in existing:
                raise existing["error"]
            return copy.deepcopy(existing["result"])
        started = self.clock()
        provider_called = False
        owns_probe = False
        try:
            with self.slot():
                with self.lock:
                    now = self.clock()
                    if self.open_until > now or (self.open_until and self.probe_active):
                        self.counts["circuitRejected"] += 1
                        raise CapacityError(
                            "AI provider is recovering. Continue manual review or retry shortly.",
                            max(2, int(self.open_until - now) + 1),
                        )
                    if self.open_until:
                        self.probe_active = True
                        owns_probe = True
                provider_called = True
                result = operation()
                if not isinstance(result, dict):
                    raise ValueError("Provider result must be a JSON object.")
                encoded_size = len(json.dumps(result, allow_nan=False))
                with self.lock:
                    self.failures = 0
                    self.open_until = 0
                    self.counts["completed"] += 1
                    self.counts["durationMsTotal"] += round(
                        (self.clock() - started) * 1000
                    )
                    if encoded_size <= 256_000:
                        self.cache[digest] = (
                            self.clock() + self.ttl,
                            copy.deepcopy(result),
                        )
                        while len(self.cache) > self.cache_entries:
                            self.cache.popitem(last=False)
                existing["result"] = copy.deepcopy(result)
                return result
        except Exception as error:
            existing["error"] = error
            if provider_called:
                with self.lock:
                    self.failures += 1
                    self.counts["failed"] += 1
                    if self.failures >= self.failure_threshold:
                        self.open_until = self.clock() + self.cooldown
            raise
        finally:
            with self.lock:
                if owns_probe:
                    self.probe_active = False
                self.pending.pop(digest, None)
                existing["event"].set()

    def snapshot(self):
        with self.lock:
            return {
                **dict(self.counts),
                "capacity": self.capacity,
                "cacheEntries": len(self.cache),
                "pending": len(self.pending),
                "circuit": (
                    "open"
                    if self.open_until > self.clock()
                    else "half-open" if self.open_until else "closed"
                ),
            }

    def clear_cache(self):
        with self.lock:
            self.cache.clear()


class RequestMetrics:
    def __init__(self):
        self.lock = threading.Lock()
        self.counts = Counter()
        self.total_ms = 0

    def record(self, status, elapsed_ms):
        with self.lock:
            self.counts[str(status)] += 1
            self.total_ms += elapsed_ms

    def snapshot(self):
        with self.lock:
            total = sum(self.counts.values())
            return {
                "requests": total,
                "byStatus": dict(self.counts),
                "meanDurationMs": round(self.total_ms / total, 1) if total else 0,
            }
