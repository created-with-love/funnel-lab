# Funnel Lab — технічна специфікація

> Пет-проєкт рівня Senior Full-stack: міні-платформа підписочних веб-воронок.
> Конструктор квіз-воронок → швидкий публічний рендер → checkout і підписки → A/B-тести з аналітикою.
> Версія 0.2, 2026-12-11: додано Redis (кеш, ліміти запитів), BullMQ і transactional outbox, базовий рівень безпеки.
> Як усе влаштовано зараз, людською мовою: [architecture.md](architecture.md).

---

## 1. Мета і критерії успіху

**Мета.** Показати рецензенту за 5 хвилин, що автор уміє спроєктувати, побудувати й експлуатувати продукт від початку до кінця, а не лише верстати.

**Що рецензент має побачити:**

| За 30 секунд (README) | За 5 хвилин (демо і код) |
|---|---|
| GIF з демо, живі посилання, бейджі CI, Lighthouse і покриття тестами | Відкрив воронку, пройшов квіз, «оплатив» тестовою карткою, побачив подію в дашборді |
| Схема архітектури | Структура монорепо, модульний NestJS, спільні типи |
| Розділ «Ключові рішення» з посиланнями на ADR | Обробник вебхуків з ідемпотентністю, тести з реальним Postgres |
| Метрики: Lighthouse 95+, p95 API, результати навантаження | Трейси від браузера до воркера, runbook-и |

**Критерії готовності MVP:**
- [ ] Живе демо: публічна воронка + адмінка з демо-логіном (read-only воркспейс із seed-даними).
- [ ] Повний шлях «квіз → пейвол → оплата в пісочниці → вебхук → підписка активна → доступ відкрито».
- [x] A/B-тест між воронками (частка трафіку, частки груп, умови: UTM, країна, відповідь) з дашбордом конверсій і статистичною значущістю.
- [ ] CI: типи, лінт, unit, інтеграційні (реальний Postgres), e2e (Playwright), Lighthouse CI з бюджетом.
- [ ] README, схема архітектури, 6+ ADR, runbook для вебхуків, результати k6.

## 2. Обсяг

**Входить у MVP:**
- Конструктор воронки (кроки: вибір одного чи кількох варіантів, введення email, інформаційний екран, пейвол).
- Версіонування: чернетка → опублікована незмінна версія.
- Публічний рендер воронки з предзавантаженням наступного кроку.
- Checkout у пісочниці платіжного провайдера: підписка з trial, скасування, один upsell.
- Вебхуки провайдера: inbox, черга, повтори, dead-letter.
- A/B-тести: розподіл, події, дашборд, z-тест, перевірка SRM.
- Аутентифікація адмінки, воркспейси, ролі `owner` і `viewer`.

**Не входить (свідомо, згадати в README як «далі»):**
- Візуальний drag-and-drop редактор (форма + JSON-превʼю достатньо).
- Багатовалютність і податки, кілька платіжних провайдерів одночасно.
- Багаторукі бандити, байєсівська статистика.
- Мобільні застосунки, email-розсилки.

## 3. Ролі й сценарії

| Роль | Сценарій |
|---|---|
| **Маркетолог / власник** | Створює воронку з кроків, налаштовує пейвол і ціни, публікує версію, запускає A/B-тест, дивиться конверсію по кроках і варіантах |
| **Відвідувач** | Відкриває воронку з реклами (UTM), проходить квіз, бачить персоналізований пейвол, оформлює підписку |
| **Підписник** | Отримує доступ (сторінка «Ваш план»), може скасувати підписку |
| **Рецензент (демо)** | Входить у демо-воркспейс тільки для читання, проходить воронку тестовою карткою |

## 4. Архітектура

```mermaid
flowchart LR
  subgraph Browser
    F[Funnel renderer<br/>Next.js public routes]
    A[Admin dashboard<br/>Next.js /admin]
  end
  subgraph Vercel
    W[Next.js app<br/>SSR + ISR + Route Handlers]
  end
  subgraph API host
    API[NestJS API]
    WK[Worker<br/>outbox relay + BullMQ consumers]
  end
  DB[(PostgreSQL<br/>Neon)]
  R[(Redis<br/>cache, rate limits, BullMQ)]
  PSP[Payment provider<br/>sandbox]
  OBS[OpenTelemetry → Grafana Cloud<br/>Sentry]

  F -- HTML/RSC --> W
  A --> W
  W -- REST, typed client --> API
  F -- events batch /e --> W -- proxy --> API
  API --> DB
  API --> R
  WK --> DB
  WK --> R
  PSP -- webhooks --> API
  API -- checkout session --> PSP
  API & WK & W -.-> OBS
```

**Ключові принципи:**
- **Postgres — джерело правди, Redis — швидкість.** У Redis лише те, що можна втратити або відновити: кеш, лічильники лімітів, задачі в черзі. Задачі, які не можна загубити, спершу пишуться в таблицю outbox у тій самій транзакції, що й дані, і лише потім переносяться в BullMQ (ADR-002).
- **API і воркер — один кодбейс NestJS, два процеси.** Однакові модулі, різні точки входу (`main.api.ts`, `main.worker.ts`).
- **Публічна воронка — критичний шлях.** Мінімум JS, дані воронки кешуються на CDN (опублікована версія незмінна, тож кеш інвалідується лише при публікації нової).
- **Події йдуть через same-origin проксі** (`/e` на домені воронки), щоб не губитися через блокувальники й мати first-party cookie.

### Структура монорепо

```
funnel-lab/
  apps/
    web/            # Next.js 16: публічні воронки (app/(funnel)) і адмінка (app/admin)
    api/            # NestJS: REST API + worker (дві точки входу); Prisma-схема, міграції й seed тут, бо БД торкається лише API
  packages/
    contracts/      # zod-схеми: конфіг воронки, DTO, події; спільні для web і api
    stats/          # чисті функції статистики (z-тест, SRM, довірчі інтервали) + тести
    ui/             # дизайн-система: токени, компоненти кроків воронки
    config/         # tsconfig, eslint, prettier
  infra/            # docker-compose (Postgres, OTel collector), k6 сценарії
  docs/             # SPEC, ADR, runbooks, схеми
```

pnpm workspaces + Turborepo (кеш збірок і тестів у CI).

## 5. Стек і чому саме він

| Шар | Вибір | Чому |
|---|---|---|
| Фронтенд | Next.js 16 (App Router), React 19, TypeScript | Основний стек резюме; SSR/ISR для швидкого першого кроку |
| Стилі | CSS Modules + CSS-змінні як токени | Нуль runtime, малий бандл воронки |
| Стан адмінки | TanStack Query | Кеш серверних даних, інвалідація після мутацій |
| API | NestJS 12, REST, OpenAPI | Модулі, DI, guards і pipes — показати бекенд-архітектуру |
| Валідація і контракти | zod у `packages/contracts`, OpenAPI генерується з них | Один опис типів для фронту, API і рантайм-валідації |
| БД | PostgreSQL 17/18 + Prisma; сирий SQL для аналітики | Prisma для CRUD, `$queryRaw` там, де потрібні вікна й агрегати |
| Кеш | Redis, cache-aside | Опубліковані воронки: вказівник на версію + незмінний конфіг версії; fail-open (ADR-002) |
| Черга | BullMQ на Redis + transactional outbox у Postgres | Повтори з backoff, dead-letter, окремі черги; outbox гарантує, що задача не загубиться (ADR-002) |
| Ліміти запитів | `@nestjs/throttler` зі сховищем у Redis | Спільні лічильники для всіх інстансів API, ліміт на email для magic link (ADR-009) |
| Платежі | Інтерфейс `PaymentProvider`; зараз `FakeProvider` (сторінка оплати, підписані вебхуки, режим хаосу), Paddle Billing — адаптером, коли буде пісочниця | Доступність для України; провайдер замінний (ADR-004) |
| Auth | Сесії в Postgres, httpOnly cookie, magic link або Google OAuth | Без JWT у localStorage; простий відгук сесії |
| Спостережуваність | OpenTelemetry (traces + metrics), pino, Sentry | Наскрізні трейси web → api → worker |
| Тести | Vitest, реальний Postgres (service container у CI, локальний чи Docker на машині), Playwright, k6, Lighthouse CI | Піраміда тестів з реальною БД |
| CI/CD | GitHub Actions; Vercel (web), Fly.io або Railway (api + worker), Neon (db) | Безкоштовні тарифи, preview-деплої на кожен PR |

> ⚠️ Перед стартом перевірити, чи можна зареєструвати пісочницю Paddle (або Lemon Squeezy / Stripe test mode) з України. Якщо ні — `FakeProvider` з UI «тестової оплати» і підписаними вебхуками, що повністю імітує провайдера. Архітектура від цього не змінюється.

## 6. Модель даних

```prisma
model User {
  id         String       @id @default(uuid())
  email      String       @unique
  createdAt  DateTime     @default(now())
  members    Membership[]
  sessions   Session[]
}

model Workspace {
  id        String       @id @default(uuid())
  name      String
  slug      String       @unique
  readOnly  Boolean      @default(false)   // демо-воркспейс
  members   Membership[]
  funnels   Funnel[]
}

model Membership {
  userId      String
  workspaceId String
  role        Role     // owner | viewer
  @@id([userId, workspaceId])
}

model Funnel {
  id               String          @id @default(uuid())
  workspaceId      String
  slug             String
  draft            Json            // FunnelConfig (валідується zod)
  publishedVersion Int?
  versions         FunnelVersion[]
  @@unique([workspaceId, slug])
}

model FunnelVersion {             // незмінна після публікації
  funnelId    String
  version     Int
  config      Json
  publishedAt DateTime @default(now())
  @@id([funnelId, version])
}

model Experiment {
  id           String     @id @default(uuid())
  funnelId     String
  key          String     // напр. "paywall-copy-dec"
  status       ExpStatus  // draft | running | stopped
  trafficSplit Json       // [{ variant: "A", weight: 50 }, { variant: "B", weight: 50 }]
  primaryMetric String    // "purchase"
  startedAt    DateTime?
  stoppedAt    DateTime?
  @@unique([funnelId, key])
}

model Visitor {
  id        String   @id            // uuid з first-party cookie
  firstSeen DateTime @default(now())
  utm       Json?
}

model Assignment {                 // фіксуємо факт показу варіанта
  visitorId    String
  experimentId String
  variant      String
  assignedAt   DateTime @default(now())
  @@id([visitorId, experimentId])
}

model Event {                       // партиціювання за місяцем (сирий SQL у міграції)
  id         String   @id          // генерує клієнт → ідемпотентний прийом
  visitorId  String
  funnelId   String
  version    Int
  name       String                // step_view | step_complete | paywall_view | checkout_start | purchase
  stepId     String?
  props      Json?
  occurredAt DateTime              // час клієнта
  receivedAt DateTime @default(now())
  @@index([funnelId, name, occurredAt])
}

model Customer {
  id          String   @id @default(uuid())
  email       String
  visitorId   String?
  providerRef String   @unique      // id клієнта в провайдера
}

model Subscription {
  id                String    @id @default(uuid())
  customerId        String
  providerRef       String    @unique
  plan              String
  status            SubStatus // trialing | active | past_due | canceled
  currentPeriodEnd  DateTime
  providerUpdatedAt DateTime  // захист від подій не по порядку
}

model WebhookInbox {               // inbox pattern
  id          String   @id @default(uuid())
  provider    String
  eventId     String                // id події від провайдера
  type        String
  payload     Json
  status      InboxStatus           // received | processed | failed | dead
  attempts    Int      @default(0)
  lastError   String?
  receivedAt  DateTime @default(now())
  processedAt DateTime?
  @@unique([provider, eventId])     // ідемпотентність на рівні БД
}

model DailyFunnelStat {            // rollup для швидкого дашборду
  funnelId   String
  version    Int
  day        DateTime @db.Date
  variant    String   @default("-")
  stepId     String
  views      Int
  completes  Int
  @@id([funnelId, version, day, variant, stepId])
}
```

**Нотатки:**
- `Event` — найбільша таблиця. Партиціювання за `occurredAt` (місяць) і BRIN-індекс за часом — тема для ADR-006 і для розмови про масштабування.
- Дашборд читає `DailyFunnelStat`, а не сирі події. Rollup рахує воркер кожні 5 хв (інкрементально за «водяним знаком»).
- Мультитенантність: кожен запит адмінки фільтрується за `workspaceId` з сесії. Тест перевіряє, що чужий воркспейс недоступний (IDOR).

## 7. Конфіг воронки

```ts
// packages/contracts/src/funnel.ts
export const Step = z.discriminatedUnion('type', [
  z.object({ id: z.string(), type: z.literal('single'), title: z.string(),
             options: z.array(z.object({ id: z.string(), label: z.string() })).min(2) }),
  z.object({ id: z.string(), type: z.literal('multi'),  title: z.string(),
             options: z.array(z.object({ id: z.string(), label: z.string() })).min(2), max: z.number().optional() }),
  z.object({ id: z.string(), type: z.literal('info'),   title: z.string(), body: z.string(), image: z.string().url().optional() }),
  z.object({ id: z.string(), type: z.literal('email'),  title: z.string() }),
  z.object({ id: z.string(), type: z.literal('paywall'), plans: z.array(Plan).min(1),
             copy: z.record(z.string(), z.string()) }),   // варіанти копірайту для A/B
]);

export const FunnelConfig = z.object({
  theme: Theme,
  steps: z.array(Step).min(2),
  // гілкування: з кроку X за відповіддю Y перейти на крок Z
  routes: z.array(z.object({ from: z.string(), when: z.object({ optionId: z.string() }).optional(), to: z.string() })),
}).superRefine(noOrphanSteps).superRefine(paywallIsLast).superRefine(noCycles);
```

Валідація ловить сироти, цикли й відсутній пейвол ще до публікації. Ті самі схеми використовує і форма в адмінці, і API.

## 8. API

Префікс `/v1`. Адмінка — сесійна cookie + CSRF-токен. Публічні ендпоінти — без авторизації, з rate limit.

> ℹ️ Це початковий план. Реалізовано інакше там, де знайшлось простіше рішення: CSRF — перевірка `Origin`, а не токен (ADR-007);
> вхід — `POST /auth/verify` зі сторінки, а не `GET /auth/callback` (поштові сканери не «спалюють» посилання);
> блокування — `revision` у тілі запиту, а не `If-Match`; список воронок поки обмежений 200 без курсорів; очищення CDN при публікації ще немає.
> Актуальна картина — у [architecture.md](architecture.md).

| Метод і шлях | Призначення |
|---|---|
| `POST /auth/magic-link`, `GET /auth/callback`, `POST /auth/logout` | Вхід в адмінку |
| `GET/POST /workspaces/:ws/funnels` | Список і створення воронок |
| `GET/PATCH /workspaces/:ws/funnels/:id` | Чернетка (оптимістичне блокування через `If-Match`/версію) |
| `POST /workspaces/:ws/funnels/:id/publish` | Публікація → нова `FunnelVersion`, інвалідація CDN |
| `GET/POST /workspaces/:ws/funnels/:id/experiments` | A/B-тести з результатами (z-тест, SRM, розмір вибірки) ✅ |
| `POST /workspaces/:ws/funnels/:id/experiments/:eid/start`, `/stop` | Керування тестом ✅ |
| `GET /workspaces/:ws/funnels/:id/daily?days=14` | Тренд по днях із rollup ✅ |
| `GET /public/funnels/:ws/:slug` | Опублікована версія (кешується, `ETag`) |
| `POST /public/assign` | Варіант запущеного тесту для відвідувача (обчислюється, не записується; експозиція — подією) ✅ |
| `POST /public/events` | Пакет подій (до 50), відповідь `202` |
| `POST /public/checkout` | Створити checkout-сесію в провайдера (`Idempotency-Key` обовʼязковий) |
| `POST /webhooks/:provider` | Прийом вебхуків |
| `GET /public/checkouts/:id` | Стан покупки, підписки й доступ (entitlements); id checkout — випадковий ключ сторінки «Thanks» |
| `GET /ops/webhooks`, `POST /ops/webhooks/:id/replay` | Runbook для мертвих вебхуків (ops-токен) |
| `GET /healthz`, `GET /readyz` | Перевірки для деплою |

Помилки — формат RFC 9457 (`application/problem+json`). Пагінація — курсорна.

## 9. Ключові потоки

### 9.1 Рендер воронки і швидкість
1. `/:ws/:slug` — серверний компонент читає опубліковану версію (`fetch` з тегом `funnel:<id>`), ISR, ревалідація тегом при публікації.
2. Перший крок рендериться на сервері без клієнтського JS, крім маленького острівця навігації.
3. На кожному кроці предзавантажується наступний (`<link rel="prefetch">` для зображень, `router.prefetch` для маршруту) — твій кейс з AMO, тут із замірами.
4. Бюджети в CI: JS на маршруті воронки ≤ 150 KB gzip, LCP ≤ 2.5 c на «Slow 4G, mid-tier mobile», CLS = 0, Lighthouse Performance ≥ 95. Спершу тут було 70 KB і 2.0 с; чому змінено — [ADR-010](adr/010-public-funnel-rendering-and-events.md).
5. Кроки живуть за адресою `/:ws/:slug/v/:version/:step`: відвідувач завершує ту версію, з якої почав.

### 9.2 Розподіл у варіанти
- `variant = pickByWeight(hash32(visitorId + ':' + experimentKey) % 10_000, split)` — детерміновано, без звернення до БД, однаково на сервері й клієнті.
- `Assignment` записується при першому показі варіанта (експозиція), а не при вході у воронку, інакше аналіз «розмивається».
- Зміна ваг під час тесту заборонена (лише stop → новий тест) — ADR-005.

### 9.3 Прийом подій
1. Клієнт копить події й шле пакетом `navigator.sendBeacon('/e', batch)` при переході і `visibilitychange`.
2. Next.js rewrite `/e` → API (first-party, без CORS).
3. API валідує zod-схемою, вставляє `INSERT … ON CONFLICT (id) DO NOTHING` (подвійна відправка не дублює подію), відповідає `202`.
4. Події без згоди на аналітику (consent) не відправляються взагалі; є лише технічні події для оплати.

### 9.4 Checkout і вебхуки (головна бекенд-історія)

```mermaid
sequenceDiagram
  participant B as Browser
  participant API
  participant PSP as Provider
  participant DB
  participant WK as Worker
  B->>API: POST /public/checkout (Idempotency-Key)
  API->>PSP: create checkout session
  API-->>B: checkout URL / overlay
  B->>PSP: pays (sandbox card)
  PSP->>API: POST /webhooks/paddle (signed)
  API->>API: verify signature, timestamp tolerance
  API->>DB: INSERT inbox ON CONFLICT DO NOTHING + INSERT outbox (one transaction)
  API-->>PSP: 200 (fast, < 100 ms)
  WK->>DB: relay: outbox → BullMQ (jobId = outbox id)
  WK->>DB: lock inbox row, apply state machine to Subscription
  WK->>DB: mark processed / attempts++ / dead after N
```

- **Ідемпотентність:** унікальний `(provider, eventId)` в inbox + `Idempotency-Key` для створення checkout (зберігаємо ключ → відповідь на 24 год).
- **Порядок подій не гарантований:** оновлюємо підписку лише якщо `event.occurredAt > providerUpdatedAt`; для критичних переходів воркер дотягує актуальний стан з API провайдера.
- **Повтори:** експоненційна затримка з джитером, 15 спроб (≈ 35–60 хв), далі `dead` + алерт; sweeper для загублених задач. Runbook: як переглянути і повторно обробити (`GET /v1/ops/webhooks?status=dead`, `POST /v1/ops/webhooks/:id/replay`, ops-токен) — docs/architecture.md, розділ 10.
- **Машина станів підписки:** `trialing → active → past_due → canceled`, недопустимі переходи логуються і не застосовуються. Unit-тести на таблицю переходів.
- **Безпека:** перевірка підпису, обмеження розміру тіла, вебхук-ендпоінт без сесій і CSRF, окремий rate limit.

### 9.5 Аналітика і статистика
- Воронка по кроках: `views → completes` для кожного кроку, відсоток проходження і «де відвалюються».
- A/B: конверсія в `purchase` за варіантом, різниця, 95% довірчий інтервал, p-value двопропорційного z-тесту.
- **SRM-перевірка** (χ² на розподіл призначень проти очікуваних ваг): якщо p < 0.001 — банер «результатам не можна довіряти». Це сигнал зрілого розуміння A/B.
- Мінімальний розмір вибірки і заборона «підглядання»: дашборд показує, скільки ще потрібно відвідувачів для заданого MDE.
- Уся математика — чисті функції в `packages/stats` з тестами на відомих прикладах.

### 9.6 AI-модуль (після MVP)
- «Згенерувати варіант копірайту пейволу» через Claude API: структурований вихід за zod-схемою, ліміти вартості на воркспейс, кеш, оцінка якості (простий eval-набір у репо).
- Пайплайн Sentry → GitHub issue → PR від Claude Code GitHub Action, як в AMO, з описом у README.

## 10. Нефункціональні вимоги

| Тема | Вимога |
|---|---|
| Продуктивність | Бюджети з 9.1; `GET /public/funnels` p95 < 50 мс з кешем; `POST /public/events` p95 < 100 мс при 200 RPS (k6) |
| Надійність | Вебхук відповідає < 100 мс; жодна подія оплати не губиться (inbox); graceful shutdown воркера |
| Безпека | Див. ADR-009: ліміти в Redis (глобальний на IP, окремі на вхід і на email), CSRF через `Origin`, deny-by-default сесії, 404 для чужих воркспейсів, helmet, ліміт тіла 256 KB, zod на кожен вхід; CSP на публічних сторінках (без nonce, щоб не вимикати ISR — ADR-010); підпис вебхуків (HMAC, допуск 5 хв) і окремий ліміт — ADR-003; далі — `pnpm audit` у CI |
| Приватність | Consent-банер; без згоди — жодних аналітичних подій; email зберігається лише після кроку email |
| Доступність | Кроки воронки працюють з клавіатури, ролі `radiogroup`/`checkbox`, фокус керується при переході, axe у Playwright |
| i18n | Тексти воронки — у конфігу; інтерфейс адмінки англійською |

## 11. Спостережуваність

- **Трейси:** OpenTelemetry у Next.js (instrumentation.ts), NestJS і воркері; `traceparent` проходить від браузера до обробки вебхука.
- **Логи:** pino, JSON, `requestId`/`traceId` у кожному рядку; без персональних даних.
- **Метрики:** RPS і латентність API, глибина і вік черги, кількість `dead` вебхуків, частка помилок валідації подій.
- **Алерти:** `dead` вебхук > 0, вік черги > 5 хв, частка 5xx > 1%.
- **Sentry:** фронт і бекенд, source maps, релізи з CI.
- **Дашборд** у Grafana Cloud (безкоштовний тариф): скриншот у README.

## 12. Тестування

| Рівень | Інструмент | Що покриває |
|---|---|---|
| Unit | Vitest | zod-схеми й валідатори графа кроків, розподіл у варіанти, машина станів підписки, статистика |
| Інтеграційні | Vitest + реальний Postgres | Репозиторії, inbox і повтори вебхуків, ідемпотентність подій, ізоляція воркспейсів |
| Контрактні | OpenAPI + згенерований клієнт | Фронт і API не розʼїжджаються |
| E2E | Playwright | Пройти воронку → оплатити (FakeProvider) → бачити доступ; адмінка: створити, опублікувати, запустити тест |
| Продуктивність | Lighthouse CI, k6 | Бюджети фронту, навантаження на `/public/events` і вебхуки |
| Хаос (легкий) | Скрипт | Дублі й перемішаний порядок вебхуків, падіння воркера посеред обробки |

## 13. CI/CD і середовища

- **PR:** typecheck → lint → unit → інтеграційні → build → preview-деплой (Vercel + тимчасова гілка БД у Neon) → e2e на preview → Lighthouse CI.
- **main:** міграції (`prisma migrate deploy`) → деплой API і воркера → деплой web → smoke-тест.
- **Міграції:** лише сумісні назад (expand → migrate → contract), описано в ADR.
- **Середовища:** `local` (docker-compose), `preview` (на PR), `prod` (демо).

## 14. Документація (те, що читають першим)

**README:**
1. Одне речення, що це, GIF, посилання «Live demo», «Admin demo (read-only)».
2. Схема архітектури.
3. «Ключові рішення» — 5–7 пунктів по одному реченню з посиланням на ADR.
4. Метрики: Lighthouse, p95, k6, покриття.
5. Як запустити локально (одна команда: `pnpm dev` + docker-compose).
6. «Що я зробив би далі при масштабі ×100».

**ADR:**
- ADR-001 Монорепо і спільні контракти на zod.
- ADR-002 Redis для кешу й черг (BullMQ) + transactional outbox у Postgres.
- ADR-003 Inbox для вебхуків, Idempotency-Key для checkout, машина станів підписки.
- ADR-004 Абстракція `PaymentProvider`; FakeProvider, поки немає пісочниці Paddle.
- ADR-005 Детермінований розподіл, експозиція при показі, заборона зміни ваг.
- ADR-006 Сирі події + rollup-таблиця; партиціювання подій.
- ADR-007 Сесії в cookie замість JWT для адмінки.
- ADR-008 Одна Next.js-аплікація для воронки й адмінки з окремими бюджетами бандла.
- ADR-009 Базовий рівень безпеки й ліміти запитів у Redis.
- ADR-010 Рендер публічної воронки, закріплення версій, події, CSP.

**Runbooks:** «Вебхук у статусі dead», «Черга росте», «Відкат релізу».

## 15. План робіт (4 тижні до MVP)

| Тиждень | Результат | Готово, коли |
|---|---|---|
| **1. Фундамент** | Монорепо, CI, docker-compose, Prisma-схема, auth, воркспейси, CRUD воронок, контракти | Адмінка: створити й зберегти воронку; CI зелений; preview-деплой працює |
| **1½. Кеш, черга, безпека** ✅ | Redis, кеш опублікованих воронок, BullMQ + outbox, воркер, ліміти в Redis, helmet, `/readyz` з деградацією | Публікація одразу видна через API (за CDN — до хвилини); падіння Redis не ламає читання; 33 тести зелені |
| **2. Воронка** ✅ | Публічний рендер (ISR + версія в URL), гілкування, предзавантаження, події через `/e`, consent, CSP, бюджети Lighthouse у CI, статистика кроків в адмінці | Пройти воронку на телефоні; Lighthouse ≥ 95; події в БД без дублів; 77 тестів + 25 e2e + 4 perf зелені |
| **3. Гроші** ✅ | PaymentProvider + FakeProvider (сторінка оплати, підписані вебхуки, режим хаосу), checkout з Idempotency-Key, inbox + outbox, машина станів, entitlements, runbook і replay мертвих вебхуків | E2E «оплата → доступ» зелений у режимі хаосу; дублі й перемішані вебхуки не ламають стан; 103 тести + 28 e2e. Адаптер Paddle — коли буде доступ до пісочниці (ADR-004) |
| **4. Експерименти й полірування** ◐ | ✅ A/B, rollup, дашборд, z-тест, SRM, OTel (трейс від кліку до вебхука), k6, ADR-005/006/008 · далі демо-деплой | Критерії з розділу 1 виконано; пост у LinkedIn |
| **Далі** | AI-копірайт з evals, Sentry → PR пайплайн, партиціювання, мультимовність воронок | — |

Щотижня — реліз і короткий запис у CHANGELOG, щоб історія комітів виглядала як робота над продуктом.

## 16. Історії для співбесіди

- «Як ти гарантуєш, що оплата не загубиться і не застосується двічі?» → inbox, унікальний ключ, черга, порядок подій, replay.
- «Де в тебе БД, кеш і черга і навіщо кожен?» → Postgres — правда, Redis — кеш і лічильники, BullMQ — фонова робота; outbox, щоб задача не загубилась між комітом і Redis; що буде, якщо Redis впаде.
- «Як захищено API?» → порядок guard-ів, CSRF через `Origin`, 404 замість 403 для чужих воркспейсів, ліміти в Redis і чому fail-open, довіра до `X-Forwarded-For`.
- «Як ти знаєш, що варіант B кращий?» → експозиція, z-тест, SRM, розмір вибірки, ризик підглядання.
- «Як зробити це швидким?» → бюджети в CI, ISR + теги, предзавантаження, мінімум JS на воронці.
- «Що буде при ×100 трафіку?» → партиціювання подій, окремий сервіс прийому подій, ClickHouse для аналітики, читання з репліки.
- «Як ти працюєш з AI?» → Claude Code як інструмент, ADR і тести як запобіжник, приклади, де AI помилився і як це зловили.

## 17. Ризики і відкриті питання

| Ризик | Що робимо |
|---|---|
| Платіжна пісочниця недоступна з України | FakeProvider з підписаними вебхуками; провайдер замінний |
| Безкоштовні тарифи засинають (Fly/Railway/Neon) | Холодний старт у README; `GET /healthz` пінгує cron; демо-дані в seed |
| Розростання обсягу | Жорсткий список «не входить»; таймбокс 4 тижні |
| Проєкт забирає час від пошуку роботи | 1–2 год/день; після тижня 2 вже показувати у відгуках |

**Відкриті питання:**
1. Paddle чи Lemon Squeezy (перевірити реєстрацію пісочниці)?
2. Fly.io чи Railway для API і воркера (ціна, холодний старт)?
3. Домен для демо (власний чи `*.vercel.app`)?
