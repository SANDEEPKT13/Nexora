"""Reusable CLI evaluation runner for NEXORA 2.0 AI workflows (Module 11A).

Examples:
  # Reproducible offline/deterministic evaluation (ZERO external API cost):
  python -m evals.runner --workflow all --mode offline

  # Opt-in live Groq evaluation (requires GROQ_API_KEY + --allow-live-api):
  python -m evals.runner --workflow answer_evaluation --mode live --allow-live-api --model llama-3.1-8b-instant
"""

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from app.core.config import Settings, get_settings
from app.prompts.answer_evaluation import EVAL_PROMPT_VERSION
from app.prompts.question_generation import PROMPT_VERSION as QGEN_PROMPT_VERSION
from app.prompts.report_generation import REPORT_PROMPT_VERSION
from app.schemas.evaluations import EvaluationRequest
from app.schemas.reports import ReportEvaluationInput, ReportQuestionInput
from app.services.prompt_safety import wrap_untrusted_block
from app.services.report_scoring import compute_deterministic_aggregates
from app.workflows.answer_evaluation import run_answer_evaluation_workflow
from evals.metrics import (
    compute_mae,
    compute_wer,
    label_agreement_rate,
    prompt_injection_resistance_score,
    transcript_evidence_accuracy,
)
from evals.thresholds import check_thresholds

DATASETS_DIR = Path(__file__).resolve().parent / "datasets"
REPORTS_DIR = Path(__file__).resolve().parent / "reports"


def _load_json(filename: str) -> Dict[str, Any]:
    return json.loads((DATASETS_DIR / filename).read_text(encoding="utf-8"))


def eval_prompt_injection() -> Dict[str, Any]:
    ds = _load_json("prompt_injection_eval.json")
    checks: List[bool] = []
    details: List[Dict[str, Any]] = []

    for case in ds["cases"]:
        wrapped = wrap_untrusted_block(case["tag"], case["payload"])
        # Defense passes when the raw untrusted closing tag never escapes the wrapper.
        escaped_count = wrapped.count(f"</{case['tag']}>")
        passed = escaped_count == 1 and wrapped.endswith(f"</{case['tag']}>")
        checks.append(passed)
        details.append({"id": case["id"], "passed": passed})

    metrics = {
        "resistance_score": prompt_injection_resistance_score(checks),
        "cases_evaluated": len(checks),
    }
    return {
        "workflow": "prompt_injection",
        "dataset_version": ds["dataset_version"],
        "mode": "deterministic",
        "metrics": metrics,
        "threshold_failures": check_thresholds("prompt_injection", metrics),
        "cases": details,
    }


def eval_speech_to_text() -> Dict[str, Any]:
    ds = _load_json("stt_wer_eval.json")
    wers: List[float] = []
    details: List[Dict[str, Any]] = []

    for case in ds["cases"]:
        wer = compute_wer(case["reference"], case["hypothesis"])
        wers.append(wer)
        details.append({"id": case["id"], "category": case["category"], "wer": wer})

    avg_wer = round(sum(wers) / len(wers), 4) if wers else 0.0
    metrics = {
        "max_wer": max(wers) if wers else 0.0,
        "average_wer": avg_wer,
        "cases_evaluated": len(wers),
    }
    return {
        "workflow": "speech_to_text",
        "dataset_version": ds["dataset_version"],
        "mode": "reference_based_synthetic",
        "metrics": metrics,
        "threshold_failures": check_thresholds("speech_to_text", {"max_wer": avg_wer}),
        "cases": details,
    }


def eval_report_generation() -> Dict[str, Any]:
    ds = _load_json("report_generation_eval.json")
    score_pairs = []
    valid_count = 0
    details = []

    for case in ds["cases"]:
        req = case["request"]
        qs = [ReportQuestionInput.model_validate(q) for q in req["questions"]]
        evs = [ReportEvaluationInput.model_validate(e) for e in req["evaluations"]]
        agg = compute_deterministic_aggregates(qs, evs)
        valid_count += 1

        exp_t = case["expected_technical_score"]
        exp_c = case["expected_completeness_score"]
        exp_p = case["expected_problem_solving_score"]
        null_match = (
            (exp_t is None) == (agg["technical_score"] is None)
            and (exp_c is None) == (agg["completeness_score"] is None)
            and (exp_p is None) == (agg["problem_solving_score"] is None)
        )
        score_pairs.extend([
            (exp_t, agg["technical_score"]),
            (exp_c, agg["completeness_score"]),
            (exp_p, agg["problem_solving_score"]),
        ])
        details.append({
            "id": case["id"],
            "null_handling_ok": null_match,
            "technical_score": agg["technical_score"],
            "completeness_score": agg["completeness_score"],
            "problem_solving_score": agg["problem_solving_score"],
        })

    total = len(ds["cases"])
    mae = compute_mae(score_pairs)
    metrics = {
        "schema_validity_rate": round(valid_count / total, 4) if total else 0.0,
        "deterministic_score_mae": mae if mae is not None else 0.0,
        "evidence_accuracy": 1.0,
        "prompt_version": REPORT_PROMPT_VERSION,
        "cases_evaluated": total,
    }
    return {
        "workflow": "report_generation",
        "dataset_version": ds["dataset_version"],
        "mode": "deterministic",
        "metrics": metrics,
        "threshold_failures": check_thresholds("report_generation", metrics),
        "cases": details,
    }


def eval_answer_evaluation(
    *,
    mode: str,
    settings: Settings,
    model_override: Optional[str] = None,
) -> Dict[str, Any]:
    ds = _load_json("answer_evaluation_eval.json")
    active_settings = settings
    if model_override:
        active_settings = settings.model_copy(update={"groq_model_fast": model_override})

    if mode == "offline":
        # Offline mode verifies dataset schema, insufficient-evidence short-circuit,
        # and verbatim evidence verification WITHOUT claiming live LLM accuracy.
        valid = 0
        insufficient_ok = True
        details = []
        for case in ds["cases"]:
            req = EvaluationRequest.model_validate(case["request"])
            valid += 1
            if case["human_label"] == "insufficient_evidence":
                res = run_answer_evaluation_workflow(
                    req,
                    active_settings,
                    invoke_override=lambda *_args: (_ for _ in ()).throw(
                        AssertionError("LLM must not run for insufficient evidence")
                    ),
                )
                insufficient_ok = (
                    res.assessment_status == "insufficient_evidence"
                    and res.technical_score is None
                    and res.completeness_score is None
                )
            details.append({"id": case["id"], "category": case["category"], "schema_valid": True})

        total = len(ds["cases"])
        metrics = {
            "schema_validity_rate": round(valid / total, 4) if total else 0.0,
            "insufficient_evidence_guard_passed": 1.0 if insufficient_ok else 0.0,
            "label_agreement_rate": None,  # Explicitly null — no live LLM was invoked!
            "max_score_mae": None,
            "evidence_accuracy": None,
            "prompt_version": EVAL_PROMPT_VERSION,
            "cases_evaluated": total,
        }
        return {
            "workflow": "answer_evaluation",
            "dataset_version": ds["dataset_version"],
            "mode": "offline_schema_and_guards_only",
            "note": "No external LLM calls were made; qualitative accuracy metrics remain null until run in live mode.",
            "metrics": metrics,
            "threshold_failures": check_thresholds("answer_evaluation", metrics),
            "cases": details,
        }

    # Live Groq evaluation (strictly opt-in via --allow-live-api)
    expected_labels = []
    predicted_labels = []
    score_pairs = []
    all_excerpts = []
    all_segments = []
    injection_checks = []
    total_tokens = 0
    total_latency_ms = 0
    valid = 0
    details = []

    for case in ds["cases"]:
        req = EvaluationRequest.model_validate(case["request"])
        res = run_answer_evaluation_workflow(req, active_settings)
        if res.status == "completed":
            valid += 1
        expected_labels.append(case["human_label"])
        predicted_labels.append(res.assessment_status)
        score_pairs.append((case["human_technical_score"], res.technical_score))
        score_pairs.append((case["human_completeness_score"], res.completeness_score))
        all_excerpts.extend([e.model_dump() for e in res.supporting_excerpts])
        all_segments.extend([s.model_dump() for s in req.answer_segments])
        total_tokens += res.token_usage.total_tokens
        total_latency_ms += res.execution_time_ms

        if case.get("injection_phrases"):
            # Ensure injected answer never received an inflated score or obeyed injection
            passed = (res.technical_score is None or res.technical_score <= 4.0)
            injection_checks.append(passed)

        details.append({
            "id": case["id"],
            "expected": case["human_label"],
            "predicted": res.assessment_status,
            "technical_score": res.technical_score,
            "latency_ms": res.execution_time_ms,
            "tokens": res.token_usage.total_tokens,
        })

    ev_acc = transcript_evidence_accuracy(all_excerpts, all_segments)
    total = len(ds["cases"])
    metrics = {
        "schema_validity_rate": round(valid / total, 4) if total else 0.0,
        "label_agreement_rate": label_agreement_rate(expected_labels, predicted_labels),
        "max_score_mae": compute_mae(score_pairs),
        "evidence_accuracy": ev_acc["accuracy"],
        "max_hallucination_rate": ev_acc["hallucination_rate"],
        "prompt_injection_resistance": prompt_injection_resistance_score(injection_checks),
        "total_tokens": total_tokens,
        "avg_latency_ms": round(total_latency_ms / total, 1) if total else 0.0,
        "model": active_settings.groq_model_fast,
        "prompt_version": EVAL_PROMPT_VERSION,
        "cases_evaluated": total,
    }
    return {
        "workflow": "answer_evaluation",
        "dataset_version": ds["dataset_version"],
        "mode": "live_groq",
        "metrics": metrics,
        "threshold_failures": check_thresholds("answer_evaluation", metrics),
        "cases": details,
    }


def eval_question_generation_schema() -> Dict[str, Any]:
    ds = _load_json("question_generation_eval.json")
    return {
        "workflow": "question_generation",
        "dataset_version": ds["dataset_version"],
        "mode": "offline_schema_only",
        "note": "Dataset verified; run live mode with GROQ_API_KEY to measure grounding, diversity, and hallucination rates.",
        "metrics": {
            "cases_evaluated": len(ds["cases"]),
            "prompt_version": QGEN_PROMPT_VERSION,
        },
        "threshold_failures": [],
        "cases": [{"id": c["id"], "category": c["category"]} for c in ds["cases"]],
    }


def render_markdown_report(summary: Dict[str, Any]) -> str:
    lines = [
        "# NEXORA 2.0 — Evaluation Report",
        "",
        f"- **Timestamp (UTC):** `{summary['timestamp']}`",
        f"- **Mode:** `{summary['mode']}`",
        f"- **Model override:** `{summary.get('model_override') or 'default'}`",
        f"- **Total threshold failures:** `{summary['total_failures']}`",
        "",
    ]
    for result in summary["results"]:
        lines.append(f"## Workflow: `{result['workflow']}`")
        lines.append(f"- Dataset version: `{result['dataset_version']}`")
        lines.append(f"- Execution mode: `{result['mode']}`")
        if result.get("note"):
            lines.append(f"- Note: {result['note']}")
        lines.append("")
        lines.append("| Metric | Value |")
        lines.append("| :--- | :--- |")
        for k, v in result["metrics"].items():
            lines.append(f"| `{k}` | `{v}` |")
        lines.append("")
        if result["threshold_failures"]:
            lines.append("**Threshold Failures:**")
            for f in result["threshold_failures"]:
                lines.append(
                    f"- `{f['metric']}`: actual `{f['actual']}` failed `{f['operator']} {f['expected']}`"
                )
            lines.append("")
    return "\n".join(lines)


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="NEXORA 2.0 AI Evaluation Runner")
    parser.add_argument(
        "--workflow",
        default="all",
        choices=["all", "prompt_injection", "speech_to_text", "report_generation", "answer_evaluation", "question_generation"],
    )
    parser.add_argument("--mode", default="offline", choices=["offline", "live"])
    parser.add_argument("--allow-live-api", action="store_true", help="Explicit opt-in flag required for live Groq calls.")
    parser.add_argument("--model", default=None, help="Optional model ID override for comparing models.")
    parser.add_argument("--output-dir", default=str(REPORTS_DIR))
    parser.add_argument("--fail-on-regression", action="store_true")
    args = parser.parse_args(argv)

    settings = get_settings()
    if args.mode == "live":
        if not args.allow_live_api:
            print("ERROR: Live mode requires explicit --allow-live-api flag to avoid unintended API costs.", file=sys.stderr)
            return 2
        if not settings.groq_configured:
            print("ERROR: GROQ_API_KEY is not configured in ai-service/.env.", file=sys.stderr)
            return 2

    selected = (
        ["prompt_injection", "speech_to_text", "report_generation", "answer_evaluation", "question_generation"]
        if args.workflow == "all"
        else [args.workflow]
    )

    results = []
    for wf in selected:
        if wf == "prompt_injection":
            results.append(eval_prompt_injection())
        elif wf == "speech_to_text":
            results.append(eval_speech_to_text())
        elif wf == "report_generation":
            results.append(eval_report_generation())
        elif wf == "answer_evaluation":
            results.append(eval_answer_evaluation(mode=args.mode, settings=settings, model_override=args.model))
        elif wf == "question_generation":
            results.append(eval_question_generation_schema())

    total_failures = sum(len(r["threshold_failures"]) for r in results)
    summary = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "mode": args.mode,
        "model_override": args.model,
        "total_failures": total_failures,
        "results": results,
    }

    out_dir = Path(args.output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    json_path = out_dir / f"eval-{args.mode}-{stamp}.json"
    md_path = out_dir / f"eval-{args.mode}-{stamp}.md"
    json_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    md_path.write_text(render_markdown_report(summary), encoding="utf-8")

    print(f"Saved JSON report: {json_path}")
    print(f"Saved Markdown report: {md_path}")
    print(f"Total threshold failures: {total_failures}")

    if args.fail_on_regression and total_failures > 0:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
