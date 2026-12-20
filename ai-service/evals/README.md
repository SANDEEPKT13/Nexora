# NEXORA 2.0 — LLM Evaluation Framework (`ai-service/evals/`)

Reproducible evaluation harness separating synthetic datasets, deterministic metrics, opt-in LLM-as-a-judge rubrics, and CLI regression checks from application prompts.

## Structure

- `datasets/` — 100% synthetic/anonymized evaluation suites (`question_generation_eval.json`, `answer_evaluation_eval.json`, `followup_generation_eval.json`, `report_generation_eval.json`, `stt_wer_eval.json`, `prompt_injection_eval.json`).
- `metrics.py` — Pure deterministic metrics (`compute_wer`, `compute_mae`, `label_agreement_rate`, `question_diversity_and_duplication`, `resume_grounding_rate`, `forbidden_claim_hallucination_rate`, `transcript_evidence_accuracy`, `prompt_injection_resistance_score`).
- `judge.py` — Opt-in structured LLM-as-a-judge (`JudgeVerdict`) + `calibrate_judge_against_human()`.
- `thresholds.py` — Configurable regression thresholds per workflow.
- `runner.py` — Reusable CLI runner emitting JSON and Markdown reports under `evals/reports/`.

## Commands

```powershell
# Reproducible offline / deterministic evaluation (zero external API cost):
Set-Location ai-service
.\.venv\Scripts\python.exe -m evals.runner --workflow all --mode offline --fail-on-regression

# Opt-in live Groq evaluation (requires GROQ_API_KEY in ai-service/.env + --allow-live-api):
.\.venv\Scripts\python.exe -m evals.runner --workflow answer_evaluation --mode live --allow-live-api --model llama-3.1-8b-instant
```

## Important Honesty Rule

In `--mode offline`, qualitative LLM metrics (`label_agreement_rate`, `max_score_mae`, `evidence_accuracy` for live evaluation) are intentionally reported as `null` — **no synthetic scores are fabricated**. Live model accuracy is measured only when explicitly executed in `--mode live --allow-live-api` with a valid `GROQ_API_KEY`.
