import { z } from 'zod';
import { FunnelConfig, FunnelDraft } from './funnel';
import { MAX_INT4, safeString } from './strings';

export const Role = z.enum(['owner', 'viewer']);
export type Role = z.infer<typeof Role>;

const slug = z
  .string()
  .min(2)
  .max(48)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lowercase letters and digits, separated by single dashes');

/** Trimmed, so "  Quiz " and "Quiz" are the same name. */
const funnelName = z.string().trim().pipe(safeString(80).min(1, 'Enter a name'));

// ---- auth ----

/** The Cloudflare Turnstile token from the sign-in page. Required by the API only when Turnstile is configured. */
const turnstileToken = z.string().min(1).max(2048).optional();

export const MagicLinkRequest = z.object({ email: z.email().max(254), turnstileToken });
export type MagicLinkRequest = z.infer<typeof MagicLinkRequest>;

const password = z.string().min(8, 'Use at least 8 characters').max(128, 'Use at most 128 characters');

export const RegisterRequest = z.object({ email: z.email().max(254), password, turnstileToken });
export type RegisterRequest = z.infer<typeof RegisterRequest>;

/** No length rule on sign-in beyond a sane maximum: the rule is for new passwords. */
export const PasswordLoginRequest = z.object({ email: z.email().max(254), password: z.string().min(1).max(128), turnstileToken });
export type PasswordLoginRequest = z.infer<typeof PasswordLoginRequest>;

export const SandboxRequest = z.object({ turnstileToken }).default({});
export type SandboxRequest = z.infer<typeof SandboxRequest>;

/** Where to land after signing in: only admin pages ("/adminfoo" and "//evil.example" are not). */
export const AdminPath = z.string().max(200).regex(/^\/admin(\/[A-Za-z0-9._~\-/]*)?$/).refine((p) => !p.includes('//') && !/(^|\/)\.\.?(\/|$)/.test(p));

export const GoogleStartRequest = z.object({ turnstileToken, next: AdminPath.optional() });
export type GoogleStartRequest = z.infer<typeof GoogleStartRequest>;

/** Which ways in this deployment offers, so the sign-in page shows only the ones that work. */
export const AuthOptions = z.object({
  email: z.boolean(),
  google: z.boolean(),
  /** Public Turnstile site key; null when the bot check is off (development, tests). */
  turnstileSiteKey: z.string().nullable(),
});
export type AuthOptions = z.infer<typeof AuthOptions>;

export const MagicLinkVerify = z.object({ token: z.string().min(20).max(200) });
export type MagicLinkVerify = z.infer<typeof MagicLinkVerify>;

export const WorkspaceSummary = z.object({
  id: z.uuid(),
  name: z.string(),
  slug,
  role: Role,
  readOnly: z.boolean(),
  /** A personal demo sandbox, deleted after this time. Null for real workspaces. */
  expiresAt: z.string().nullable(),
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
  name: funnelName,
  slug,
  /** What to start from: the demo fitness quiz, or a blank question → email → paywall. */
  template: z.enum(['fitness', 'blank']).default('fitness'),
});
export type CreateFunnelRequest = z.infer<typeof CreateFunnelRequest>;

export const UpdateFunnelRequest = z
  .object({
    name: funnelName.optional(),
    draft: FunnelDraft.optional(),
    /** Optimistic locking: the revision the client edited. A stale one gets 409. */
    revision: z.number().int().min(0).max(MAX_INT4),
  })
  // A save with nothing in it would still bump the revision and flag "unpublished changes".
  .refine((body) => body.name !== undefined || body.draft !== undefined, { message: 'Nothing to update: send name or draft' });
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

export const FunnelDetail = FunnelSummary.extend({
  draft: FunnelDraft,
  /**
   * `firstStepSignature` of the live version (null if never published): the editor compares the draft with it to warn
   * before a publish that an active A/B test would refuse.
   */
  liveFirstStep: z.string().nullable(),
});
export type FunnelDetail = z.infer<typeof FunnelDetail>;

/** Publish what the author reviewed: a draft saved since then (e.g. in another tab) gets 409, not a silent go-live. */
/** A copy of a funnel: "Quiz (copy)" at /quiz-copy, or a test challenger "Quiz (variant B)" at /quiz-variant-b. */
export const DuplicateFunnelRequest = z.object({ as: z.enum(['copy', 'variant']).default('copy') });
export type DuplicateFunnelRequest = z.infer<typeof DuplicateFunnelRequest>;

export const PublishRequest = z.object({ revision: z.number().int().min(0).max(MAX_INT4) });
export type PublishRequest = z.infer<typeof PublishRequest>;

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

// ---- public (no auth) ----

/** What a visitor's browser gets: only the published, graph-validated config. Never the draft. */
export const PublicFunnel = z.object({
  funnelId: z.uuid(),
  workspace: slug,
  slug,
  version: z.number().int().min(1),
  config: FunnelConfig,
});
export type PublicFunnel = z.infer<typeof PublicFunnel>;
