import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Problem } from '@funnel-lab/contracts';
import type { Response } from 'express';
import { Prisma } from '../generated/prisma/client';

/** Every error leaves the API as RFC 9457 problem+json, so the web app has one error format to handle. */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('Problem');

  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const problem = this.toProblem(error);
    if (problem.status >= 500) this.logger.error(error instanceof Error ? error.stack : String(error));
    res.status(problem.status).type('application/problem+json').json(problem);
  }

  private toProblem(error: unknown): Problem {
    if (error instanceof HttpException) {
      const status = error.getStatus();
      const body = error.getResponse();
      const extra = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
      const message = typeof body === 'string' ? body : (extra['message'] as string | undefined);
      return {
        type: `https://funnel-lab.dev/problems/${status}`,
        title: (extra['title'] as string | undefined) ?? HttpStatus[status]?.replace(/_/g, ' ').toLowerCase() ?? 'Error',
        status,
        ...(message && message !== extra['title'] ? { detail: Array.isArray(message) ? message.join('; ') : message } : {}),
        ...(extra['issues'] ? { issues: extra['issues'] as Problem['issues'] } : {}),
      };
    }
    // A unique constraint is a client conflict (e.g. a slug that is taken), not a server error.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return { type: 'https://funnel-lab.dev/problems/409', title: 'Already exists', status: 409, detail: 'A record with the same unique value already exists' };
    }
    return { type: 'https://funnel-lab.dev/problems/500', title: 'Internal error', status: 500 };
  }
}
