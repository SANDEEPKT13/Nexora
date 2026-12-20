import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { loadEnv } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createSocketServer } from '../src/sockets/index.js';
import { User } from '../src/models/user.model.js';
import { InterviewRoom } from '../src/models/interviewRoom.model.js';
import { RoomMembership } from '../src/models/roomMembership.model.js';
import { QuestionSet } from '../src/models/questionSet.model.js';
import { ConsentRecord } from '../src/models/consentRecord.model.js';
import { TranscriptSegment } from '../src/models/transcriptSegment.model.js';
import { AnswerEvaluation } from '../src/models/answerEvaluation.model.js';
import { InterviewReport } from '../src/models/interviewReport.model.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/nexora_reports_test';

function makeTestConfig() {
  return loadEnv({
    NODE_ENV: 'test',
    PORT: '5050',
    CLIENT_ORIGIN: 'http://localhost:5173',
    MONGODB_URI: TEST_DB_URI,
    JWT_ACCESS_SECRET: 'test-jwt-secret-key-at-least-32-chars-long',
    INTERNAL_SERVICE_SECRET: 'test-internal-service-secret-123456',
    BCRYPT_SALT_ROUNDS: '4',
    AUTH_RATE_LIMIT_MAX: '200',
  });
}

describe('post-interview reports, approval/publish workflow, isolation, and exports (MongoDB)', () => {
  let server;
  let io;
  let baseUrl;
  let mockReportImpl;

  async function api(path, { method = 'GET', token, body } = {}) {
    const headers = { Origin: 'http://localhost:5173' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      return { status: res.status, headers: res.headers, body: await res.json() };
    }
    return { status: res.status, headers: res.headers, buffer: Buffer.from(await res.arrayBuffer()) };
  }

  async function register(name, email) {
    const { status, body } = await api('/api/auth/register', {
      method: 'POST',
      body: { name, email, password: 'StrongPassword123!' },
    });
    assert.equal(status, 201);
    return { token: body.accessToken, user: body.user };
  }

  before(async () => {
    const config = makeTestConfig();
    await mongoose.connect(TEST_DB_URI);
    await mongoose.connection.dropDatabase();
    await Promise.all([
      User.init(),
      InterviewRoom.init(),
      RoomMembership.init(),
      QuestionSet.init(),
      ConsentRecord.init(),
      TranscriptSegment.init(),
      AnswerEvaluation.init(),
      InterviewReport.init(),
    ]);

    const fakeAiClient = {
      async generateReport(payload) {
        return mockReportImpl(payload);
      },
    };

    const app = createApp(config, { aiClient: fakeAiClient });
    server = http.createServer(app);
    io = createSocketServer(server, config);
    app.locals.io = io;

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    if (io) await new Promise((resolve) => io.close(resolve));
    if (server) await new Promise((resolve) => server.close(resolve));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('enforces completion, consent, approval->publish lifecycle, candidate filtering, PDF & transcript exports', async () => {
    const interviewer = await register('Interviewer', 'rep-int@nexora.dev');
    const candidate = await register('Candidate', 'rep-cand@nexora.dev');
    const outsider = await register('Outsider', 'rep-out@nexora.dev');

    const created = await api('/api/rooms', {
      method: 'POST',
      token: interviewer.token,
      body: { title: 'Platform Engineering Interview', jobRole: 'Backend Engineer' },
    });
    const roomId = created.body.room.id;
    await api('/api/rooms/join', {
      method: 'POST',
      token: candidate.token,
      body: { inviteCode: created.body.room.inviteCode },
    });

    // Cannot generate before interview completion
    const beforeEnd = await api(`/api/rooms/${roomId}/reports/generate`, {
      method: 'POST',
      token: interviewer.token,
    });
    assert.equal(beforeEnd.status, 409);
    assert.equal(beforeEnd.body.error.code, 'INTERVIEW_NOT_COMPLETED');

    // Grant both participants' consent
    await api(`/api/rooms/${roomId}/consent`, {
      method: 'POST',
      token: interviewer.token,
      body: { decision: 'grant' },
    });
    await api(`/api/rooms/${roomId}/consent`, {
      method: 'POST',
      token: candidate.token,
      body: { decision: 'grant' },
    });

    // Seed transcript segment
    await TranscriptSegment.create({
      roomId,
      transcriptionSessionId: 'tsess-rep',
      speakerId: candidate.user.id,
      speakerName: candidate.user.name,
      speakerRole: 'candidate',
      chunkId: 'rep-chunk-1',
      sequence: 0,
      text: 'Atomic updates in MongoDB prevent duplicate room claims.',
      startMs: 4000,
      endMs: 9000,
      durationMs: 5000,
      status: 'completed',
      expiresAt: new Date(Date.now() + 86400000),
    });

    // End interview (as interviewer)
    const endRes = await api(`/api/rooms/${roomId}/end`, {
      method: 'POST',
      token: interviewer.token,
    });
    assert.equal(endRes.status, 200);

    mockReportImpl = async (payload) => ({
      status: 'completed',
      report_id: `rep-ai-v${payload.report_version}`,
      report_version: payload.report_version,
      interview_title: payload.interview_title,
      job_role: payload.job_role,
      duration_seconds: payload.duration_seconds,
      candidate_profile_summary: 'Backend candidate.',
      overall_summary: 'Demonstrated strong database concurrency reasoning.',
      technical_analysis: 'Accurate atomic update approach.',
      problem_solving_assessment: 'Clear trade-off thinking.',
      conceptual_understanding: 'Solid isolation awareness.',
      question_coverage: {
        total_questions: 2,
        asked_count: 1,
        skipped_count: 1,
        unanswered_count: 0,
        evaluated_count: 1,
        valid_scored_count: 1,
        insufficient_evidence_count: 0,
        coverage_ratio: 0.5,
      },
      technical_score: 8.5,
      completeness_score: 8.0,
      problem_solving_score: null,
      scoring_methodology: 'Difficulty-weighted deterministic average.',
      skill_breakdown: [
        {
          category: 'technical',
          question_count: 2,
          scored_count: 1,
          average_technical_score: 8.5,
          average_completeness_score: 8.0,
        },
      ],
      question_breakdown: [
        {
          question_id: 'q1',
          question_text: 'Prevent double-join race?',
          category: 'technical',
          difficulty: 'medium',
          question_status: 'asked',
          included_in_score: true,
          weight: 1.25,
          assessment_status: 'correct',
          technical_score: 8.5,
          completeness_score: 8.0,
          override_applied: false,
          answer_summary: 'Atomic update + unique index.',
        },
      ],
      strengths: ['MongoDB atomicity'],
      misconceptions: ['SECRET_INTERNAL_MISCONCEPTION'],
      areas_for_improvement: ['Explain HTTP 409 contract'],
      learning_recommendations: [
        {
          topic: 'REST Conflict Handling',
          rationale: 'Not mentioned explicitly.',
          suggested_action: 'Practice idempotency and 409 semantics.',
          priority: 'medium',
        },
      ],
      supporting_references: [],
      limitations: ['Human review required.'],
      interviewer_notes: '',
      model_used: 'openai/gpt-oss-120b',
      prompt_version: 'report-v1.0.0',
      execution_time_ms: 820,
      token_usage: { input_tokens: 400, output_tokens: 200, total_tokens: 600 },
    });

    // Candidate CANNOT generate reports
    const candGen = await api(`/api/rooms/${roomId}/reports/generate`, {
      method: 'POST',
      token: candidate.token,
    });
    assert.equal(candGen.status, 403);

    // Interviewer generates draft v1
    const genRes = await api(`/api/rooms/${roomId}/reports/generate`, {
      method: 'POST',
      token: interviewer.token,
    });
    assert.equal(genRes.status, 200);
    const reportId = genRes.body.report.id;
    assert.equal(genRes.body.report.status, 'draft');
    assert.equal(genRes.body.report.version, 1);

    // Dashboard hides draft from candidate, shows draft to interviewer
    const intDash = await api('/api/rooms', { token: interviewer.token });
    const candDash = await api('/api/rooms', { token: candidate.token });
    assert.equal(intDash.body.rooms[0].reportStatus, 'draft');
    assert.equal(candDash.body.rooms[0].reportStatus, 'none');

    // Candidate CANNOT see draft report or download draft PDF
    const candListDraft = await api(`/api/rooms/${roomId}/reports`, { token: candidate.token });
    assert.equal(candListDraft.body.reports.length, 0);
    const candPdfDraft = await api(`/api/rooms/${roomId}/reports/${reportId}/export/pdf`, {
      token: candidate.token,
    });
    assert.equal(candPdfDraft.status, 403);

    // Edit adds private interviewer notes without mutating original aiReport
    const editRes = await api(`/api/rooms/${roomId}/reports/${reportId}`, {
      method: 'PATCH',
      token: interviewer.token,
      body: {
        executiveSummary: 'Reviewed summary approved for candidate.',
        interviewerNotes: 'TOP_SECRET_INTERVIEWER_NOTE_DO_NOT_LEAK',
      },
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.body.report.interviewerNotes, 'TOP_SECRET_INTERVIEWER_NOTE_DO_NOT_LEAK');
    assert.equal(
      editRes.body.report.originalAiReport.overall_summary,
      'Demonstrated strong database concurrency reasoning.'
    );

    // Cannot publish before explicit approval
    const prematurePublish = await api(`/api/rooms/${roomId}/reports/${reportId}/publish`, {
      method: 'POST',
      token: interviewer.token,
    });
    assert.equal(prematurePublish.status, 409);
    assert.equal(prematurePublish.body.error.code, 'APPROVAL_REQUIRED');

    // Approve -> Publish
    const approveRes = await api(`/api/rooms/${roomId}/reports/${reportId}/approve`, {
      method: 'POST',
      token: interviewer.token,
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.body.report.status, 'approved');

    const publishRes = await api(`/api/rooms/${roomId}/reports/${reportId}/publish`, {
      method: 'POST',
      token: interviewer.token,
    });
    assert.equal(publishRes.status, 200);
    assert.equal(publishRes.body.report.status, 'published');

    // Candidate now sees filtered candidateView with ZERO private notes or misconceptions
    const candListPub = await api(`/api/rooms/${roomId}/reports`, { token: candidate.token });
    assert.equal(candListPub.body.reports.length, 1);
    const pubJson = JSON.stringify(candListPub.body.reports[0]);
    assert.equal(pubJson.includes('TOP_SECRET_INTERVIEWER_NOTE_DO_NOT_LEAK'), false);
    assert.equal(pubJson.includes('SECRET_INTERNAL_MISCONCEPTION'), false);
    assert.equal(candListPub.body.reports[0].overallSummary, 'Reviewed summary approved for candidate.');

    // Dashboard now shows 'published' for candidate
    const candDashAfter = await api('/api/rooms', { token: candidate.token });
    assert.equal(candDashAfter.body.rooms[0].reportStatus, 'published');

    // PDF downloads work for both interviewer & candidate and return valid %PDF- magic bytes
    const intPdf = await api(`/api/rooms/${roomId}/reports/${reportId}/export/pdf`, {
      token: interviewer.token,
    });
    assert.equal(intPdf.status, 200);
    assert.equal(intPdf.headers.get('content-type'), 'application/pdf');
    assert.equal(intPdf.buffer.subarray(0, 5).toString('utf8'), '%PDF-');

    const candPdf = await api(`/api/rooms/${roomId}/reports/${reportId}/export/pdf`, {
      token: candidate.token,
    });
    assert.equal(candPdf.status, 200);
    assert.equal(candPdf.buffer.subarray(0, 5).toString('utf8'), '%PDF-');

    // Transcript TXT & JSON exports work and block outsiders
    const txtRes = await api(`/api/rooms/${roomId}/reports/export/transcript?format=txt`, {
      token: candidate.token,
    });
    assert.equal(txtRes.status, 200);
    assert.ok(txtRes.buffer.toString('utf8').includes('Atomic updates in MongoDB'));
    assert.equal(txtRes.buffer.toString('utf8').includes('TOP_SECRET_INTERVIEWER_NOTE'), false);

    const jsonRes = await api(`/api/rooms/${roomId}/reports/export/transcript?format=json`, {
      token: interviewer.token,
    });
    assert.equal(jsonRes.status, 200);
    assert.equal(jsonRes.body.segments.length, 1);

    const outExport = await api(`/api/rooms/${roomId}/reports/export/transcript?format=txt`, {
      token: outsider.token,
    });
    assert.equal(outExport.status, 403);
  });

  it('prevents concurrent duplicate report generation with 409', async () => {
    const interviewer = await register('Race Int', 'rep-race-int@nexora.dev');
    const candidate = await register('Race Cand', 'rep-race-cand@nexora.dev');

    const created = await api('/api/rooms', {
      method: 'POST',
      token: interviewer.token,
      body: { title: 'Concurrency Test', jobRole: 'SRE' },
    });
    const roomId = created.body.room.id;
    await api('/api/rooms/join', {
      method: 'POST',
      token: candidate.token,
      body: { inviteCode: created.body.room.inviteCode },
    });
    await api(`/api/rooms/${roomId}/consent`, {
      method: 'POST',
      token: interviewer.token,
      body: { decision: 'grant' },
    });
    await api(`/api/rooms/${roomId}/consent`, {
      method: 'POST',
      token: candidate.token,
      body: { decision: 'grant' },
    });
    await api(`/api/rooms/${roomId}/end`, {
      method: 'POST',
      token: interviewer.token,
    });

    let resolveAi;
    mockReportImpl = async () =>
      new Promise((resolve) => {
        resolveAi = resolve;
      });

    const p1 = api(`/api/rooms/${roomId}/reports/generate`, {
      method: 'POST',
      token: interviewer.token,
    });
    await new Promise((r) => setTimeout(r, 80));

    const p2 = await api(`/api/rooms/${roomId}/reports/generate`, {
      method: 'POST',
      token: interviewer.token,
    });
    assert.equal(p2.status, 409);
    assert.equal(p2.body.error.code, 'REPORT_GENERATING');

    resolveAi({ status: 'completed', report_id: 'rep-r1', overall_summary: 'Done.' });
    const r1 = await p1;
    assert.equal(r1.status, 200);
    assert.equal(r1.body.report.status, 'draft');
  });
});
