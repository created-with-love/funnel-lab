import { registerOTel, type SpanProcessorOrName } from '@vercel/otel';

type SpanProcessor = Exclude<SpanProcessorOrName, 'auto'>;

/** Attributes in which Next.js and fetch record full URLs. */
const URL_ATTRIBUTES = ['http.target', 'http.url', 'url.full', 'next.route.url', 'url.query'];
const stripQuery = (value: unknown) => (typeof value === 'string' ? value.replace(/\?.*$/, '') : value);

/**
 * Query strings never leave the process: `/admin/verify?token=…` carries a live sign-in token, and other pages may
 * carry utm tags with emails. Cleaned when the span starts and again when it ends (Next adds some attributes late).
 */
const noQueryStrings: SpanProcessor = {
  onStart(span) {
    for (const key of URL_ATTRIBUTES) {
      const value = (span as unknown as { attributes?: Record<string, unknown> }).attributes?.[key];
      if (value !== undefined) span.setAttribute(key, stripQuery(value) as string);
    }
  },
  onEnd(span) {
    const attributes = span.attributes as Record<string, unknown>;
    for (const key of URL_ATTRIBUTES) if (key in attributes) attributes[key] = stripQuery(attributes[key]);
  },
  forceFlush: () => Promise.resolve(),
  shutdown: () => Promise.resolve(),
};

/**
 * OpenTelemetry for the Next.js server (rendering, ISR, server-side fetches to the API). Spans are exported only
 * when OTEL_EXPORTER_OTLP_ENDPOINT is set (local Jaeger or Grafana Cloud); otherwise this registers and sends nothing.
 */
export function register() {
  registerOTel({
    serviceName: process.env['OTEL_SERVICE_NAME'] ?? 'funnel-lab-web',
    // Ours first: processors run in order, so the exporter ("auto") only ever sees cleaned spans.
    spanProcessors: [noQueryStrings, 'auto'],
    propagators: ['tracecontext'],
    // Server-side fetches to our API continue the page's trace (by default only Vercel URLs get the header).
    instrumentationConfig: { fetch: { propagateContextUrls: [process.env['API_URL'] ?? 'http://localhost:4000'] } },
  });
}
