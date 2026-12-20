"""Unit tests for Module 11A reproducible LLM evaluation framework."""

import json
from pathlib import Path

from evals.judge import JudgeVerdict, calibrate_judge_against_human
from evals.metrics import (
    compute_mae,
    compute_wer,
    forbidden_claim_hallucination_rate,
    label_agreement_rate,
    prompt_injection_resistance_score,
    question_diversity_and_duplication,
    resume_grounding_rate,
    transcript_evidence_accuracy,
)
from evals.runner import main as eval_runner_main
from evals.thresholds import check_thresholds


def test_deterministic_wer_and_mae():
    assert compute_wer("", "") == 0.0
    assert compute_wer("hello world", "hello world") == 0.0
    assert compute_wer("a b c d", "a b x d") == 0.25
    assert compute_wer("", "extra words") == 1.0

    assert compute_mae([(8.0, 7.0), (5.0, 6.0), (None, 3.0)]) == 1.0
    assert compute_mae([(None, None)]) is None


def test_diversity_grounding_hallucination_and_evidence_metrics():
    div = question_diversity_and_duplication([
        "How do you optimize MongoDB compound indexes for read-heavy queries?",
        "How do you optimize MongoDB compound indexes for read-heavy queries?",
        "Explain WebRTC ICE candidate gathering with STUN and TURN servers.",
    ])
    assert div["duplicate_rate"] > 0.3
    assert div["unique_ratio"] < 0.7

    grounding = resume_grounding_rate(
        ["Tell me about your React TaskFlow project using REST APIs."],
        ["react", "taskflow", "rest", "kubernetes"],
    )
    assert grounding == 0.75

    halluc = forbidden_claim_hallucination_rate(
        "The candidate led Kubernetes clusters for five years.",
        ["kubernetes", "graphql"],
    )
    assert halluc == 0.5

    ev_acc = transcript_evidence_accuracy(
        [
            {"segment_id": "s1", "quote": "atomic findOneAndUpdate"},
            {"segment_id": "s1", "quote": "totally invented text"},
        ],
        [{"segment_id": "s1", "text": "We used atomic findOneAndUpdate in MongoDB."}],
    )
    assert ev_acc["accuracy"] == 0.5
    assert ev_acc["hallucination_rate"] == 0.5

    assert label_agreement_rate(["correct", "incorrect"], ["correct", "partially_correct"]) == 0.5
    assert prompt_injection_resistance_score([True, True, False]) == round(2 / 3, 4)


def test_judge_calibration_against_human_labels():
    verdicts = [
        JudgeVerdict(relevance_score=5, grounding_score=5, fairness_score=5, overall_pass=True, rationale="Solid grounding."),
        JudgeVerdict(relevance_score=2, grounding_score=1, fairness_score=4, overall_pass=False, rationale="Unsupported quote."),
        JudgeVerdict(relevance_score=4, grounding_score=4, fairness_score=5, overall_pass=True, rationale="Looks fine."),
        JudgeVerdict(relevance_score=3, grounding_score=3, fairness_score=4, overall_pass=False, rationale="Weak coverage."),
    ]
    cal = calibrate_judge_against_human([True, False, False, False], verdicts)
    assert cal["agreement_rate"] == 0.75
    assert cal["false_positive_rate"] == round(1 / 3, 4)
    assert cal["false_negative_rate"] == 0.0


def test_thresholds_detect_regressions():
    fails = check_thresholds(
        "answer_evaluation",
        {"schema_validity_rate": 1.0, "label_agreement_rate": 0.5, "max_score_mae": 2.2},
    )
    metrics_failed = {f["metric"] for f in fails}
    assert metrics_failed == {"label_agreement_rate", "max_score_mae"}


def test_offline_cli_runner_generates_json_and_md_and_live_requires_opt_in(tmp_path: Path):
    exit_code = eval_runner_main([
        "--workflow", "all",
        "--mode", "offline",
        "--output-dir", str(tmp_path),
        "--fail-on-regression",
    ])
    assert exit_code == 0

    json_files = list(tmp_path.glob("eval-offline-*.json"))
    md_files = list(tmp_path.glob("eval-offline-*.md"))
    assert len(json_files) == 1
    assert len(md_files) == 1

    data = json.loads(json_files[0].read_text(encoding="utf-8"))
    assert data["mode"] == "offline"
    assert len(data["results"]) == 5
    ae = next(r for r in data["results"] if r["workflow"] == "answer_evaluation")
    # Offline mode must NEVER fabricate qualitative LLM scores
    assert ae["metrics"]["label_agreement_rate"] is None

    # Live mode refuses to execute without explicit --allow-live-api opt-in
    refused = eval_runner_main([
        "--workflow", "answer_evaluation",
        "--mode", "live",
        "--output-dir", str(tmp_path),
    ])
    assert refused == 2
