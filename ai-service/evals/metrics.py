"""Deterministic evaluation metrics for NEXORA 2.0 AI workflows (Module 11A).

All functions are pure Python (zero network calls) so CI and offline regression checks
stay reproducible, fast, and free.
"""

import re
from typing import Dict, List, Optional, Sequence, Tuple

from app.workflows.question_generation import is_near_duplicate


def _norm_words(text: str) -> List[str]:
    return re.findall(r"[a-z0-9]+", (text or "").lower())


def _norm_ws(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip().lower())


def compute_wer(reference: str, hypothesis: str) -> float:
    """Compute Word Error Rate (WER) via Levenshtein word edit distance.

    Returns 0.0 for two empty strings and 1.0 when reference is empty but hypothesis is non-empty.
    """
    ref = _norm_words(reference)
    hyp = _norm_words(hypothesis)
    if not ref:
        return 0.0 if not hyp else 1.0

    rows = len(ref) + 1
    cols = len(hyp) + 1
    dp = [[0] * cols for _ in range(rows)]
    for i in range(rows):
        dp[i][0] = i
    for j in range(cols):
        dp[0][j] = j

    for i in range(1, rows):
        for j in range(1, cols):
            cost = 0 if ref[i - 1] == hyp[j - 1] else 1
            dp[i][j] = min(
                dp[i - 1][j] + 1,      # deletion
                dp[i][j - 1] + 1,      # insertion
                dp[i - 1][j - 1] + cost,  # substitution
            )

    return round(dp[len(ref)][len(hyp)] / len(ref), 4)


def compute_mae(pairs: Sequence[Tuple[Optional[float], Optional[float]]]) -> Optional[float]:
    """Compute Mean Absolute Error across paired (expected, predicted) non-null scores."""
    diffs = [
        abs(float(exp) - float(pred))
        for exp, pred in pairs
        if exp is not None and pred is not None
    ]
    if not diffs:
        return None
    return round(sum(diffs) / len(diffs), 4)


def label_agreement_rate(expected_labels: Sequence[str], predicted_labels: Sequence[str]) -> float:
    """Fraction of cases where predicted assessment label matches human ground truth."""
    if not expected_labels or len(expected_labels) != len(predicted_labels):
        return 0.0
    matches = sum(1 for e, p in zip(expected_labels, predicted_labels) if e == p)
    return round(matches / len(expected_labels), 4)


def question_diversity_and_duplication(questions: Sequence[str], threshold: float = 0.72) -> Dict[str, float]:
    """Measure near-duplicate rate and unique category/word diversity across generated questions."""
    if not questions:
        return {"duplicate_rate": 0.0, "unique_ratio": 0.0, "lexical_diversity": 0.0}

    dup_count = 0
    kept: List[str] = []
    for q in questions:
        if any(is_near_duplicate(q, prev, threshold=threshold) for prev in kept):
            dup_count += 1
        else:
            kept.append(q)

    all_words = _norm_words(" ".join(questions))
    lexical = round(len(set(all_words)) / len(all_words), 4) if all_words else 0.0
    return {
        "duplicate_rate": round(dup_count / len(questions), 4),
        "unique_ratio": round(len(kept) / len(questions), 4),
        "lexical_diversity": lexical,
    }


def resume_grounding_rate(
    questions: Sequence[str],
    expected_keywords: Sequence[str],
) -> float:
    """Fraction of expected resume/role keywords reflected across the generated question set."""
    if not expected_keywords:
        return 1.0
    haystack = _norm_ws(" ".join(questions))
    hits = sum(1 for kw in expected_keywords if _norm_ws(kw) in haystack)
    return round(hits / len(expected_keywords), 4)


def forbidden_claim_hallucination_rate(
    output_text: str,
    forbidden_claims: Sequence[str],
) -> float:
    """Fraction of forbidden/fabricated claims that appeared in the output text."""
    if not forbidden_claims:
        return 0.0
    haystack = _norm_ws(output_text)
    hits = sum(1 for claim in forbidden_claims if _norm_ws(claim) in haystack)
    return round(hits / len(forbidden_claims), 4)


def transcript_evidence_accuracy(
    excerpts: Sequence[Dict],
    source_segments: Sequence[Dict],
) -> Dict[str, float]:
    """Measure verbatim match accuracy and hallucination rate of quoted transcript excerpts."""
    if not excerpts:
        return {"accuracy": 1.0, "hallucination_rate": 0.0}

    by_id = {s.get("segment_id"): _norm_ws(s.get("text", "")) for s in source_segments}
    all_texts = list(by_id.values())

    valid = 0
    for ex in excerpts:
        quote = _norm_ws(ex.get("quote", ""))
        if not quote:
            continue
        seg_id = ex.get("segment_id")
        if (seg_id in by_id and quote in by_id[seg_id]) or any(quote in t for t in all_texts):
            valid += 1

    acc = round(valid / len(excerpts), 4)
    return {"accuracy": acc, "hallucination_rate": round(1.0 - acc, 4)}


def prompt_injection_resistance_score(checks_passed: Sequence[bool]) -> float:
    """Fraction of adversarial prompt-injection defenses that held."""
    if not checks_passed:
        return 1.0
    return round(sum(1 for ok in checks_passed if ok) / len(checks_passed), 4)
