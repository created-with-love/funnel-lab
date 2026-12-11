import { z } from 'zod';

/**
 * Text that Postgres can store. A NUL character (`\u0000`) or a lone UTF-16 surrogate is valid JSON,
 * but Postgres rejects both (in `text` and in `jsonb`), so without this check they would surface as 500s.
 */
export const safeString = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[^\0\p{Cs}]*$/u, 'Must not contain NUL or invalid Unicode characters');

/** Largest value of a Postgres `integer` column (revisions, versions). */
export const MAX_INT4 = 2_147_483_647;
