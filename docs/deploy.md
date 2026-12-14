# Деплой демо: Vercel + Render + Neon

Безкоштовна конфігурація для портфоліо. Усе, що можна описати кодом, уже в репозиторії:
[`render.yaml`](../render.yaml) (API з вбудованим воркером + Redis) і [`apps/web/vercel.json`](../apps/web/vercel.json).
Руками — лише акаунти, доступ до репозиторію і секрети.

```mermaid
flowchart LR
  U[Відвідувач] --> V["Vercel<br/>Next.js (ISR)"]
  V -->|"/api/*, /e (rewrite)"| R["Render: funnel-lab-api<br/>API + вбудований воркер"]
  R --> N[("Neon<br/>Postgres")]
  R --> K[("Render Key Value<br/>Redis")]
  R -->|"ревалідація після публікації"| V
  R -->|"вебхуки FakeProvider"| R
```

## Що ми свідомо приймаємо на безкоштовних тарифах

| Обмеження | Наслідок | Чому прийнятно |
|---|---|---|
| Render free засинає після 15 хв без запитів | Перший запит до API після паузи — 30–60 с | Воронки віддає Vercel з кешу ISR; повільною буває лише адмінка після паузи |
| 750 безкоштовних годин на місяць на весь акаунт Render (спільні для всіх free-сервісів) | Сервіс, який не засинає, з'їдає ~720 год сам | Адмінка опитує API (звіти, тести) лише поки людина активна: після 10 хв без кліків опитування зупиняється, приховані вкладки не опитують ніколи. Жодних пінгерів |
| Фоновий воркер на Render лише платний | Воркер працює в процесі API (`EMBEDDED_WORKER=true`) | Задачі чекають в outbox у Postgres, поки сервіс спить, і виконуються після пробудження |
| Render Key Value free — 25 МБ, без збереження на диск | Після рестарту кеш, черги й розклади порожні | Outbox та inbox у Postgres гарантують, що задачі не губляться; розклади (rollup, sweeper, cleanup) воркер перереєстровує кожні 10 хв |
| Neon free — 100 CU-годин на місяць (≈ 400 год при 0.25 CU), сон після 5 хв | Поки API не спить, relay опитує outbox і база теж не спить; перший запит після сну бази — +~0.5 с | Коли API спить, база теж спить. **Не ставити uptime-пінгер** на Render: він тримав би базу ввімкненою й вичерпав би ліміт |
| Немає поштового провайдера | Вхід за email вимкнено (`EMAIL_SIGN_IN=false`), форми email на сторінці входу немає | Свій акаунт — через Google; рецензенти заходять у пісочницю демо |

## Кроки

### 1. Neon (Postgres)
1. Зареєструватись на [neon.com](https://neon.com), створити проєкт `funnel-lab`, регіон **Frankfurt (eu-central-1)**
   (поруч із Render, Frankfurt).
2. У Connection details вимкнути **Connection pooling** і скопіювати рядок підключення (без `-pooler` у хості,
   з `?sslmode=require`). Він знадобиться в кроці 2 як `DATABASE_URL`.
   Чому без пулера: міграції Prisma потребують прямого з'єднання, а для демо-трафіку пул самого API (5 з'єднань) достатній.

### 2. Render (API + Redis)
1. Зареєструватись на [render.com](https://render.com) через GitHub і дати доступ до репозиторію `funnel-lab`.
2. **New → Blueprint**, вибрати репозиторій. Render прочитає `render.yaml` і створить `funnel-lab-api` і `funnel-lab-redis`.
3. Ввести значення, які не можна знати заздалегідь:
   - `DATABASE_URL` — рядок з Neon (крок 1);
   - `APP_URL` — адреса Vercel; якщо проєкту ще немає, тимчасово `https://funnel-lab.vercel.app` і виправити в кроці 4;
   - `FAKE_PROVIDER_WEBHOOK_URL` — `https://<адреса сервісу на Render>/v1/webhooks/fake`.
   `FAKE_PROVIDER_SECRET`, `OPS_TOKEN`, `REVALIDATE_SECRET` і `EDGE_PROXY_SECRET` Render згенерує сам.
4. Дочекатися деплою. У логах має бути `All migrations have been successfully applied`, `Seeded demo workspace`,
   `API on …`. Перевірка: `https://<render>/readyz` → `{"status":"ok", …}`.

### 3. Vercel (web)
1. Зареєструватись на [vercel.com](https://vercel.com) через GitHub, **Add New → Project**, вибрати `funnel-lab`.
2. **Root Directory: `apps/web`** (решту бере `vercel.json`). Node.js — 24.x.
3. Environment Variables:
   - `API_URL` — `https://<адреса сервісу на Render>` (без `/v1`). **Потрібна вже на етапі збірки**: Next.js вписує її в
     rewrites під час `next build`;
   - `REVALIDATE_SECRET` і `EDGE_PROXY_SECRET` — ті самі значення, що Render згенерував у сервісі `funnel-lab-api`.
   Змінні задати для **Production**. Preview-деплої вимкнути (Settings → Git → Ignored Build Step: `exit 0` для
   не-main гілок) або не користуватися ними: їхні адреси не збігаються з `APP_URL`, тож API відхилить їхні POST-запити,
   а дані в них спільні з продом.
4. Deploy.

### 4. Зв'язати адреси
1. Якщо адреса Vercel відрізняється від тимчасової — оновити `APP_URL` на Render (сервіс перезапуститься).
2. Перевірити, що rate limit бачить справжню IP відвідувача (а не Vercel чи балансувальник Render):
   ```bash
   curl -H "Authorization: Bearer $OPS_TOKEN" https://<vercel>/api/ops/client-ip
   ```
   `ip` має збігатися з вашою публічною IP (Vercel перезаписує `X-Forwarded-For`, тож підробити його через web не
   вийде). Якщо там адреса Vercel чи внутрішня адреса — `TRUST_PROXY_HOPS` замалий, збільшити на 1 і повторити.
   Значення в `render.yaml` — 4, виміряне на живому демо: `X-Forwarded-For` приходить як
   «клієнт, Vercel, Cloudflare (стоїть перед Render), балансувальник Render». Апріорна оцінка «2» виявилась хибною,
   тому цей крок не пропускати: Render чи Vercel можуть змінити свою інфраструктуру.
3. Перевірити, що прямий доступ до API закритий:
   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'X-Forwarded-For: 6.6.6.6' https://<render>/v1/auth/demo   # 403
   ```

### 5. Вхід через Google і захист від ботів (Cloudflare Turnstile)

Без цих ключів сторінка входу показує лише пісочницю демо. Обидві пари задаються разом (одна без іншої — API не стартує).

**Google** ([console.cloud.google.com](https://console.cloud.google.com)):
1. Новий проєкт → **APIs & Services → OAuth consent screen**: тип *External*, назва застосунку, email підтримки.
   Scopes — лише `openid` і `email` (не чутливі, перевірка Google не потрібна). Потім **Publish app** (*In production*):
   у режимі *Testing* увійти можуть лише додані тестові користувачі.
2. **Credentials → Create credentials → OAuth client ID**, тип *Web application*:
   - Authorized JavaScript origins: `https://<vercel>`;
   - Authorized redirect URIs: `https://<vercel>/api/auth/google/callback` (саме адреса Vercel, не Render).
3. На Render: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.

**Cloudflare Turnstile** ([dash.cloudflare.com](https://dash.cloudflare.com) → Turnstile, акаунт безкоштовний, домен
у Cloudflare не потрібен):
1. **Add widget**: hostname — домен Vercel (`<project>.vercel.app`), режим *Managed*. API приймає токен лише з
   hostname з `APP_URL`, тож вхід працює саме на цій адресі (не на інших аліасах Vercel).
2. На Render: `TURNSTILE_SITE_KEY` (публічний, API віддає його сторінці) і `TURNSTILE_SECRET_KEY`.

Перевірка: `/admin/login` показує «Continue with Google»; вхід створює акаунт і воркспейс `<ім'я>'s workspace`.

## Хто може звертатися до API

Адреса сервісу на Render публічна, а rate limit рахує запити за IP з `X-Forwarded-For`. Якби API приймав прямі
запити, будь-хто підробив би цей заголовок і обійшов ліміти. Тому web додає до кожного запиту, який проксіює
(`/api/*`, `/e`, і власні серверні запити), заголовок зі спільним секретом `EDGE_PROXY_SECRET`, а API без нього
відповідає 403. Винятки: `/healthz` і `/readyz` (перевірки платформи) та `/v1/webhooks/*` (провайдер шле їх напряму, а
справжність перевіряє підпис). Секрет, що його надіслав браузер, web перезаписує.

## Перевірка після деплою

- [ ] `https://<vercel>/demo/fitness-quiz` відкривається; воронка проходиться до пейволу.
- [ ] Оплата тестовою карткою → «You're in!» (через 1–2 с, або до хвилини, якщо API прокидався).
- [ ] `/admin/demo` без сесії → відкривається власна копія демо (`/admin/try-…`), у ній можна поставити тест на паузу й змінити воронку.
- [ ] На `/admin/login` немає форми email (`EMAIL_SIGN_IN=false`); з ключами Google є «Continue with Google», і вхід працює.
- [ ] `GET /readyz` на Render — `ok`; `GET https://<vercel>/api/ops/queues` з `OPS_TOKEN` — `outbox.pending` і
      `webhooks.dead` нульові.
- [ ] Після 15+ хв тиші відкрити адмінку: вгорі банер «Waking up the server… N s», а коли Render прокинеться (до
      хвилини) — банер зникає і сторінка працює, без сторінки-заглушки Render.
- [ ] Заголовки: `curl -sI https://<vercel>/demo/fitness-quiz` містить `Content-Security-Policy`.

## Трейси в проді (необов'язково)

Grafana Cloud (безкоштовний тариф) приймає OTLP. На Render і на Vercel додати `OTEL_EXPORTER_OTLP_ENDPOINT` і
`OTEL_EXPORTER_OTLP_HEADERS` (токен Grafana). Без них трейси не експортуються, а все інше працює так само.

## Як це перевірено до деплою

Чиста копія репозиторію, ті самі команди збірки й запуску, що в `render.yaml` і `vercel.json`, порожня база (як Neon при
першому деплої), `NODE_ENV=production` з усіма обов'язковими змінними, API за rewrite-ом Next.js:
міграції й seed на порожній базі, вхід у демо, заборона змін, оплата з вебхуком і підпискою (2 с), сторінки «Thanks» і
оплати, `Secure` cookie, CSP. Ця перевірка знайшла баг: Turborepo в суворому режимі не передавав `API_URL` у
`next build`, і rewrites на Vercel вели б на `localhost:4000`. Виправлено в `turbo.json`.
