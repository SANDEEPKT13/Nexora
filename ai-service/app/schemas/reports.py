"""Strict Pydantic schemas for Module 10 post-interview performance reports.

Invariants:
- All aggregate scores (`technical_score`, `completeness_score`, `problem_solving_score`,
  and skill breakdown scores) are computed DETERMINISTICALLY in Python — never invented by the LLM.
- Scores are `None` whenever evidence is insufficient.
- Unanswered or skipped questions are NEVER penalized as incorrect.
"""

from datetime import datetime, timezone
from typing import List, Literal, Optional

from pydantic import BaseModel, Field

AssessmentStatus = Literal[
    "correct",
    "partially_correct",
    "incorrect",
    "insufficient_evidence",
]


class ReportQuestionInput(BaseModel):
    question_id: str = Field(..., min_length=1, max_length=120)
    question_text: str = Field(..., min_length=1, max_length=1000)
    category: str = Field(default="technical", max_length=60)
    difficulty: Literal["easy", "medium", "hard"] = "medium"
    status: Literal["pending", "asked", "skipped"] = "pending"
    evaluation_rubric: str = Field(default="", max_length=1200)


class ReportEvaluationInput(BaseModel):
    evaluation_id: str = Field(..., min_length=1, max_length=120)
    question_id: str = Field(..., min_length=1, max_length=120)
    assessment_status: Optional[AssessmentStatus] = None
    technical_score: Optional[float] = Field(default=None, ge=0.0, le=10.0)
    completeness_score: Optional[float] = Field(default=None, ge=0.0, le=10.0)
    # Optional interviewer overrides take precedence in deterministic aggregation.
    override_status: Optional[AssessmentStatus] = None
    override_technical_score: Optional[float] = Field(default=None, ge=0.0, le=10.0)
    override_completeness_score: Optional[float] = Field(default=None, ge=0.0, le=10.0)
    correct_concepts: List[str] = Field(default_factory=list)
    missing_concepts: List[str] = Field(default_factory=list)
    misconceptions: List[str] = Field(default_factory=list)
    answer_summary: str = Field(default="", max_length=800)
    interviewer_feedback: str = Field(default="", max_length=800)
    interviewer_notes: str = Field(default="", max_length=2000)
    supporting_segment_ids: List[str] = Field(default_factory=list)


class ReportTranscriptInput(BaseModel):
    segment_id: str = Field(..., min_length=1, max_length=120)
    speaker_role: Literal["interviewer", "candidate"]
    text: str = Field(default="", max_length=10000)
    start_ms: int = Field(default=0, ge=0)


class ReportGenerationRequest(BaseModel):
    room_id: str = Field(..., min_length=1, max_length=120)
    report_version: int = Field(default=1, ge=1)
    interview_title: str = Field(default="Interview", max_length=200)
    job_role: str = Field(default="", max_length=200)
    experience_level: str = Field(default="", max_length=120)
    skills: List[str] = Field(default_factory=list, max_length=40)
    candidate_summary: str = Field(default="", max_length=2500)
    duration_seconds: int = Field(default=0, ge=0)
    started_at: Optional[str] = None
    ended_at: Optional[str] = None
    questions: List[ReportQuestionInput] = Field(default_factory=list, max_length=50)
    evaluations: List[ReportEvaluationInput] = Field(default_factory=list, max_length=100)
    transcript_segments: List[ReportTranscriptInput] = Field(default_factory=list, max_length=400)
    interviewer_notes: str = Field(default="", max_length=4000)


class QuestionCoverageStats(BaseModel):
    total_questions: int = 0
    asked_count: int = 0
    skipped_count: int = 0
    unanswered_count: int = 0
    evaluated_count: int = 0
    valid_scored_count: int = 0
    insufficient_evidence_count: int = 0
    coverage_ratio: float = 0.0


class SkillPerformanceItem(BaseModel):
    category: str
    question_count: int
    scored_count: int
    average_technical_score: Optional[float] = None
    average_completeness_score: Optional[float] = None
    strengths_hint: List[str] = Field(default_factory=list)
    gaps_hint: List[str] = Field(default_factory=list)


class QuestionBreakdownItem(BaseModel):
    question_id: str
    question_text: str
    category: str
    difficulty: str
    question_status: str
    included_in_score: bool = False
    weight: float = 1.0
    assessment_status: Optional[str] = None
    technical_score: Optional[float] = None
    completeness_score: Optional[float] = None
    override_applied: bool = False
    answer_summary: str = ""
    interviewer_feedback: str = ""
    interviewer_notes: str = ""
    correct_concepts: List[str] = Field(default_factory=list)
    missing_concepts: List[str] = Field(default_factory=list)
    misconceptions: List[str] = Field(default_factory=list)


class LearningRecommendation(BaseModel):
    topic: str = Field(..., min_length=2, max_length=160)
    rationale: str = Field(..., min_length=3, max_length=400)
    suggested_action: str = Field(..., min_length=5, max_length=400)
    priority: Literal["high", "medium", "low"] = "medium"


class TranscriptEvidenceRef(BaseModel):
    segment_id: str = Field(..., min_length=1, max_length=120)
    quote: str = Field(..., min_length=1, max_length=600)
    start_ms: int = Field(default=0, ge=0)


# --- Internal LangGraph node structured output schemas ---

class TechnicalAnalysisDraft(BaseModel):
    technical_observations: str = Field(..., min_length=5, max_length=900)
    supporting_references: List[TranscriptEvidenceRef] = Field(default_factory=list, max_length=6)
    limitations: List[str] = Field(default_factory=list, max_length=5)


class ProblemSolvingDraft(BaseModel):
    problem_solving_assessment: str = Field(..., min_length=5, max_length=900)
    conceptual_understanding: str = Field(..., min_length=5, max_length=700)
    limitations: List[str] = Field(default_factory=list, max_length=5)


class StrengthsGapsDraft(BaseModel):
    strengths: List[str] = Field(default_factory=list, max_length=8)
    misconceptions: List[str] = Field(default_factory=list, max_length=8)
    areas_for_improvement: List[str] = Field(default_factory=list, max_length=8)


class RecommendationsDraft(BaseModel):
    learning_recommendations: List[LearningRecommendation] = Field(default_factory=list, max_length=6)


class ExecutiveSummaryDraft(BaseModel):
    candidate_profile_summary: str = Field(..., min_length=5, max_length=600)
    executive_summary: str = Field(..., min_length=10, max_length=1200)


class TokenUsage(BaseModel):
    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0


class InterviewReportResponse(BaseModel):
    status: Literal["completed", "failed"] = "completed"
    report_id: str
    report_version: int = 1
    interview_title: str = ""
    job_role: str = ""
    duration_seconds: int = 0
    candidate_profile_summary: str = ""
    overall_summary: str = ""
    technical_analysis: str = ""
    problem_solving_assessment: Optional[str] = None
    conceptual_understanding: str = ""
    question_coverage: QuestionCoverageStats = Field(default_factory=QuestionCoverageStats)
    # Deterministic Python-computed scores (nullable when evidence is insufficient)
    technical_score: Optional[float] = None
    completeness_score: Optional[float] = None
    problem_solving_score: Optional[float] = None
    scoring_methodology: str = ""
    skill_breakdown: List[SkillPerformanceItem] = Field(default_factory=list)
    question_breakdown: List[QuestionBreakdownItem] = Field(default_factory=list)
    strengths: List[str] = Field(default_factory=list)
    misconceptions: List[str] = Field(default_factory=list)
    areas_for_improvement: List[str] = Field(default_factory=list)
    learning_recommendations: List[LearningRecommendation] = Field(default_factory=list)
    supporting_references: List[TranscriptEvidenceRef] = Field(default_factory=list)
    limitations: List[str] = Field(default_factory=list)
    interviewer_notes: str = ""
    generated_at: str = Field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat()
    )
    model_used: str = ""
    prompt_version: str = ""
    execution_time_ms: int = 0
    token_usage: TokenUsage = Field(default_factory=TokenUsage)
    attempts: int = 0
    warnings: List[str] = Field(default_factory=list)
    error_code: Optional[str] = None
    error_message: Optional[str] = None
