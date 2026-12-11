-- Trace context of the request that wrote the row (OpenTelemetry).
ALTER TABLE "OutboxMessage" ADD COLUMN "traceparent" TEXT;
