/**
 * Lightweight in-process metrics registry (Module 11B).
 *
 * Tracks operational health without introducing Redis/Prometheus infrastructure:
 * - HTTP request counts, error counts, and bounded latency reservoir (last 500 samples)
 * - Active Socket.io connections (read live from io instance)
 * - STT chunk counts, failures, and latency
 * - AI workflow execution counts, failures, token totals, and model usage
 */
const MAX_LATENCY_SAMPLES = 500;

function pushSample(arr, value) {
  arr.push(value);
  if (arr.length > MAX_LATENCY_SAMPLES) arr.shift();
}

function summarizeLatencies(samples) {
  if (!samples.length) return { count: 0, avgMs: 0, p95Ms: 0, maxMs: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return {
    count: sorted.length,
    avgMs: Math.round((sum / sorted.length) * 10) / 10,
    p95Ms: Math.round(sorted[p95Idx] * 10) / 10,
    maxMs: Math.round(sorted[sorted.length - 1] * 10) / 10,
  };
}

const state = {
  startedAt: new Date().toISOString(),
  http: {
    totalRequests: 0,
    totalErrors: 0,
    statusCounts: {},
    byRoute: new Map(), // "METHOD /path" -> { count, errors, latencies: [] }
    latencies: [],
  },
  stt: {
    totalChunks: 0,
    failedChunks: 0,
    latencies: [],
  },
  ai: {
    totalCalls: 0,
    failedCalls: 0,
    totalTokens: 0,
    byWorkflow: new Map(), // workflow -> { count, errors, tokens, latencies: [] }
    byModel: new Map(),
  },
};

export function recordHttpRequest({ method, routePath, statusCode, durationMs }) {
  state.http.totalRequests += 1;
  if (statusCode >= 400) state.http.totalErrors += 1;

  const bucket = `${Math.floor(statusCode / 100)}xx`;
  state.http.statusCounts[bucket] = (state.http.statusCounts[bucket] || 0) + 1;
  pushSample(state.http.latencies, durationMs);

  const key = `${method} ${routePath}`;
  if (!state.http.byRoute.has(key)) {
    state.http.byRoute.set(key, { count: 0, errors: 0, latencies: [] });
  }
  const routeEntry = state.http.byRoute.get(key);
  routeEntry.count += 1;
  if (statusCode >= 400) routeEntry.errors += 1;
  pushSample(routeEntry.latencies, durationMs);
}

export function recordSttMetric({ failed, durationMs }) {
  state.stt.totalChunks += 1;
  if (failed) state.stt.failedChunks += 1;
  if (Number.isFinite(durationMs)) pushSample(state.stt.latencies, durationMs);
}

export function recordAiMetric({ workflow, model, failed, durationMs, totalTokens = 0 }) {
  state.ai.totalCalls += 1;
  if (failed) state.ai.failedCalls += 1;
  state.ai.totalTokens += Number(totalTokens) || 0;

  if (!state.ai.byWorkflow.has(workflow)) {
    state.ai.byWorkflow.set(workflow, { count: 0, errors: 0, tokens: 0, latencies: [] });
  }
  const wf = state.ai.byWorkflow.get(workflow);
  wf.count += 1;
  if (failed) wf.errors += 1;
  wf.tokens += Number(totalTokens) || 0;
  if (Number.isFinite(durationMs)) pushSample(wf.latencies, durationMs);

  if (model) {
    state.ai.byModel.set(model, (state.ai.byModel.get(model) || 0) + 1);
  }
}

export function getMetricsSnapshot({ io } = {}) {
  const routes = {};
  for (const [key, entry] of state.http.byRoute.entries()) {
    routes[key] = {
      count: entry.count,
      errors: entry.errors,
      latency: summarizeLatencies(entry.latencies),
    };
  }

  const workflows = {};
  for (const [key, entry] of state.ai.byWorkflow.entries()) {
    workflows[key] = {
      count: entry.count,
      errors: entry.errors,
      tokens: entry.tokens,
      latency: summarizeLatencies(entry.latencies),
    };
  }

  const activeSockets = io?.engine?.clientsCount || 0;
  const activeRooms = io?.sockets?.adapter?.rooms
    ? Array.from(io.sockets.adapter.rooms.keys()).filter((r) => r.startsWith('room:') && !r.endsWith(':interviewer')).length
    : 0;

  const mem = process.memoryUsage();

  return {
    service: 'nexora-server',
    startedAt: state.startedAt,
    uptimeSeconds: Math.floor(process.uptime()),
    memoryMb: {
      rss: Math.round((mem.rss / 1048576) * 10) / 10,
      heapUsed: Math.round((mem.heapUsed / 1048576) * 10) / 10,
      heapTotal: Math.round((mem.heapTotal / 1048576) * 10) / 10,
    },
    sockets: {
      activeConnections: activeSockets,
      activeInterviewRooms: activeRooms,
    },
    http: {
      totalRequests: state.http.totalRequests,
      totalErrors: state.http.totalErrors,
      errorRate:
        state.http.totalRequests > 0
          ? Math.round((state.http.totalErrors / state.http.totalRequests) * 10000) / 10000
          : 0,
      statusCounts: state.http.statusCounts,
      latency: summarizeLatencies(state.http.latencies),
      routes,
    },
    stt: {
      totalChunks: state.stt.totalChunks,
      failedChunks: state.stt.failedChunks,
      latency: summarizeLatencies(state.stt.latencies),
    },
    ai: {
      totalCalls: state.ai.totalCalls,
      failedCalls: state.ai.failedCalls,
      totalTokens: state.ai.totalTokens,
      byModel: Object.fromEntries(state.ai.byModel.entries()),
      workflows,
    },
  };
}
