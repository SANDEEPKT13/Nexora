"""Pydantic schemas for LangGraph personalized interview question generation."""

from typing import List, Literal, Optional

from pydantic import BaseModel, Field

QuestionCategory = Literal[
    "technical",
    "project-based",
    "problem-solving",
    "behavioral",
]
QuestionDifficulty = Literal["easy", "medium", "hard"]
RequestedDifficulty = Literal["easy", "medium", "hard", "mixed"]


class CandidateProfileAnalysis(BaseModel):
    summary: str = Field(default="", max_length=1200)
    verified_skills: List[str] = Field(default_factory=list)
    verified_projects_and_experience: List[str] = Field(default_factory=list)
    seniority_signal: str = Field(default="", max_length=200)
    focus_areas: List[str] = Field(default_factory=list)


class JobRoleAnalysis(BaseModel):
    role_summary: str = Field(default="", max_length=1200)
    core_competencies: List[str] = Field(default_factory=list)
    priority_topics: List[str] = Field(default_factory=list)
    skill_gaps_to_probe: List[str] = Field(default_factory=list)


class GeneratedQuestionDraft(BaseModel):
    question_text: str = Field(min_length=12, max_length=600)
    category: QuestionCategory
    difficulty: QuestionDifficulty
    relevant_reference: str = Field(min_length=2, max_length=240)
    rationale: str = Field(min_length=8, max_length=500)
    expected_answer_points: List[str] = Field(min_length=2, max_length=6)
    evaluation_rubric: str = Field(min_length=10, max_length=600)
    follow_up_questions: List[str] = Field(min_length=1, max_length=3)


class QuestionBatchOutput(BaseModel):
    questions: List[GeneratedQuestionDraft] = Field(default_factory=list)


class InterviewQuestion(BaseModel):
    id: str = Field(min_length=3, max_length=64)
    question_text: str = Field(min_length=12, max_length=600)
    category: QuestionCategory
    difficulty: QuestionDifficulty
    relevant_reference: str = Field(min_length=2, max_length=240)
    rationale: str = Field(min_length=8, max_length=500)
    expected_answer_points: List[str] = Field(min_length=2, max_length=6)
    evaluation_rubric: str = Field(min_length=10, max_length=600)
    follow_up_questions: List[str] = Field(min_length=1, max_length=3)
    status: Literal["pending", "asked", "skipped"] = "pending"


class TokenUsage(BaseModel):
    input_tokens: int = Field(default=0, ge=0)
    output_tokens: int = Field(default=0, ge=0)
    total_tokens: int = Field(default=0, ge=0)


class QuestionGenerationRequest(BaseModel):
    room_id: Optional[str] = None
    job_role: str = Field(min_length=2, max_length=120)
    job_description: str = Field(default="", max_length=5000)
    experience_level: str = Field(default="", max_length=40)
    skills: List[str] = Field(default_factory=list, max_length=30)
    experience_summary: str = Field(default="", max_length=1500)
    resume_text: str = Field(default="", max_length=50000)
    difficulty: RequestedDifficulty = "mixed"
    requested_count: int = Field(default=12, ge=10, le=15)


class QuestionGenerationResponse(BaseModel):
    status: Literal["completed", "failed"]
    questions: List[InterviewQuestion] = Field(default_factory=list)
    candidate_analysis: Optional[CandidateProfileAnalysis] = None
    job_analysis: Optional[JobRoleAnalysis] = None
    model_used: str = ""
    prompt_version: str = ""
    execution_time_ms: int = Field(default=0, ge=0)
    token_usage: TokenUsage = Field(default_factory=TokenUsage)
    attempts: int = Field(default=0, ge=0)
    warnings: List[str] = Field(default_factory=list)
    error_code: Optional[str] = None
    error_message: Optional[str] = None
