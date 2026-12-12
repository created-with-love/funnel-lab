import type { FunnelDraft } from './funnel';

/** Starting point for a new funnel and the seed for the demo workspace. */
export const fitnessQuizTemplate: FunnelDraft = {
  theme: { primary: '#4f46e5', radius: 12 },
  steps: [
    {
      id: 'goal',
      type: 'single',
      title: 'What is your main goal?',
      options: [
        { id: 'lose-weight', label: 'Lose weight' },
        { id: 'build-muscle', label: 'Build muscle' },
        { id: 'feel-better', label: 'Feel more energetic' },
      ],
    },
    {
      id: 'weight-info',
      type: 'info',
      title: 'Small steps beat big plans',
      body: 'People who track two short workouts a week keep the habit three times longer than those who start with daily sessions.',
    },
    {
      id: 'focus',
      type: 'multi',
      title: 'Which areas do you want to focus on?',
      max: 3,
      options: [
        { id: 'arms', label: 'Arms' },
        { id: 'core', label: 'Core' },
        { id: 'legs', label: 'Legs' },
        { id: 'back', label: 'Back' },
      ],
    },
    {
      id: 'time',
      type: 'single',
      title: 'How much time can you spend per workout?',
      options: [
        { id: 'short', label: '10–15 minutes' },
        { id: 'medium', label: '20–30 minutes' },
        { id: 'long', label: '45+ minutes' },
      ],
    },
    { id: 'email', type: 'email', title: 'Where should we send your plan?', consentText: 'We will only email you about your plan.' },
    {
      id: 'paywall',
      type: 'paywall',
      title: 'Your personal plan is ready',
      plans: [
        { id: 'weekly', title: '1 week', priceCents: 699, currency: 'USD', interval: 'week', trialDays: 0, highlighted: false },
        { id: 'monthly', title: '1 month', priceCents: 1999, currency: 'USD', interval: 'month', trialDays: 7, highlighted: true },
        { id: 'yearly', title: '12 months', priceCents: 7999, currency: 'USD', interval: 'year', trialDays: 7, highlighted: false },
      ],
      copy: { headline: 'Get your plan and start today', cta: 'Start my plan' },
    },
  ],
  routes: [
    { from: 'goal', to: 'weight-info', when: { optionId: 'lose-weight' } },
    { from: 'goal', to: 'focus' },
    { from: 'weight-info', to: 'focus' },
    { from: 'focus', to: 'time' },
    { from: 'time', to: 'email' },
    { from: 'email', to: 'paywall' },
  ],
};

/**
 * The demo's A/B challenger: the same first step (a test needs it), then straight to the email and a paywall with
 * different copy and colour. "Does a shorter quiz sell better?" is a classic funnel test.
 */
export const shortFitnessQuizTemplate: FunnelDraft = {
  theme: { primary: '#0f766e', radius: 14 },
  steps: [
    fitnessQuizTemplate.steps[0]!,
    { id: 'email', type: 'email', title: 'Where should we send your plan?', consentText: 'We will only email you about your plan.' },
    {
      ...(fitnessQuizTemplate.steps.find((s) => s.type === 'paywall') as Extract<FunnelDraft['steps'][number], { type: 'paywall' }>),
      title: 'Your 10-minute plan is ready',
      copy: { headline: 'Short workouts, real results. Start free today', cta: 'Start my free plan' },
    },
  ],
  routes: [
    { from: 'goal', to: 'email' },
    { from: 'email', to: 'paywall' },
  ],
};

/**
 * The smallest funnel that can be published: one question, the email step and a paywall. For building something that
 * is not a fitness quiz without first deleting the fitness quiz.
 */
export const blankTemplate: FunnelDraft = {
  theme: { primary: '#4f46e5', radius: 12 },
  steps: [
    { id: 'question', type: 'single', title: 'Your first question', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] },
    { id: 'email', type: 'email', title: 'Where should we send your results?' },
    {
      id: 'paywall',
      type: 'paywall',
      title: 'Your plan is ready',
      plans: [{ id: 'monthly', title: '1 month', priceCents: 999, currency: 'USD', interval: 'month', trialDays: 7, highlighted: true }],
      copy: { headline: 'Start today', cta: 'Start my plan' },
    },
  ],
  routes: [
    { from: 'question', to: 'email' },
    { from: 'email', to: 'paywall' },
  ],
};

/** What a new funnel can start from. */
export const FUNNEL_TEMPLATES = { fitness: fitnessQuizTemplate, blank: blankTemplate } as const;
export type FunnelTemplate = keyof typeof FUNNEL_TEMPLATES;
