'use client';

import { CreateFunnelRequest, firstStepSignature, FunnelDraft, validateFunnelGraph, type FunnelDetail, type GraphIssue, type PublishResult } from '@funnel-lab/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { AdminHeader } from '@/components/admin-header';
import { CopyActions } from '@/components/funnel-editor/copy-actions';
import { FunnelTestsCard } from '@/components/funnel-editor/funnel-tests';
import { JsonEditor, lineOfPath, syntaxErrorLine } from '@/components/funnel-editor/json-editor';
import editor from '@/components/funnel-editor/funnel-editor.module.css';
import { StepForm } from '@/components/funnel-editor/step-form';
import { StepPreview } from '@/components/funnel-editor/step-preview';
import { ReportCard } from '@/components/funnel-editor/report';
import { ThankYouForm } from '@/components/funnel-editor/thank-you-form';
import { VersionsCard } from '@/components/funnel-editor/versions';
import { api, ApiError } from '@/lib/api';
import { isUuid, keys, useExperiments, useFunnel, useWorkspace } from '@/lib/queries';
import { useUnsavedChanges } from '@/lib/use-unsaved-changes';

type Check =
  | { kind: 'json'; message: string }
  | { kind: 'shape'; json: unknown; issues: GraphIssue[] }
  | { kind: 'graph'; draft: FunnelDraft; issues: GraphIssue[] };

/** Runs the same checks as the API: JSON → shape (can be saved) → graph (can be published). */
function check(text: string): Check {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return { kind: 'json', message: (e as Error).message };
  }
  const parsed = FunnelDraft.safeParse(json);
  if (!parsed.success) {
    return { kind: 'shape', json, issues: parsed.error.issues.map((i) => ({ path: i.path.map((p) => (typeof p === 'symbol' ? String(p) : p)), message: i.message })) };
  }
  return { kind: 'graph', draft: parsed.data, issues: validateFunnelGraph(parsed.data) };
}

const formatPath = (path: (string | number)[]) => path.join('.') || 'config';

/**
 * The form edits the JSON even while it breaks a rule (an empty title, say), as long as the parts it reads are there:
 * otherwise clearing one field would make the whole form disappear.
 */
function formable(json: unknown): json is FunnelDraft {
  if (typeof json !== 'object' || json === null) return false;
  const d = json as Record<string, unknown>;
  const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  // Text the form renders: a string, or missing (an object would crash React).
  const text = (v: unknown) => v === undefined || typeof v === 'string';
  const textsOf = (o: Record<string, unknown>, ...keys: string[]) => keys.every((k) => text(o[k]));
  if (!Array.isArray(d['steps']) || !Array.isArray(d['routes']) || !obj(d['theme']) || !text(d['theme']['primary'])) return false;
  if (!d['routes'].every((r) => obj(r) && typeof r['from'] === 'string' && typeof r['to'] === 'string' && (r['when'] === undefined || (obj(r['when']) && typeof r['when']['optionId'] === 'string')))) return false;
  return d['steps'].every((step: unknown) => {
    if (!obj(step) || typeof step['id'] !== 'string' || !textsOf(step, 'title', 'body', 'image', 'consentText')) return false;
    if (step['type'] === 'single' || step['type'] === 'multi') {
      return Array.isArray(step['options']) && step['options'].every((o) => obj(o) && typeof o['id'] === 'string' && textsOf(o, 'label'));
    }
    if (step['type'] === 'paywall') {
      return Array.isArray(step['plans']) && step['plans'].every((p) => obj(p) && typeof p['priceCents'] === 'number' && textsOf(p, 'title', 'currency', 'interval'))
        && (step['copy'] === undefined || (obj(step['copy']) && Object.values(step['copy']).every((v) => typeof v === 'string')));
    }
    return ['info', 'email'].includes(step['type'] as string);
  });
}

const JSON_OPEN_KEY = 'fl_json_open';

function Editor({ ws, funnel, canEdit, onReload }: { ws: string; funnel: FunnelDetail; canEdit: boolean; onReload: () => Promise<void> }) {
  const queryClient = useQueryClient();
  // The copy this editor started from. Background refetches update `funnel` (badges), but the lock and the
  // dirty check must use the revision the user is actually editing, or a refetch would hide a conflict.
  const [base, setBase] = useState(funnel);
  const stale = funnel.revision !== base.revision;
  const [name, setName] = useState(funnel.name);
  const [text, setText] = useState(() => JSON.stringify(funnel.draft, null, 2));
  const [message, setMessage] = useState<{ tone: 'error' | 'ok'; text: string; issues?: GraphIssue[] } | null>(null);
  const [conflict, setConflict] = useState(false);
  const [step, setStep] = useState(0); // the step open in the form
  // The JSON is for power users: closed by default, the choice kept in this browser (read after mount: no SSR mismatch).
  const [jsonOpen, setJsonOpen] = useState(false);
  useEffect(() => {
    try {
      setJsonOpen(localStorage.getItem(JSON_OPEN_KEY) === '1');
    } catch {
      // storage blocked: closed
    }
  }, []);
  const toggleJson = () => {
    setJsonOpen((open) => {
      try {
        localStorage.setItem(JSON_OPEN_KEY, open ? '0' : '1');
      } catch {
        // storage blocked: only this page remembers
      }
      return !open;
    });
  };
  const result = useMemo(() => check(text), [text]);
  // Same rule as the API (trimmed, 1–80 characters), checked before a round trip to a 422.
  const nameCheck = CreateFunnelRequest.shape.name.safeParse(name);
  const nameError = nameCheck.success ? null : nameCheck.error.issues[0]?.message ?? 'Invalid name';
  const dirty = name.trim() !== base.name || text !== JSON.stringify(base.draft, null, 2);
  useUnsavedChanges(dirty && canEdit);
  // Any edit makes the last status line ("Saved", a publish error) stale: it would sit next to new problems.
  const editText = (next: string) => {
    setText(next);
    setMessage(null);
  };

  // A running or paused test (or an ended one that ships its winner) shares this funnel's first step with its other
  // funnels, and the API refuses to publish a different one (id, type, answer ids). Same query as the tests card.
  const tests = useExperiments(ws);
  // An ended test routes only through its entry funnel (A) and the winner it ships.
  const routed = (t: NonNullable<typeof tests.data>[number]) =>
    t.status === 'running' || t.status === 'paused' ? t.variants : t.status === 'ended' && t.winner ? t.variants.filter((v) => v.key === 'A' || v.key === t.winner) : [];
  const lockingTest = (tests.data ?? []).find((t) => routed(t).some((v) => v.funnelId === funnel.id));
  const draftFirst = result.kind === 'graph' ? firstStepSignature(result.draft) : null;
  const firstStepLocked = !!lockingTest && funnel.liveFirstStep !== null && draftFirst !== null && draftFirst !== funnel.liveFirstStep;

  const save = useMutation({
    mutationFn: (draft: FunnelDraft) =>
      api<FunnelDetail>(`/workspaces/${ws}/funnels/${funnel.id}`, { method: 'PATCH', body: { name: name.trim(), draft, revision: base.revision } }),
    onSuccess: (updated) => {
      queryClient.setQueryData(keys.funnel(ws, funnel.id), updated);
      setBase(updated);
      // The server returns the normalised draft (zod defaults filled in): show exactly what is stored.
      setText(JSON.stringify(updated.draft, null, 2));
      setName(updated.name);
      void queryClient.invalidateQueries({ queryKey: keys.funnels(ws), exact: true }); // not the detail we just set
      setMessage({ tone: 'ok', text: 'Saved' });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) {
        setMessage(null); // the conflict notice replaces any earlier status line
        setConflict(true);
      } else setMessage({ tone: 'error', text: err.message, issues: err instanceof ApiError ? err.problem.issues : undefined });
    },
  });

  const publish = useMutation({
    mutationFn: () => api<PublishResult>(`/workspaces/${ws}/funnels/${funnel.id}/publish`, { method: 'POST', body: { revision: base.revision } }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: keys.funnel(ws, funnel.id) });
      void queryClient.invalidateQueries({ queryKey: keys.funnels(ws), exact: true });
      setMessage({ tone: 'ok', text: `Published version ${res.version}` });
    },
    onError: (err) => {
      setMessage({ tone: 'error', text: err.message, issues: err instanceof ApiError ? err.problem.issues : undefined });
      // A 409 here usually means another tab published first: refresh the badges and the Publish button.
      if (err instanceof ApiError && err.status === 409) void queryClient.invalidateQueries({ queryKey: keys.funnel(ws, funnel.id) });
    },
  });

  const reload = onReload;

  const canSave = canEdit && dirty && !nameError && result.kind === 'graph' && !save.isPending;
  const canPublish = canEdit && !dirty && !stale && funnel.hasUnpublishedChanges && result.kind === 'graph' && result.issues.length === 0 && !firstStepLocked && !publish.isPending;
  const issues = result.kind === 'json' ? [{ path: [], message: `Invalid JSON: ${result.message}` }] : result.issues;
  // Where the problems are: lines to highlight in the JSON, steps to flag in the form.
  const errorLines = useMemo(() => {
    if (result.kind === 'json') {
      const line = syntaxErrorLine(text, result.message);
      return new Set(line ? [line] : []);
    }
    return new Set(result.issues.map((i) => lineOfPath(text, i.path)).filter((l): l is number => l !== null));
  }, [result, text]);
  const badSteps = new Set(issues.filter((i) => i.path[0] === 'steps' && typeof i.path[1] === 'number').map((i) => i.path[1] as number));
  const formDraft = result.kind === 'graph' ? result.draft : result.kind === 'shape' && formable(result.json) ? result.json : null;
  const showJson = jsonOpen || !formDraft;
  const status =
    result.kind === 'json'
      ? { ok: false, text: 'Not valid JSON' }
      : result.kind === 'shape'
        ? { ok: false, text: `${issues.length} problem${issues.length === 1 ? '' : 's'}: cannot be saved` }
        : issues.length > 0
          ? { ok: false, text: `Valid JSON · ${issues.length} graph problem${issues.length === 1 ? '' : 's'}: can be saved, not published` }
          : { ok: true, text: 'Valid: ready to publish' };

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="row">
          <Link href={`/admin/${ws}`} className="small">← Funnels</Link>
          <span className="muted small" title="Draft revision: goes up with every saved change (two tabs cannot overwrite each other)">
            /{funnel.slug} · {funnel.revision === 0 ? 'no edits saved yet' : `${funnel.revision} saved edit${funnel.revision === 1 ? '' : 's'}`}
          </span>
          {funnel.publishedVersion ? <span className="badge badge-ok">v{funnel.publishedVersion} live</span> : <span className="badge">never published</span>}
          {funnel.publishedVersion && (
            <a className="small" href={`/${ws}/${funnel.slug}`} target="_blank" rel="noopener">Open live funnel ↗</a>
          )}
          {funnel.publishedVersion && funnel.hasUnpublishedChanges && <span className="badge badge-warn">unpublished changes</span>}
        </div>
        <div className="row">
          {canEdit && <CopyActions ws={ws} funnel={funnel} dirty={dirty} />}
          <button className="btn" disabled={!canSave} onClick={() => result.kind === 'graph' && save.mutate(result.draft)}>
            {save.isPending ? 'Saving…' : 'Save draft'}
          </button>
          <button
            className="btn btn-primary"
            disabled={!canPublish}
            title={firstStepLocked ? 'The first step is used by an A/B test' : dirty ? 'Save the draft first' : undefined}
            onClick={() => publish.mutate()}
          >
            {publish.isPending ? 'Publishing…' : 'Publish'}
          </button>
        </div>
      </div>

      {!canEdit && <p className="notice">You can look around, but this workspace is read-only for you.</p>}
      {firstStepLocked && lockingTest && (
        <p className="notice" role="alert">
          Publishing is blocked while the test <Link href={`/admin/${ws}/experiments/${lockingTest.id}`}>{lockingTest.name}</Link> uses this
          funnel: its first step (step id, type or answer ids) differs from the live version. Pause and delete the test, or undo the
          first-step change. Wording (the question and the answer labels) can change freely.
        </p>
      )}
      {(conflict || stale) && (
        <p className="notice" role="alert">
          Someone else saved this funnel while you were editing. <button className="btn" onClick={reload}>Load their version</button> (your unsaved changes will be lost)
        </p>
      )}
      {message && (
        <div className={message.tone === 'error' ? 'error' : 'small'} role="status" style={message.tone === 'ok' ? { color: 'var(--success)' } : undefined}>
          {message.text}
          {message.issues && (
            <ul>
              {message.issues.map((i, n) => <li key={n}><code>{formatPath(i.path)}</code>: {i.message}</li>)}
            </ul>
          )}
        </div>
      )}

      <div className="row" style={{ alignItems: 'stretch' }}>
        {/* Never published: no views to show, and the tests card takes the whole row instead of leaving a gap. */}
        {funnel.publishedVersion !== null && (
          <div style={{ flex: '1 1 320px' }}>
            <ReportCard ws={ws} id={funnel.id} />
          </div>
        )}
        <div style={{ flex: '1 1 320px' }}>
          <FunnelTestsCard ws={ws} funnelId={funnel.id} canEdit={canEdit} />
        </div>
      </div>

      <label className="card">
        Name
        <input className="input" value={name} readOnly={!canEdit} aria-invalid={!!nameError} aria-describedby="name-error" onChange={(e) => {
            setName(e.target.value);
            setMessage(null);
          }} />
      </label>
      {nameError && <p id="name-error" className="error" style={{ margin: '-8px 0 0' }}>{nameError}</p>}

      <div className={`${editor.layout} ${showJson ? '' : editor.layoutNoJson}`}>
        {showJson && <div className="card stack">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h3 style={{ margin: 0 }}>Config (JSON)</h3>
            {/* A syntax error keeps it open: the form cannot show a config it cannot read. */}
            {formDraft && (
              <button className="btn btn-small" aria-expanded="true" onClick={toggleJson}>
                Hide JSON config
              </button>
            )}
          </div>
          <JsonEditor text={text} onChange={editText} readOnly={!canEdit} errorLines={errorLines} status={status} />
          {issues.length > 0 && (
            <ul className="small" style={{ margin: 0, paddingLeft: 18 }} aria-label="Problems">
              {issues.map((i, n) => (
                <li key={n} className="error"><code>{formatPath(i.path)}</code>{lineOfPath(text, i.path) && result.kind !== 'json' ? ` (line ${lineOfPath(text, i.path)})` : ''}: {i.message}</li>
              ))}
            </ul>
          )}
        </div>}
        <div className="card stack">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h3 style={{ margin: 0 }}>Fields</h3>
            {!showJson && (
              <span className="row" style={{ gap: 8 }}>
                {issues.length > 0 && <span className="error small">{issues.length} problem{issues.length === 1 ? '' : 's'} in the config</span>}
                <button className="btn btn-small" aria-expanded="false" onClick={toggleJson}>
                  Show JSON config
                </button>
              </span>
            )}
          </div>
          {formDraft ? (
            <StepForm draft={formDraft} readOnly={!canEdit} badSteps={badSteps} selected={step} onSelect={setStep} onChange={(d) => editText(JSON.stringify(d, null, 2))} />
          ) : (
            <p className="muted small" style={{ margin: 0 }}>Fix the JSON to edit it field by field here.</p>
          )}
        </div>
        <div className={`card stack ${editor.sticky}`}>
          <h3 style={{ margin: 0 }}>Preview · step {Math.min(step, (formDraft?.steps.length ?? 1) - 1) + 1}</h3>
          {formDraft ? <StepPreview draft={formDraft} index={step} /> : <p className="muted small" style={{ margin: 0 }}>Shows up once the JSON is valid.</p>}
        </div>
      </div>

      <div className="row" style={{ alignItems: 'stretch' }}>
        <div className="card stack" style={{ flex: '1 1 420px' }}>
          <h3 style={{ margin: 0 }}>Thank-you page</h3>
          <p className="muted small" style={{ margin: 0 }}>Shown after the payment provider confirms the purchase.</p>
          {formDraft ? (
            <ThankYouForm draft={formDraft} readOnly={!canEdit} onChange={(d) => editText(JSON.stringify(d, null, 2))} />
          ) : (
            <p className="muted small" style={{ margin: 0 }}>Fix the JSON above to edit it here.</p>
          )}
        </div>
        <div style={{ flex: '1 1 320px' }}>
          <VersionsCard
            ws={ws}
            id={funnel.id}
            dirty={stale || conflict ? 'stale' : dirty}
            canEdit={canEdit}
            onLoad={(draft, version) => {
              setText(JSON.stringify(draft, null, 2));
              setStep(0);
              setMessage({ tone: 'ok', text: `Version ${version} loaded into the editor: review it, then Save draft to keep it (Publish makes it live).` });
            }}
          />
        </div>
      </div>
    </div>
  );
}

export default function FunnelPage() {
  const { ws, id } = useParams<{ ws: string; id: string }>();
  const { canEdit } = useWorkspace(ws);
  const funnel = useFunnel(ws, id);
  const queryClient = useQueryClient();
  // Bumped after a conflict: remounts the editor so its local state is rebuilt from the latest server copy.
  const [generation, setGeneration] = useState(0);
  const reload = async () => {
    await queryClient.refetchQueries({ queryKey: keys.funnel(ws, id) });
    setGeneration((g) => g + 1);
  };
  const notFound = !isUuid(id) || (funnel.error instanceof ApiError && funnel.error.status === 404);

  return (
    <>
      <AdminHeader ws={ws} wide />
      <main className="container" style={{ maxWidth: 1480 }}>
        {notFound ? (
          <div className="stack">
            {/* The API's 404 says what is missing (the workspace or the funnel); a mangled id never reaches it. */}
            <p>{isUuid(id) && funnel.error ? funnel.error.message : 'Not found: this funnel does not exist, or the link is broken.'}</p>
            <Link href={`/admin/${ws}`}>← Funnels</Link>
          </div>
        ) : (
          <>
            {funnel.isPending && <p className="muted">Loading…</p>}
            {funnel.error && <p className="error">{funnel.error.message}</p>}
          </>
        )}
        {funnel.data && <Editor key={generation} ws={ws} funnel={funnel.data} canEdit={canEdit} onReload={reload} />}
      </main>
    </>
  );
}
