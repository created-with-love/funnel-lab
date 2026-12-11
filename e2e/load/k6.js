/**
 * Load test of the public hot paths (docs/architecture.md → "Навантаження"). Run with `pnpm load` from the repo root
 * (starts the API against the test database; k6 runs in Docker). Rate limits are off in test mode on purpose:
 * this measures the API, not the limiter.
 */
import { check } from 'k6';
import { hmac } from 'k6/crypto';
import http from 'k6/http';

const API = __ENV.API_URL;
const ORIGIN = __ENV.ORIGIN;
const SECRET = __ENV.FAKE_PROVIDER_SECRET;
const DURATION = __ENV.DURATION || '60s';
/** SCALE=5 multiplies every rate: the way to find where latency starts to climb. */
const SCALE = Number(__ENV.SCALE || 1);

export const options = {
  scenarios: {
    // Funnel pages are rendered by Next and cached; this is the API behind them (Redis cache-aside).
    read_funnel: { executor: 'constant-arrival-rate', rate: 200 * SCALE, timeUnit: '1s', duration: DURATION, preAllocatedVUs: 50 * SCALE, exec: 'readFunnel' },
    // ~1 batch per visitor per step: 300 batches/s ≈ 15 000 visitors in the funnel at once.
    events: { executor: 'constant-arrival-rate', rate: 300 * SCALE, timeUnit: '1s', duration: DURATION, preAllocatedVUs: 100 * SCALE, exec: 'sendEvents' },
    // A provider retrying a backlog after an outage. `transaction.completed` is a real event type we store and process
    // but do not act on: the full path (verify, inbox + outbox, worker: lock, parse, mark "ignored") without needing a
    // live subscription per request.
    webhooks: { executor: 'constant-arrival-rate', rate: 50 * SCALE, timeUnit: '1s', duration: DURATION, preAllocatedVUs: 20 * SCALE, exec: 'sendWebhook' },
  },
  thresholds: {
    'http_req_failed': ['rate<0.01'],
    'http_req_duration{scenario:read_funnel}': ['p(95)<50'],
    'http_req_duration{scenario:events}': ['p(95)<100'],
    'http_req_duration{scenario:webhooks}': ['p(95)<150'],
  },
  summaryTrendStats: ['avg', 'p(50)', 'p(95)', 'p(99)', 'max'],
};

export function setup() {
  const res = http.get(`${API}/v1/public/funnels/demo/fitness-quiz`);
  check(res, { 'demo funnel is published': (r) => r.status === 200 });
  return { funnelId: res.json('funnelId'), version: res.json('version') };
}

export function readFunnel() {
  check(http.get(`${API}/v1/public/funnels/demo/fitness-quiz`), { 'funnel 200': (r) => r.status === 200 });
}

export function sendEvents({ funnelId, version }) {
  const visitorId = crypto.randomUUID();
  const now = new Date().toISOString();
  const event = (name, stepId, props) => ({ id: crypto.randomUUID(), visitorId, funnelId, version, name, stepId, props, occurredAt: now });
  const body = JSON.stringify({ events: [event('step_view', 'goal'), event('step_complete', 'goal', { answer: 'build-muscle' }), event('step_view', 'focus')] });
  const res = http.post(`${API}/v1/public/events`, body, { headers: { 'Content-Type': 'application/json', Origin: ORIGIN } });
  check(res, { 'events 202': (r) => r.status === 202 && r.json('accepted') === 3 });
}

export function sendWebhook() {
  const body = JSON.stringify({ event_id: `evt_load_${crypto.randomUUID()}`, event_type: 'transaction.completed', occurred_at: new Date().toISOString(), data: {} });
  const ts = Math.floor(Date.now() / 1000);
  const signature = hmac('sha256', SECRET, `${ts}:${body}`, 'hex');
  const res = http.post(`${API}/v1/webhooks/fake`, body, { headers: { 'Content-Type': 'application/json', 'Fake-Signature': `ts=${ts};h1=${signature}` } });
  check(res, { 'webhook 200': (r) => r.status === 200 });
}
