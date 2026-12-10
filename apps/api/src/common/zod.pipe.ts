import { PipeTransform, UnprocessableEntityException } from '@nestjs/common';
import type { z } from 'zod';

/** Validates a request body against a shared zod contract. The same schema validates forms in the web app. */
export class ZodPipe<T extends z.ZodType> implements PipeTransform<unknown, z.infer<T>> {
  constructor(private readonly schema: T) {}

  transform(value: unknown): z.infer<T> {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new UnprocessableEntityException({
        title: 'Validation failed',
        issues: result.error.issues.map((i) => ({ path: i.path.map((p) => (typeof p === 'symbol' ? String(p) : p)), message: i.message })),
      });
    }
    return result.data;
  }
}
