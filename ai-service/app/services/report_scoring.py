"""Deterministic Python scoring & question-coverage aggregation for Module 10 reports.

Why deterministic Python instead of an LLM?
- Reproducibility: identical inputs always produce identical numerical scores.
- Fairness: unanswered, skipped, and `insufficient_evidence` questions are strictly
  excluded from score denominators (never penalized as 0).
- Precedence: explicit interviewer score overrides supersede AI scores while flagging
  `override_applied=True`.

Difficulty weights:
- easy:   1.00
- medium: 1.25
- hard:   1.50
"""

from collections import defaultdict
from typing import Dict, List, Optional, Tuple

from app.schemas.reports import (
    QuestionBreakdownItem,
    QuestionCoverageStats,
    ReportEvaluationInput,
    ReportQuestionInput,
    SkillPerformanceItem,
)

DIFFICULTY_WEIGHTS: Dict[str, float] = {
    "easy": 1.0,
    "medium": 1.25,
    "hard": 1.5,
}

SCORING_METHODOLOGY = (
    "Aggregate scores are computed deterministically using difficulty-weighted averages "
    "(easy=1.0, medium=1.25, hard=1.5). Skipped, unanswered, and insufficient_evidence "
    "questions are excluded from denominators (never counted as 0). Explicit interviewer "
    "score overrides take precedence over AI scores when present. Problem-solving score "
    "aggregates evaluated 'problem-solving' questions (or returns null when none exist). "
    "All scores are advisory and require human review."
)


def _weighted_avg(pairs: List[Tuple[float, float]]) -> Optional[float]:
    total_w = sum(w for _score, w in pairs)
    if total_w <= 0:
        return None
    return round(sum(score * w for score, w in pairs) / total_w, 1)


def compute_deterministic_aggregates(
    questions: List[ReportQuestionInput],
    evaluations: List[ReportEvaluationInput],
) -> Dict:
    """Calculate coverage statistics, question breakdown, skill breakdown, and aggregate scores."""
    # Use latest evaluation entry per question ID.
    eval_by_q: Dict[str, ReportEvaluationInput] = {}
    for ev in evaluations:
        eval_by_q[ev.question_id] = ev

    breakdown: List[QuestionBreakdownItem] = []
    tech_pairs: List[Tuple[float, float]] = []
    comp_pairs: List[Tuple[float, float]] = []
    ps_pairs: List[Tuple[float, float]] = []

    by_category: Dict[str, Dict] = defaultdict(
        lambda: {
            "question_count": 0,
            "tech_pairs": [],
            "comp_pairs": [],
            "strengths": [],
            "gaps": [],
        }
    )

    asked_count = 0
    skipped_count = 0
    unanswered_count = 0
    evaluated_count = 0
    valid_scored_count = 0
    insufficient_count = 0

    for q in questions:
        ev = eval_by_q.get(q.question_id)
        weight = DIFFICULTY_WEIGHTS.get(q.difficulty, 1.0)
        cat_bucket = by_category[q.category]
        cat_bucket["question_count"] += 1

        if q.status == "skipped":
            skipped_count += 1
        elif q.status == "asked" or ev is not None:
            asked_count += 1
        else:
            unanswered_count += 1

        effective_status: Optional[str] = None
        effective_tech: Optional[float] = None
        effective_comp: Optional[float] = None
        override_applied = False
        included = False

        if ev is not None:
            evaluated_count += 1
            effective_status = ev.override_status or ev.assessment_status
            if (
                ev.override_status is not None
                or ev.override_technical_score is not None
                or ev.override_completeness_score is not None
            ):
                override_applied = True

            # Determine effective scores (interviewer override wins if set).
            raw_tech = (
                ev.override_technical_score
                if ev.override_technical_score is not None
                else ev.technical_score
            )
            raw_comp = (
                ev.override_completeness_score
                if ev.override_completeness_score is not None
                else ev.completeness_score
            )

            if effective_status == "insufficient_evidence" or q.status == "skipped":
                insufficient_count += 1
                effective_tech = None
                effective_comp = None
            else:
                effective_tech = round(float(raw_tech), 1) if raw_tech is not None else None
                effective_comp = round(float(raw_comp), 1) if raw_comp is not None else None

                if effective_tech is not None or effective_comp is not None:
                    included = True
                    valid_scored_count += 1
                    if effective_tech is not None:
                        tech_pairs.append((effective_tech, weight))
                        cat_bucket["tech_pairs"].append((effective_tech, weight))
                        if q.category == "problem-solving":
                            ps_pairs.append((effective_tech, weight))
                    if effective_comp is not None:
                        comp_pairs.append((effective_comp, weight))
                        cat_bucket["comp_pairs"].append((effective_comp, weight))

            cat_bucket["strengths"].extend(ev.correct_concepts[:2])
            cat_bucket["gaps"].extend(ev.missing_concepts[:2])

        breakdown.append(
            QuestionBreakdownItem(
                question_id=q.question_id,
                question_text=q.question_text,
                category=q.category,
                difficulty=q.difficulty,
                question_status=q.status,
                included_in_score=included,
                weight=weight,
                assessment_status=effective_status,
                technical_score=effective_tech,
                completeness_score=effective_comp,
                override_applied=override_applied,
                answer_summary=ev.answer_summary if ev else "",
                interviewer_feedback=ev.interviewer_feedback if ev else "",
                interviewer_notes=ev.interviewer_notes if ev else "",
                correct_concepts=ev.correct_concepts if ev else [],
                missing_concepts=ev.missing_concepts if ev else [],
                misconceptions=ev.misconceptions if ev else [],
            )
        )

    skill_breakdown: List[SkillPerformanceItem] = []
    for category, bucket in sorted(by_category.items()):
        skill_breakdown.append(
            SkillPerformanceItem(
                category=category,
                question_count=bucket["question_count"],
                scored_count=len(bucket["tech_pairs"]) or len(bucket["comp_pairs"]),
                average_technical_score=_weighted_avg(bucket["tech_pairs"]),
                average_completeness_score=_weighted_avg(bucket["comp_pairs"]),
                strengths_hint=list(dict.fromkeys(bucket["strengths"]))[:3],
                gaps_hint=list(dict.fromkeys(bucket["gaps"]))[:3],
            )
        )

    total_questions = len(questions)
    coverage_ratio = round((asked_count / total_questions), 2) if total_questions > 0 else 0.0

    coverage = QuestionCoverageStats(
        total_questions=total_questions,
        asked_count=asked_count,
        skipped_count=skipped_count,
        unanswered_count=unanswered_count,
        evaluated_count=evaluated_count,
        valid_scored_count=valid_scored_count,
        insufficient_evidence_count=insufficient_count,
        coverage_ratio=coverage_ratio,
    )

    return {
        "coverage": coverage,
        "technical_score": _weighted_avg(tech_pairs),
        "completeness_score": _weighted_avg(comp_pairs),
        "problem_solving_score": _weighted_avg(ps_pairs),
        "skill_breakdown": skill_breakdown,
        "question_breakdown": breakdown,
        "scoring_methodology": SCORING_METHODOLOGY,
    }
