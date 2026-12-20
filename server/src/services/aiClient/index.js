import { AppError } from '../../utils/AppError.js';
import { getRequestId } from '../../utils/logger.js';
import { recordAiMetric, recordSttMetric } from '../../utils/metrics.js';

const RETRYABLE_HTTP_STATUSES = new Set([502, 503, 504]);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Reusable internal HTTP client for Node.js -> FastAPI communication.
 *
 * Security invariants:
 * - Only Node.js holds INTERNAL_SERVICE_SECRET; browsers never call FastAPI directly.
 * - Transfers raw file bytes via multipart FormData (never local paths or remote URLs).
 * - Uses strict timeouts and bounded retries only for transient network/50x failures
 *   so an unavailable AI service degrades cleanly without hanging live interviews.
 */
export function createAiClient(config) {
  const baseUrl = config.AI_SERVICE_BASE_URL;
  const internalSecret = config.INTERNAL_SERVICE_SECRET || '';
  const timeoutMs = config.AI_SERVICE_TIMEOUT_MS || 15000;
  const maxRetries = config.AI_SERVICE_MAX_RETRIES ?? 1;

  async function requestWithRetry(
    path,
    buildFetchOptions,
    customTimeoutMs = null,
    externalSignal = null
  ) {
    let lastError = null;
    const effectiveTimeout = customTimeoutMs || timeoutMs;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (externalSignal?.aborted) {
        throw new AppError(499, 'REQUEST_ABORTED', 'Request cancelled due to consent revocation');
      }

      const controller = new AbortController();
      const onExternalAbort = () => controller.abort();
      if (externalSignal) {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
      const timer = setTimeout(() => controller.abort(), effectiveTimeout);

      try {
        const options = buildFetchOptions();
        const requestId = getRequestId();
        const headers = {
          ...(options.headers || {}),
          ...(internalSecret ? { 'X-Internal-Service-Token': internalSecret } : {}),
          ...(requestId ? { 'X-Request-Id': requestId } : {}),
        };

        const response = await fetch(`${baseUrl}${path}`, {
          ...options,
          headers,
          signal: controller.signal,
        });

        clearTimeout(timer);
        if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);

        if (RETRYABLE_HTTP_STATUSES.has(response.status) && attempt < maxRetries) {
          await delay(250 * 2 ** attempt);
          continue;
        }

        let data = null;
        try {
          data = await response.json();
        } catch {
          data = null;
        }

        if (!response.ok) {
          const errorCode = data?.error?.code || 'AI_SERVICE_ERROR';
          const errorMessage =
            data?.error?.message || `AI service returned HTTP ${response.status}`;

          if (response.status === 401 || response.status === 403) {
            throw new AppError(
              502,
              'AI_SERVICE_AUTH_FAILED',
              'Internal AI service authentication failed'
            );
          }

          throw new AppError(
            response.status >= 500 ? 503 : response.status,
            errorCode,
            errorMessage
          );
        }

        return data;
      } catch (err) {
        clearTimeout(timer);

        if (err instanceof AppError) {
          throw err;
        }

        lastError = err;
        const isAbort = err?.name === 'AbortError';

        if (!isAbort && attempt < maxRetries) {
          await delay(250 * 2 ** attempt);
          continue;
        }

        if (externalSignal?.aborted) {
          throw new AppError(499, 'REQUEST_ABORTED', 'Request cancelled due to consent revocation');
        }

        if (isAbort) {
          throw new AppError(
            504,
            'AI_SERVICE_TIMEOUT',
            'The AI service timed out while processing this request'
          );
        }

        throw new AppError(
          503,
          'AI_SERVICE_UNAVAILABLE',
          'The AI service is currently unavailable. Your interview can continue normally.'
        );
      }
    }

    throw new AppError(
      503,
      'AI_SERVICE_UNAVAILABLE',
      lastError?.message || 'The AI service is currently unavailable.'
    );
  }

  return {
    async checkReadiness() {
      return requestWithRetry('/ready', () => ({ method: 'GET' }));
    },

    /**
     * Transfers authorized resume PDF bytes to FastAPI for PyMuPDF text extraction.
     * Never sends filesystem paths or external URLs.
     */
    async parseResumePdf({ buffer, filename, roomId, fileId }) {
      return requestWithRetry('/v1/resumes/parse', () => {
        const form = new FormData();
        const blob = new Blob([buffer], { type: 'application/pdf' });
        form.append('file', blob, filename || 'resume.pdf');
        if (roomId) form.append('room_id', String(roomId));
        if (fileId) form.append('file_id', String(fileId));

        return {
          method: 'POST',
          body: form,
        };
      });
    },

    /**
     * Runs the internal LangGraph personalized question-generation workflow.
     * Uses a longer timeout because the graph runs parallel LLM stages + validation.
     */
    async generateQuestions(payload) {
      const started = process.hrtime.bigint();
      try {
        const res = await requestWithRetry(
          '/v1/questions/generate',
          () => ({
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          }),
          Math.max(timeoutMs, 60000)
        );
        recordAiMetric({
          workflow: 'question_generation',
          model: res?.model_used,
          failed: res?.status !== 'completed',
          durationMs: Number(process.hrtime.bigint() - started) / 1e6,
          totalTokens: res?.token_usage?.total_tokens || 0,
        });
        return res;
      } catch (err) {
        recordAiMetric({
          workflow: 'question_generation',
          failed: true,
          durationMs: Number(process.hrtime.bigint() - started) / 1e6,
        });
        throw err;
      }
    },

    /**
     * Forwards an authorized participant audio chunk to FastAPI for STT.
     * Supports external AbortSignal so consent revocation cancels in-flight requests.
     */
    async transcribeAudioChunk({ buffer, filename, mimeType, roomId, chunkId, signal }) {
      const started = process.hrtime.bigint();
      try {
        const res = await requestWithRetry(
          '/v1/stt/transcribe-chunk',
          () => {
            const form = new FormData();
            const blob = new Blob([buffer], { type: mimeType || 'audio/webm' });
            form.append('file', blob, filename || 'chunk.webm');
            if (roomId) form.append('room_id', String(roomId));
            if (chunkId) form.append('chunk_id', String(chunkId));
            return {
              method: 'POST',
              body: form,
            };
          },
          Math.max(timeoutMs, 30000),
          signal || null
        );
        recordSttMetric({
          failed: res?.status === 'failed',
          durationMs: Number(process.hrtime.bigint() - started) / 1e6,
        });
        return res;
      } catch (err) {
        recordSttMetric({
          failed: true,
          durationMs: Number(process.hrtime.bigint() - started) / 1e6,
        });
        throw err;
      }
    },

    /**
     * Runs the internal LangGraph live answer evaluation workflow (fast model tier).
     * Supports external AbortSignal so consent revocation cancels in-flight evaluations.
     */
    async evaluateAnswer(payload, { signal } = {}) {
      const started = process.hrtime.bigint();
      try {
        const res = await requestWithRetry(
          '/v1/evaluations/answer',
          () => ({
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          }),
          Math.max(timeoutMs, 30000),
          signal || null
        );
        recordAiMetric({
          workflow: 'answer_evaluation',
          model: res?.model_used,
          failed: res?.status !== 'completed',
          durationMs: Number(process.hrtime.bigint() - started) / 1e6,
          totalTokens: res?.token_usage?.total_tokens || 0,
        });
        return res;
      } catch (err) {
        recordAiMetric({
          workflow: 'answer_evaluation',
          failed: true,
          durationMs: Number(process.hrtime.bigint() - started) / 1e6,
        });
        throw err;
      }
    },

    /**
     * Runs the internal LangGraph post-interview performance report workflow.
     * Uses a longer timeout because multiple analysis stages run before summarization.
     */
    async generateReport(payload) {
      const started = process.hrtime.bigint();
      try {
        const res = await requestWithRetry(
          '/v1/reports/generate',
          () => ({
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          }),
          Math.max(timeoutMs, 60000)
        );
        recordAiMetric({
          workflow: 'report_generation',
          model: res?.model_used,
          failed: res?.status !== 'completed',
          durationMs: Number(process.hrtime.bigint() - started) / 1e6,
          totalTokens: res?.token_usage?.total_tokens || 0,
        });
        return res;
      } catch (err) {
        recordAiMetric({
          workflow: 'report_generation',
          failed: true,
          durationMs: Number(process.hrtime.bigint() - started) / 1e6,
        });
        throw err;
      }
    },
  };
}
