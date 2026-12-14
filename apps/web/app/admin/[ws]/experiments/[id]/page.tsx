'use client';

import { UpdateExperimentRequest, type Experiment, type ExperimentCondition, type ExperimentMetric, type ExperimentVariant } from '@funnel-lab/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { AdminHeader } from '@/components/admin-header';
import { NumberInput } from '@/components/number-input';
import { audienceText, GroupTag, METRIC_TEXT, Results, SplitBar, StatusLabel } from '@/components/experiments/parts';
import { api, ApiError } from '@/lib/api';
import { isUuid, keys, useExperiment, useFunnels, useWorkspace } from '@/lib/queries';

const UTM_TAGS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
type Form = { name: string; traffic: number; variants: ExperimentVariant[]; conditions: ExperimentCondition[]; metric: ExperimentMetric };

const toForm = (e: Experiment): Form => ({
  name: e.name,
  traffic: e.traffic,
  variants: e.variants.map(({ key, funnelId, weight }) => ({ key, funnelId, weight })),
  conditions: e.conditions,
  metric: e.metric,
});

/** One A/B test: its results, start / pause / delete, and its settings (traffic share, groups, conditions). */
export default function ExperimentPage() {
  const { ws, id } = useParams<{ ws: string; id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { canEdit, workspace } = useWorkspace(ws);
  // The read-only demo shows the controls switched off (the banner offers an editable copy); other viewers see none.
  const showControls = canEdit || !!workspace?.readOnly;
  const { data: exp, error } = useExperiment(ws, id);
  const funnels = useFunnels(ws);
  const [form, setForm] = useState<Form | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  // The form follows the server until the user starts editing (the page refreshes every 30 s).
  const [dirty, setDirty] = useState(false);
  // Bumped when the form is reset from the server (save, discard): remounts the uncontrolled country field.
  const [resets, setResets] = useState(0);
  useEffect(() => {
    if (exp && !dirty) setForm(toForm(exp));
  }, [exp, dirty]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.experiments(ws) });
  const fail = (err: Error) => setMessage({ error: true, text: err.message });
  const save = useMutation({
    mutationFn: (body: UpdateExperimentRequest) => api<Experiment>(`/workspaces/${ws}/experiments/${id}`, { method: 'PATCH', body }),
    onSuccess: async (saved) => {
      // The response is the new state: put it in the cache first, so the form does not flash the old values.
      queryClient.setQueryData([...keys.experiments(ws), id], saved);
      setDirty(false);
      setResets((n) => n + 1);
      setMessage({ error: false, text: 'Saved' });
      await refresh();
    },
    onError: fail,
  });
  const act = useMutation({
    mutationFn: (action: 'start' | 'pause') => api<Experiment>(`/workspaces/${ws}/experiments/${id}/${action}`, { method: 'POST' }),
    onSuccess: () => setMessage(null),
    onError: fail,
    onSettled: refresh,
  });
  const end = useMutation({
    mutationFn: (winner: string) => api<Experiment>(`/workspaces/${ws}/experiments/${id}/end`, { method: 'POST', body: { winner } }),
    onSuccess: () => {
      setMessage(null);
      setEnding(false);
    },
    onError: fail,
    onSettled: refresh,
  });
  const [ending, setEnding] = useState(false); // the "End test" choice is open
  // A change from elsewhere (another tab ended or regrouped it) closes the choice: its groups may be stale.
  useEffect(() => setEnding(false), [exp?.status, exp?.run]);
  const remove = useMutation({
    mutationFn: () => api(`/workspaces/${ws}/experiments/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await refresh();
      router.push(`/admin/${ws}/experiments`);
    },
    onError: fail,
  });

  const notFound = !isUuid(id) || (error instanceof ApiError && error.status === 404);
  if (error || notFound) {
    return (
      <>
        <AdminHeader ws={ws} />
        <main className="container">
          <p className={notFound ? undefined : 'error'}>{notFound ? 'Not found: this test does not exist.' : error!.message}</p>
          <Link href={`/admin/${ws}/experiments`}>← A/B tests</Link>
        </main>
      </>
    );
  }
  if (!exp || !form) {
    return (
      <>
        <AdminHeader ws={ws} />
        <main className="container muted">Loading…</main>
      </>
    );
  }

  const started = exp.startedAt !== null;
  const editable = canEdit && exp.status !== 'running' && exp.status !== 'ended';
  const groupsEditable = editable;
  const total = form.variants.reduce((s, v) => s + v.weight, 0);
  const update = (patch: Partial<Form>) => {
    setDirty(true);
    setMessage(null);
    setForm({ ...form, ...patch });
  };
  const setVariant = (i: number, patch: Partial<ExperimentVariant>) => update({ variants: form.variants.map((v, j) => (j === i ? { ...v, ...patch } : v)) });
  /** With two groups the shares always add up: editing one sets the other to the rest of 100. */
  const setWeight = (i: number, value: number) => {
    const weight = Math.max(1, Math.min(99, Math.round(value))); // the schema's bounds: each group gets 1–99 %
    if (form.variants.length !== 2) return setVariant(i, { weight });
    update({ variants: form.variants.map((v, j) => ({ ...v, weight: j === i ? weight : 100 - weight })) });
  };
  const setCondition = (type: ExperimentCondition['type'], next: ExperimentCondition | null) =>
    update({ conditions: [...form.conditions.filter((c) => c.type !== type), ...(next ? [next] : [])] });
  const utm = form.conditions.find((c) => c.type === 'utm');
  const country = form.conditions.find((c) => c.type === 'country');
  const answer = form.conditions.find((c) => c.type === 'answer');

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = UpdateExperimentRequest.safeParse({ ...form, name: form!.name.trim(), mde: exp!.mde });
    if (!parsed.success) return setMessage({ error: true, text: parsed.error.issues[0]?.message ?? 'Check the settings' });
    const regrouped = JSON.stringify(parsed.data.variants) !== JSON.stringify(exp!.variants.map(({ key, funnelId, weight }) => ({ key, funnelId, weight })));
    if (started && regrouped && !confirm('New groups or shares start a new run: participants count from zero, and this run’s results move to “Earlier runs”. Continue?')) return;
    save.mutate(parsed.data);
  }

  return (
    <>
      <AdminHeader ws={ws} />
      <main className="container stack">
        <Link href={`/admin/${ws}/experiments`} className="small">
          ← A/B tests
        </Link>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="stack" style={{ gap: 4 }}>
            <h1 style={{ margin: 0 }}>{exp.name}</h1>
            <div className="row small muted">
              <StatusLabel status={exp.status} winner={exp.winner} />
              <span>· {exp.participants} participants</span>
              {exp.startedAt && <span>· since {new Date(exp.startedAt).toLocaleDateString()}</span>}
            </div>
          </div>
          {showControls && (
            <div className="row">
              {exp.status === 'ended' ? null : exp.status === 'running' ? (
                <button className="btn" disabled={!canEdit || act.isPending} onClick={() => act.mutate('pause')}>
                  ❚❚ Pause
                </button>
              ) : (
                <button className="btn btn-primary" disabled={!canEdit || act.isPending || dirty} title={dirty ? 'Save the settings first' : undefined} onClick={() => act.mutate('start')}>
                  ▶ {exp.status === 'draft' ? 'Start test' : 'Resume'}
                </button>
              )}
              {(exp.status === 'running' || exp.status === 'paused') && (
                <button className="btn" disabled={!canEdit} aria-expanded={ending} onClick={() => setEnding((v) => !v)}>
                  ■ End test…
                </button>
              )}
              {exp.status !== 'running' && (
                <button
                  className="btn"
                  style={{ color: 'var(--danger)' }}
                  disabled={!canEdit || remove.isPending}
                  onClick={() => confirm(`Delete "${exp.name}" and its results? This cannot be undone.`) && remove.mutate()}
                >
                  Delete
                </button>
              )}
            </div>
          )}
        </div>
        {message && (
          <p className={message.error ? 'error' : 'muted small'} role={message.error ? 'alert' : 'status'} style={{ margin: 0 }}>
            {message.text}
          </p>
        )}

        {ending && canEdit && (exp.status === 'running' || exp.status === 'paused') && <EndChoice exp={exp} busy={end.isPending || act.isPending} onEnd={(winner) => end.mutate(winner)} onCancel={() => setEnding(false)} />}
        {exp.status === 'ended' && <EndedNotice exp={exp} canEdit={canEdit} busy={end.isPending} onChange={(winner) => end.mutate(winner)} />}

        <section className="card stack" aria-labelledby="results">
          <h2 id="results" style={{ margin: 0, fontSize: '1.1rem' }}>
            Results{exp.history.length > 0 ? ` · run ${exp.run}` : ''}
          </h2>
          <Results exp={exp} />
        </section>

        {exp.history.length > 0 && (
          <section className="card stack" aria-labelledby="history">
            <h2 id="history" style={{ margin: 0, fontSize: '1.1rem' }}>Earlier runs</h2>
            <p className="muted small" style={{ margin: 0 }}>Each run had its own groups or shares, so their numbers are kept apart rather than added up.</p>
            {exp.history.map((h) => (
              <details key={h.run}>
                <summary>
                  Run {h.run} · {new Date(h.startedAt).toLocaleDateString()} – {new Date(h.endedAt).toLocaleDateString()} ·{' '}
                  {h.variants.map((v) => `${v.key} ${v.weight}%`).join(' / ')} · {h.results.variants.reduce((n, v) => n + v.visitors, 0)} participants
                </summary>
                <Results exp={{ ...exp, status: 'ended', variants: h.variants, results: h.results }} archived />
              </details>
            ))}
          </section>
        )}

        <form className="card stack" onSubmit={submit} aria-labelledby="settings">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2 id="settings" style={{ margin: 0, fontSize: '1.1rem' }}>Settings</h2>
            {canEdit && exp.status === 'running' && <span className="notice">Pause the test to edit it</span>}
          </div>
          <fieldset disabled={!editable} className="stack" style={{ border: 0, margin: 0, padding: 0, gap: 20 }}>
            <label>
              Name
              <input className="input" value={form.name} onChange={(e) => update({ name: e.target.value })} />
            </label>

            <label>
              Primary metric
              <select
                className="input"
                value={form.metric}
                disabled={started}
                title={started ? 'Chosen before the start: new groups begin a new run, where it can change' : undefined}
                onChange={(e) => update({ metric: e.target.value as ExperimentMetric })}
              >
                {(Object.keys(METRIC_TEXT) as ExperimentMetric[]).map((m) => (
                  <option key={m} value={m}>{METRIC_TEXT[m]}</option>
                ))}
              </select>
              <span className="muted small" style={{ display: 'block', fontWeight: 400, marginTop: 4 }}>
                What decides the test: the comparison with A and the sample size use it. Choose before the start; switching to
                whichever metric looks best afterwards makes chance results look real.
              </span>
            </label>

            <div className="stack" style={{ gap: 6 }}>
              <label htmlFor="traffic" style={{ display: 'block' }}>
                Traffic in the test: <b>{form.traffic}%</b>
              </label>
              <div className="row">
                <input id="traffic" type="range" min={1} max={100} value={form.traffic} onChange={(e) => update({ traffic: Number(e.target.value) })} style={{ flex: 1 }} />
                <NumberInput className="input" min={1} max={100} aria-label="Traffic in the test, percent" value={form.traffic} onChange={(n) => n !== undefined && update({ traffic: Math.max(1, Math.min(100, Math.round(n))) })} style={{ width: 80 }} />
              </div>
              <p className="muted small" style={{ margin: 0 }}>
                Of the visitors who match the conditions, this share takes part. The rest stay in the entry funnel and are not counted.
              </p>
            </div>

            <div className="stack" style={{ gap: 8 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong>Groups</strong>
                {started && exp.status !== 'ended' && (
                  <span className="muted small">
                    To roll out gradually, raise <b>Traffic in the test</b>: results are kept. New groups or shares start a new run.
                  </span>
                )}
              </div>
              <SplitBar variants={form.variants.map((v) => ({ ...v, funnel: null }))} />
              {form.variants.map((v, i) => (
                <div key={v.key} className="row" style={{ flexWrap: 'nowrap' }}>
                  <GroupTag index={i} />
                  <select
                    className="input"
                    aria-label={`Group ${v.key} funnel`}
                    disabled={!groupsEditable}
                    value={v.funnelId}
                    onChange={(e) => setVariant(i, { funnelId: e.target.value })}
                    style={{ flex: 1 }}
                  >
                    {(funnels.data ?? []).filter((f) => f.id === v.funnelId || !form.variants.some((o) => o.funnelId === f.id)).map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                        {i === 0 ? ' (entry)' : ''}
                        {f.publishedVersion ? '' : ' · not published'}
                      </option>
                    ))}
                  </select>
                  <NumberInput
                    className="input"
                    min={1}
                    max={99}
                    aria-label={`Group ${v.key} share, percent`}
                    disabled={!groupsEditable}
                    value={v.weight}
                    onChange={(n) => n !== undefined && setWeight(i, n)}
                    style={{ width: 80 }}
                  />
                  <span className="muted">%</span>
                  {groupsEditable && i >= 2 && (
                    <button type="button" className="btn" aria-label={`Remove group ${v.key}`} onClick={() => update({ variants: form.variants.filter((_, j) => j !== i).map((g, j) => ({ ...g, key: 'ABCD'[j]! })) })}>
                      ✕
                    </button>
                  )}
                </div>
              ))}
              <div className="row small" style={{ justifyContent: 'space-between' }}>
                <span className={total === 100 ? 'muted' : 'error'}>Total: {total}%{total === 100 ? '' : ' (must be 100%)'}</span>
                {groupsEditable && form.variants.length < 4 && (
                  <AddGroup
                    ws={ws}
                    taken={form.variants.map((v) => v.funnelId)}
                    funnels={funnels.data ?? []}
                    onAdd={(funnelId) => {
                      const share = Math.floor(100 / (form.variants.length + 1));
                      const variants = [...form.variants, { key: 'ABCD'[form.variants.length]!, funnelId, weight: share }];
                      variants[0] = { ...variants[0]!, weight: 100 - share * (variants.length - 1) };
                      variants.slice(1).forEach((g, j) => (variants[j + 1] = { ...g, weight: share }));
                      update({ variants });
                    }}
                  />
                )}
              </div>
              <p className="muted small" style={{ margin: 0 }}>
                Group A is the entry funnel. After its first step, groups B–D continue in their own funnel from the second step.
              </p>
            </div>

            <div className="stack" style={{ gap: 10 }}>
              <strong>Who enters the test</strong>
              <p className="muted small" style={{ margin: 0 }}>All conditions must hold. Without conditions, every visitor who allowed analytics can take part.</p>

              <Condition label="UTM tag" on={!!utm} onToggle={(on) => setCondition('utm', on ? { type: 'utm', param: 'utm_source', value: '' } : null)}>
                {utm && (
                  <div className="row">
                    <select className="input" aria-label="UTM tag" value={utm.param} onChange={(e) => setCondition('utm', { ...utm, param: e.target.value })} style={{ width: 160 }}>
                      {UTM_TAGS.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                    <span>=</span>
                    <input className="input" aria-label="UTM value" placeholder="e.g. test" value={utm.value} onChange={(e) => setCondition('utm', { ...utm, value: e.target.value })} style={{ flex: 1 }} />
                  </div>
                )}
              </Condition>

              <Condition label="Country" on={!!country} onToggle={(on) => setCondition('country', on ? { type: 'country', countries: ['US'] } : null)}>
                {country && (
                  <input
                    className="input"
                    key={resets}
                    aria-label="Country codes"
                    placeholder="US, CA"
                    defaultValue={country.countries.join(', ')}
                    onChange={(e) =>
                      setCondition('country', {
                        type: 'country',
                        countries: e.target.value.toUpperCase().split(/[\s,]+/).filter(Boolean),
                      })
                    }
                  />
                )}
              </Condition>

              <Condition
                label="Answer on the first step"
                on={!!answer}
                disabled={!exp.entryStep || exp.entryStep.options.length === 0}
                hint={!exp.entryStep || exp.entryStep.options.length === 0 ? 'The entry funnel’s first step has no options' : undefined}
                onToggle={(on) => setCondition('answer', on ? { type: 'answer', optionIds: [exp.entryStep!.options[0]!.id] } : null)}
              >
                {answer && exp.entryStep && (
                  <div className="stack" style={{ gap: 4 }}>
                    <span className="muted small">“{exp.entryStep.title}” is any of:</span>
                    {exp.entryStep.options.map((o) => (
                      <label key={o.id} className="row small" style={{ gap: 8 }}>
                        <input
                          type="checkbox"
                          checked={answer.optionIds.includes(o.id)}
                          onChange={(e) => {
                            const optionIds = e.target.checked ? [...answer.optionIds, o.id] : answer.optionIds.filter((x) => x !== o.id);
                            setCondition('answer', optionIds.length ? { type: 'answer', optionIds } : null);
                          }}
                        />
                        {o.label}
                      </label>
                    ))}
                  </div>
                )}
              </Condition>
            </div>
          </fieldset>

          {showControls && exp.status !== 'running' && (
            <div className="row">
              <button className="btn btn-primary" disabled={!editable || !dirty || save.isPending}>
                Save settings
              </button>
              {dirty && (
                <button type="button" className="btn" onClick={() => { setDirty(false); setResets((n) => n + 1); setMessage(null); }}>
                  Discard changes
                </button>
              )}
              <span className="muted small">{audienceText(form)} take part</span>
            </div>
          )}
        </form>
      </main>
    </>
  );
}

function Condition({ label, on, onToggle, disabled, hint, children }: { label: string; on: boolean; onToggle: (on: boolean) => void; disabled?: boolean; hint?: string; children: React.ReactNode }) {
  return (
    <div className="stack" style={{ gap: 8, padding: 12, border: '1px solid var(--border)', borderRadius: 8, background: on ? 'var(--surface)' : 'var(--bg)' }}>
      <label className="row" style={{ gap: 8 }}>
        <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => onToggle(e.target.checked)} />
        <span style={{ fontWeight: 600 }}>{label}</span>
        {hint && <span className="muted small">· {hint}</span>}
      </label>
      {children}
    </div>
  );
}

function AddGroup({ taken, funnels, onAdd }: { ws: string; taken: string[]; funnels: { id: string; name: string }[]; onAdd: (funnelId: string) => void }) {
  const free = funnels.filter((f) => !taken.includes(f.id));
  if (free.length === 0) return <span className="muted">Create another funnel to add a group</span>;
  return (
    <select className="input" aria-label="Add a group" value="" onChange={(e) => e.target.value && onAdd(e.target.value)} style={{ width: 'auto' }}>
      <option value="">+ Add group…</option>
      {free.map((f) => (
        <option key={f.id} value={f.id}>{f.name}</option>
      ))}
    </select>
  );
}

/** Ending a test: keep the entry funnel, or send everyone who answers the first step to a group's funnel. */
function EndChoice({ exp, busy, onEnd, onCancel }: { exp: Experiment; busy: boolean; onEnd: (winner: string) => void; onCancel: () => void }) {
  const [winner, setWinner] = useState('A');
  return (
    <section className="card stack" aria-labelledby="end-title">
      <h2 id="end-title" style={{ margin: 0, fontSize: '1.1rem' }}>End the test</h2>
      <p className="muted small" style={{ margin: 0 }}>Results are kept as they are now. You can change this choice later.</p>
      <fieldset className="stack" style={{ border: 0, margin: 0, padding: 0, gap: 8 }}>
        <legend className="sr-only">What happens to the traffic</legend>
        {exp.variants.map((v, i) => (
          <label key={v.key} className="row" style={{ gap: 8, fontWeight: 400 }}>
            <input type="radio" name="winner" value={v.key} checked={winner === v.key} onChange={() => setWinner(v.key)} />
            <GroupTag index={i} />
            {v.key === 'A' ? (
              <span>Keep the entry funnel: <b>{v.funnel?.name ?? 'deleted funnel'}</b> goes on as before</span>
            ) : (
              <span>Ship <b>{v.funnel?.name ?? 'deleted funnel'}</b>: everyone who answers the first step continues there</span>
            )}
          </label>
        ))}
      </fieldset>
      {winner !== 'A' && exp.participants < 100 && (
        <p className="notice" role="alert" style={{ margin: 0 }}>
          ⚠ Only {exp.participants} participant{exp.participants === 1 ? '' : 's'} so far: shipping {winner} rests on almost no data. Keeping the entry
          funnel is the safe choice until the test has run.
        </p>
      )}
      <div className="row">
        <button className="btn btn-primary" disabled={busy} onClick={() => onEnd(winner)}>{busy ? 'Ending…' : 'End test'}</button>
        <button className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </section>
  );
}

/** What an ended test does now, and a way to change it (ship another group, or stop shipping). */
function EndedNotice({ exp, canEdit, busy, onChange }: { exp: Experiment; canEdit: boolean; busy: boolean; onChange: (winner: string) => void }) {
  const shipped = exp.variants.find((v) => v.key === exp.winner);
  return (
    <div className="notice row" style={{ justifyContent: 'space-between' }}>
      <span role="status">
        Ended {exp.endedAt ? new Date(exp.endedAt).toLocaleDateString() : ''}.{' '}
        {shipped ? (
          <>Everyone who answers the first step now continues in <b>{shipped.funnel?.name ?? 'a deleted funnel'}</b> (group {shipped.key}); they are not counted.</>
        ) : (
          <>The entry funnel goes on as before.</>
        )}
      </span>
      {canEdit && (
        <span className="row" style={{ gap: 6 }}>
          {shipped && <button className="btn btn-small" disabled={busy} onClick={() => onChange('A')}>Stop shipping</button>}
          {exp.variants.filter((v) => v.key !== 'A' && v.key !== exp.winner).map((v) => (
            <button key={v.key} className="btn btn-small" disabled={busy} onClick={() => onChange(v.key)}>Ship {v.key}</button>
          ))}
        </span>
      )}
    </div>
  );
}
