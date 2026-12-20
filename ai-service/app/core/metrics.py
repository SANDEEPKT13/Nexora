"""Lightweight in-process metrics collector for the FastAPI AI service (Module 11B)."""

from collections import defaultdict
from threading import Lock
from typing import Dict, List

_MAX_SAMPLES = 500


def _summarize(samples: List[float]) -> Dict:
    if not samples:
        return {"count": 0, "avg_ms": 0.0, "p95_ms": 0.0, "max_ms": 0.0}
    ordered = sorted(samples)
    p95_idx = min(len(ordered) - 1, int(len(ordered) * 0.95))
    return {
        "count": len(ordered),
        "avg_ms": round(sum(ordered) / len(ordered), 2),
        "p95_ms": round(ordered[p95_idx], 2),
        "max_ms": round(ordered[-1], 2),
    }


class MetricsRegistry:
    def __init__(self) -> None:
        self._lock = Lock()
        self.http_total = 0
        self.http_errors = 0
        self.http_latencies: List[float] = []
        self.stt_total = 0
        self.stt_failed = 0
        self.stt_latencies: List[float] = []
        self.llm_total = 0
        self.llm_failed = 0
        self.llm_tokens = 0
        self.by_model: Dict[str, int] = defaultdict(int)
        self.by_workflow: Dict[str, Dict] = {}

    def record_http(self, status_code: int, duration_ms: float) -> None:
        with self._lock:
            self.http_total += 1
            if status_code >= 400:
                self.http_errors += 1
            self.http_latencies.append(duration_ms)
            if len(self.http_latencies) > _MAX_SAMPLES:
                self.http_latencies.pop(0)

    def record_stt(self, failed: bool, duration_ms: float) -> None:
        with self._lock:
            self.stt_total += 1
            if failed:
                self.stt_failed += 1
            self.stt_latencies.append(duration_ms)
            if len(self.stt_latencies) > _MAX_SAMPLES:
                self.stt_latencies.pop(0)

    def record_llm(
        self,
        workflow: str,
        model: str,
        failed: bool,
        duration_ms: float,
        total_tokens: int = 0,
    ) -> None:
        with self._lock:
            self.llm_total += 1
            if failed:
                self.llm_failed += 1
            self.llm_tokens += int(total_tokens or 0)
            if model:
                self.by_model[model] += 1
            bucket = self.by_workflow.setdefault(
                workflow, {"count": 0, "errors": 0, "tokens": 0, "latencies": []}
            )
            bucket["count"] += 1
            if failed:
                bucket["errors"] += 1
            bucket["tokens"] += int(total_tokens or 0)
            bucket["latencies"].append(duration_ms)
            if len(bucket["latencies"]) > _MAX_SAMPLES:
                bucket["latencies"].pop(0)

    def snapshot(self) -> Dict:
        with self._lock:
            return {
                "service": "nexora-ai-service",
                "http": {
                    "total_requests": self.http_total,
                    "total_errors": self.http_errors,
                    "latency": _summarize(self.http_latencies),
                },
                "stt": {
                    "total_chunks": self.stt_total,
                    "failed_chunks": self.stt_failed,
                    "latency": _summarize(self.stt_latencies),
                },
                "llm": {
                    "total_calls": self.llm_total,
                    "failed_calls": self.llm_failed,
                    "total_tokens": self.llm_tokens,
                    "by_model": dict(self.by_model),
                    "workflows": {
                        wf: {
                            "count": data["count"],
                            "errors": data["errors"],
                            "tokens": data["tokens"],
                            "latency": _summarize(data["latencies"]),
                        }
                        for wf, data in self.by_workflow.items()
                    },
                },
            }


metrics_registry = MetricsRegistry()
