/**
 * Lightweight local API & MongoDB transcript-pagination benchmark (Module 11B).
 *
 * Compares unpaginated vs paginated transcript reads against a real local MongoDB
 * database (`nexora_bench_temp`, dropped cleanly on exit) and measures concurrent
 * Express HTTP throughput, p50/p95 latency, error rate, and memory usage.
 */
import http from 'node:http';
import mongoose from 'mongoose';
import { loadEnv } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { TranscriptSegment } from '../src/models/transcriptSegment.model.js';

const BENCH_DB = 'mongodb://127.0.0.1:27017/nexora_bench_temp';

function stats(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const sum = s.reduce((acc, v) => acc + v, 0);
  return {
    count: s.length,
    avgMs: Math.round((sum / s.length) * 100) / 100,
    p50Ms: Math.round(s[Math.floor(s.length * 0.5)] * 100) / 100,
    p95Ms: Math.round(s[Math.min(s.length - 1, Math.floor(s.length * 0.95))] * 100) / 100,
  };
}

async function runHttpBurst(url, totalRequests, concurrency) {
  const latencies = [];
  let errors = 0;
  let index = 0;
  const started = performance.now();

  async function worker() {
    while (true) {
      const current = index;
      index += 1;
      if (current >= totalRequests) break;
      const t0 = performance.now();
      try {
        const res = await fetch(url);
        if (!res.ok) errors += 1;
        await res.arrayBuffer();
      } catch {
        errors += 1;
      }
      latencies.push(performance.now() - t0);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));
  const elapsedSec = (performance.now() - started) / 1000;
  return {
    totalRequests,
    concurrency,
    errors,
    rps: Math.round((totalRequests / elapsedSec) * 10) / 10,
    latency: stats(latencies),
  };
}

async function main() {
  const config = loadEnv({
    NODE_ENV: 'test',
    PORT: '5099',
    CLIENT_ORIGIN: 'http://localhost:5173',
    MONGODB_URI: BENCH_DB,
    JWT_ACCESS_SECRET: 'bench-jwt-secret-key-at-least-32-chars-long',
    INTERNAL_SERVICE_SECRET: 'bench-internal-secret-123456',
  });

  await mongoose.connect(BENCH_DB);
  await mongoose.connection.dropDatabase();

  // Seed 600 transcript segments simulating a long multi-hour interview session.
  const roomId = new mongoose.Types.ObjectId();
  const speakerId = new mongoose.Types.ObjectId();
  const docs = Array.from({ length: 600 }, (_, i) => ({
    roomId,
    transcriptionSessionId: 'tsess-bench',
    speakerId,
    speakerName: 'Candidate',
    speakerRole: i % 2 === 0 ? 'candidate' : 'interviewer',
    chunkId: `bench-${i}`,
    sequence: i,
    text: `Benchmark transcript utterance number ${i} discussing distributed systems and indexing.`,
    startMs: i * 5000,
    endMs: (i + 1) * 5000,
    durationMs: 5000,
    status: 'completed',
    expiresAt: new Date(Date.now() + 86400000),
  }));
  await TranscriptSegment.insertMany(docs);

  // Measure BEFORE: unpaginated full scan without covering compound index
  const beforeSamples = [];
  let beforeDocsReturned = 0;
  for (let i = 0; i < 30; i += 1) {
    const t0 = performance.now();
    const rows = await TranscriptSegment.find({ roomId, status: { $in: ['completed', 'failed'] } })
      .sort({ startMs: 1, sequence: 1, _id: 1 })
      .lean();
    beforeDocsReturned = rows.length;
    beforeSamples.push(performance.now() - t0);
  }

  // Build optimized covering compound index & measure AFTER: paginated read (limit=50)
  await TranscriptSegment.init();
  const afterSamples = [];
  let afterDocsReturned = 0;
  for (let i = 0; i < 30; i += 1) {
    const t0 = performance.now();
    const rows = await TranscriptSegment.find({ roomId, status: { $in: ['completed', 'failed'] } })
      .sort({ startMs: 1, sequence: 1, _id: 1 })
      .limit(50)
      .lean();
    afterDocsReturned = rows.length;
    afterSamples.push(performance.now() - t0);
  }

  // Measure concurrent HTTP burst on /api/health
  const app = createApp(config);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const httpBurst = await runHttpBurst(`http://127.0.0.1:${port}/api/health`, 120, 20);
  await new Promise((resolve) => server.close(resolve));

  const mem = process.memoryUsage();
  console.log(
    JSON.stringify(
      {
        mongoTranscriptBefore: { docsReturned: beforeDocsReturned, latency: stats(beforeSamples) },
        mongoTranscriptAfter: { docsReturned: afterDocsReturned, latency: stats(afterSamples) },
        httpHealthBurst: httpBurst,
        memoryMb: {
          rss: Math.round((mem.rss / 1048576) * 10) / 10,
          heapUsed: Math.round((mem.heapUsed / 1048576) * 10) / 10,
        },
      },
      null,
      2
    )
  );

  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
