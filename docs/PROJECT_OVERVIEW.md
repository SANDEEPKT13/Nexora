# NEXORA 2.0 — Project Overview

## Vision

NEXORA 2.0 is a production-oriented, human-to-human 1:1 interview and collaboration platform enhanced with **consent-gated, real-time AI assistance**.

Unlike automated AI interviewer bots, NEXORA keeps real people at the center of the interview while helping the interviewer ask sharper questions, evaluate answers against evidence, and deliver structured feedback — without compromising candidate privacy or trust.

## Dual Goal

1. **Engineering goal:** Build a clean, modular, secure full-stack and AI platform following real-world architectural boundaries.
2. **Learning goal:** Make every module teach concrete software engineering and AI engineering trade-offs (auth/token rotation, WebRTC signaling, backend-enforced authorization, untrusted-input defense, STT abstractions, LangGraph workflows, and model routing).

## Target Users & Roles

Roles are **per-room**, never permanently fixed to an account. The same user can:
- Act as an **interviewer** in one room (creates/hosts session, reviews AI questions, receives private live evaluations & follow-ups, approves and releases filtered candidate feedback).
- Act as a **candidate** in another room (joins interview, participates in WebRTC call & chat, uploads resume, grants or revokes AI consent, receives approved feedback).

## Core End-to-End Lifecycle

1. **Before the interview:** Create private 1:1 room, assign per-room roles, upload resume/job context, and generate 10–15 personalized interviewer-only questions.
2. **Joining & media setup:** Authenticate, join room via Socket.io, establish WebRTC peer-to-peer audio/video (with STUN/TURN fallback), use real-time chat and file sharing.
3. **Explicit consent:** Both participants must opt in before any audio capture for STT, transcription, or AI evaluation begins.
4. **During the interview:** Server-side chunked STT captures per-participant audio with speaker attribution and timestamps; interviewer gets private answer evaluations and follow-up suggestions (manual first, turn-based later). If either participant revokes consent, AI stops immediately while the normal call continues.
5. **After the interview:** Structured, evidence-grounded performance report generated for the interviewer, who reviews and releases a filtered feedback summary to the candidate. Data deletion controls allow cleanup of resumes, transcripts, and derived AI artifacts.

## Current Phase

**Documentation & Planning Complete.** No application code or dependencies have been installed yet. Next step is reviewing and approving [Module 1 Plan](modules/module-01-plan.md).
