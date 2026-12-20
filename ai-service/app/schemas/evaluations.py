"""Strict Pydantic schemas for Module 9 live answer evaluation & follow-ups.

Design invariants:
- Assessment status explicitly distinguishes `insufficient_evidence` from `incorrect`.
- `technical_score` and `completeness_score` MUST be `None` when evidence is insufficient.
- Python 3.9 compatible typing (`Optional`, `List`, `Literal`).
"""

from typing import List, Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator

AssessmentStatus = Literal[
    "correct",
    "partially_correct",
    "incorrect",
    "insufficient_evidence",
]


class TranscriptSegmentInput(BaseModel):
    segment_id: str = Field(..., min_length=1, max_length=120)
    speaker_role: Literal["interviewer", "candidate"]
    text: str = Field(default="", max_length=10000)
    start_ms: int = Field(default=0, ge=0)
    end_ms: int = Field(default=0, ge=0)
    status: Literal["completed", "silence", "failed"] = "completed"


class QuestionContext(BaseModel):
    question_id: str = Field(..., min_length=1, max_length=120)
    question_text: str = Field(..., min_length=3, max_length=1000)
    category: str = Field(default="technical", max_length=60)
    difficulty: str = Field(default="medium", max_length=30)
    expected_answer_points: List[str] = Field(default_factory=list, max_length=15)
    evaluation_rubric: str = Field(default="", max_length=1200)
    rubric_version: str = Field(default="rubric-v1", max_length=60)


class EvaluationRequest(BaseModel):
    room_id: str = Field(..., min_length=1, max_length=120)
    question: QuestionContext
    # Candidate answer window (selected manually or grouped turn-based)
    answer_segments: List[TranscriptSegmentInput] = Field(default_factory=list, max_length=60)
    # Compact recent conversation context (optional, capped in workflow)
    recent_context_segments: List[TranscriptSegmentInput] = Field(default_factory=list, max_length=30)
    # Compact rolling summary of prior evaluated turns for longer interviews
    prior_interview_summary: str = Field(default="", max_length=2500)
    job_role: str = Field(default="", max_length=200)
    trigger_mode: Literal["manual", "auto"] = "manual"
    min_answer_words: Optional[int] = Field(default=None, ge=2, le=50)


class TranscriptExcerpt(BaseModel):
    segment_id: str = Field(..., min_length=1, max_length=120)
    quote: str = Field(..., min_length=1, max_length=600)
    start_ms: int = Field(default=0, ge=0)


class FollowUpSuggestion(BaseModel):
    text: str = Field(..., min_length=5, max_length=500)
    rationale: str = Field(..., min_length=3, max_length=300)
    focus: Literal["probe", "clarify", "deepen"] = "probe"


class RubricEvaluationDraft(BaseModel):
    """Structured LLM output from the technical correctness evaluation node."""

    answer_summary: str = Field(..., min_length=5, max_length=600)
    assessment_status: AssessmentStatus
    technical_score: Optional[float] = Field(default=None, ge=0.0, le=10.0)
    completeness_score: Optional[float] = Field(default=None, ge=0.0, le=10.0)
    correct_concepts: List[str] = Field(default_factory=list, max_length=10)
    missing_concepts: List[str] = Field(default_factory=list, max_length=10)
    misconceptions: List[str] = Field(default_factory=list, max_length=10)
    supporting_excerpts: List[TranscriptExcerpt] = Field(default_factory=list, max_length=8)
    interviewer_feedback: str = Field(..., min_length=5, max_length=700)
    limitations: List[str] = Field(default_factory=list, max_length=6)
    compact_turn_note: str = Field(default="", max_length=300)

    @field_validator("technical_score", "completeness_score")
    @classmethod
    def round_score(cls, value: Optional[float]) -> Optional[float]:
        if value is None:
            return None
        return round(float(value), 1)

    @model_validator(mode="after")
    def enforce_insufficient_evidence_nulls(self):
        if self.assessment_status == "insufficient_evidence":
            self.technical_score = None
            self.completeness_score = None
        return self


class FollowUpBatchDraft(BaseModel):
    """Structured LLM output from the follow-up generation node."""

    follow_up_questions: List[FollowUpSuggestion] = Field(..., min_length=2, max_length=3)


class TokenUsage(BaseModel):
    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0


class AnswerEvaluationResponse(BaseModel):
    status: Literal["completed", "failed"] = "completed"
    evaluation_id: str
    question_id: str
    relevant_segment_ids: List[str] = Field(default_factory=list)
    answer_summary: str = ""
    assessment_status: AssessmentStatus = "insufficient_evidence"
    technical_score: Optional[float] = None
    completeness_score: Optional[float] = None
    correct_concepts: List[str] = Field(default_factory=list)
    missing_concepts: List[str] = Field(default_factory=list)
    misconceptions: List[str] = Field(default_factory=list)
    supporting_excerpts: List[TranscriptExcerpt] = Field(default_factory=list)
    interviewer_feedback: str = ""
    follow_up_questions: List[FollowUpSuggestion] = Field(default_factory=list)
    limitations: List[str] = Field(default_factory=list)
    updated_interview_summary: str = ""
    model_used: str = ""
    prompt_version: str = ""
    rubric_version: str = ""
    execution_time_ms: int = 0
    token_usage: TokenUsage = Field(default_factory=TokenUsage)
    attempts: int = 0
    warnings: List[str] = Field(default_factory=list)
    error_code: Optional[str] = None
    error_message: Optional[str] = None
