import { z } from 'zod';
import { FunnelDraft } from './funnel';

export const Role = z.enum(['owner', 'viewer']);
export type Role = z.infer<typeof Role>;

const slug = z
  .string()
  .min(2)
  .max(48)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'Use lowercase letters, digits and dashes');

// ---- auth ----

export const MagicLinkRequest = z.object({ email: z.email().max(254) });
export type MagicLinkRequest = z.infer<typeof MagicLinkRequest>;

export const MagicLinkVerify = z.object({ token: z.string().min(20).max(200) });
export type MagicLinkVerify = z.infer<typeof MagicLinkVerify>;

export const WorkspaceSummary = z.object({
  id: z.uuid(),
  name: z.string(),
  slug,
  role: Role,
  readOnly: z.boolean(),
});
export type WorkspaceSummary = z.infer<typeof WorkspaceSummary>;

export const Me = z.object({
  id: z.uuid(),
  email: z.email(),
  workspaces: z.array(WorkspaceSummary),
});
export type Me = z.infer<typeof Me>;

// ---- funnels ----

export const CreateFunnelRequest = z.object({
  name: z.string().min(1).max(80),
  slug,
});
export type CreateFunnelRequest = z.infer<typeof CreateFunnelRequest>;

export const UpdateFunnelRequest = z.object({
  name: z.string().min(1).max(80).optional(),
  draft: FunnelDraft.optional(),
  /** Optimistic locking: the revision the client edited. A stale one gets 409. */
  revision: z.number().int().min(0),
});
export type UpdateFunnelRequest = z.infer<typeof UpdateFunnelRequest>;

export const FunnelSummary = z.object({
  id: z.uuid(),
  name: z.string(),
  slug,
  revision: z.number().int(),
  publishedVersion: z.number().int().nullable(),
  hasUnpublishedChanges: z.boolean(),
  updatedAt: z.iso.datetime(),
});
export type FunnelSummary = z.infer<typeof FunnelSummary>;

export const FunnelDetail = FunnelSummary.extend({ draft: FunnelDraft });
export type FunnelDetail = z.infer<typeof FunnelDetail>;

export const PublishResult = z.object({ version: z.number().int(), publishedAt: z.iso.datetime() });
export type PublishResult = z.infer<typeof PublishResult>;

// ---- errors (RFC 9457) ----

export interface Problem {
  type: string;
  title: string;
  status: number;
  detail?: string;
  /** Field-level issues for validation errors. */
  issues?: { path: (string | number)[]; message: string }[];
}
