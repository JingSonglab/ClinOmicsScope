"""
Lightweight per-IP rate limiting for the analysis write endpoints.

In-memory sliding window, one bucket per (client ip, method, rule prefix) so a
burst on one endpoint can never consume another endpoint's quota.

The rule table is the analysis subset of MetaDataScope's services/rate_limit.py;
the corpus-side rules (export, batch lookups) moved out with that service.
"""
import time
from collections import defaultdict, deque
from typing import Deque, Dict, Tuple

# (method, path_prefix, max_requests, window_seconds)
RULES: Tuple[Tuple[str, str, int, int], ...] = (
    # Dataset upload runs a full standardisation pass over the user's tables.
    ("POST", "/api/analysis/upload", 10, 60),
    # Job submission is the async-compute surface (each job spawns a heavy
    # analysis); cap it so one IP cannot flood the FIFO queue.
    ("POST", "/api/analysis/jobs", 10, 60),
)


class RateLimiter:
    def __init__(self) -> None:
        self._hits: Dict[Tuple[str, str, str], Deque[float]] = defaultdict(deque)

    def check(self, key: str, method: str, path: str) -> Tuple[bool, int, int]:
        """Return (allowed, limit, retry_after_seconds)."""
        for rule_method, prefix, limit, window in RULES:
            if rule_method == method and path.startswith(prefix):
                now = time.time()
                q = self._hits[(key, rule_method, prefix)]
                while q and now - q[0] > window:
                    q.popleft()
                if len(q) >= limit:
                    retry_after = int(window - (now - q[0])) + 1
                    return False, limit, retry_after
                q.append(now)
                return True, limit, 0
        return True, 0, 0

    def reset(self) -> None:
        """Clear all counters (used by tests / manual reset)."""
        self._hits.clear()


rate_limiter = RateLimiter()


def client_ip(request) -> str:
    """Best-effort client IP behind nginx.

    nginx overwrites X-Real-IP with $remote_addr (the socket peer) and appends
    to X-Forwarded-For, so X-Real-IP is authoritative; X-Forwarded-For is only a
    fallback for direct (non-nginx) connections.
    """
    real = request.headers.get("X-Real-IP")
    if real:
        return real.strip() or "unknown"
    forwarded = request.headers.get("X-Forwarded-For")
    if forwarded:
        return forwarded.split(",")[0].strip() or "unknown"
    return request.client.host if request.client else "unknown"
