import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { Problem } from '@funnel-lab/contracts';
import type { Response } from 'express';
import { Prisma } from '../generated/prisma/client';

/** "TOO_MANY_REQUESTS" → "Too many requests": the same casing as the titles we write by hand. */
const statusTitle = (status: number) => {
  const words = HttpStatus[status]?.replace(/_/g, ' ').toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : 'Error';
};

/** SQLSTATE of the Postgres error behind a Prisma error (driver adapters put it in meta). */
const sqlState = (error: Prisma.PrismaClientKnownRequestError) =>
  (error.meta?.['driverAdapterError'] as { cause?: { originalCode?: string } } | undefined)?.cause?.originalCode;

/** Every error leaves the API as RFC 9457 problem+json, so the web app has one error format to handle. */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('Problem');

  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const problem = this.toProblem(error);
    const retryAfter = error instanceof HttpException ? (error.getResponse() as { retryAfter?: unknown }).retryAfter : undefined;
    if (typeof retryAfter === 'number') res.setHeader('Retry-After', String(retryAfter));
    if (problem.status >= 500) this.logger.error(error instanceof Error ? error.stack : String(error));
    res.status(problem.status).type('application/problem+json').json(problem);
  }

  private toProblem(error: unknown): Problem {
    // The throttler's own message is "ThrottlerException: Too Many Requests": say it like the other 429s.
    if (error instanceof ThrottlerException) {
      return { type: 'https://funnel-lab.dev/problems/429', title: 'Too many requests', status: 429, detail: 'Too many requests. Try again later.' };
    }
    if (error instanceof HttpException) {
      const status = error.getStatus();
      const body = error.getResponse();
      const extra = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
      const message = typeof body === 'string' ? body : (extra['message'] as string | undefined);
      return {
        type: `https://funnel-lab.dev/problems/${status}`,
        title: (extra['title'] as string | undefined) ?? statusTitle(status),
        status,
        ...(message && message !== extra['title'] ? { detail: Array.isArray(message) ? message.join('; ') : message } : {}),
        ...(extra['issues'] ? { issues: extra['issues'] as Problem['issues'] } : {}),
      };
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      // A unique constraint is a client conflict (e.g. a slug that is taken), not a server error.
      if (error.code === 'P2002') {
        return { type: 'https://funnel-lab.dev/problems/409', title: 'Already exists', status: 409, detail: 'A record with the same unique value already exists' };
      }
      // SQLSTATE class 22 "data exception": a value Postgres cannot store (number out of range, NUL byte, bad JSON).
      // The zod contracts reject these first; this keeps any gap a client error instead of a 500.
      if (sqlState(error)?.startsWith('22')) {
        return { type: 'https://funnel-lab.dev/problems/422', title: 'Validation failed', status: 422, detail: 'A value is out of range or contains characters that cannot be stored' };
      }
    }
    return { type: 'https://funnel-lab.dev/problems/500', title: 'Internal error', status: 500 };
  }
}
