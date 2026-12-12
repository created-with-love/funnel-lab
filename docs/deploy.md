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
| Фоновий воркер на Render лише платний | Воркер працює в процесі API (`EMBEDDED_WORKER=true`) | Задачі чекають в outbox у Postgres, поки сервіс спить, і виконуються після пробудження |
| Render Key Value free — 25 МБ, без збереження на диск | Після рестарту кеш, черги й розклади порожні | Outbox та inbox у Postgres гарантують, що задачі не губляться; розклади (rollup, sweeper, cleanup) воркер перереєстровує кожні 10 хв |
| Neon free — 100 CU-годин на місяць (≈ 400 год при 0.25 CU), сон після 5 хв | Поки API не спить, relay опитує outbox і база теж не спить; перший запит після сну бази — +~0.5 с | Коли API спить, база теж спить. **Не ставити uptime-пінгер** на Render: він тримав би базу ввімкненою й вичерпав би ліміт |
| Немає поштового провайдера | Вхід за email вимкнено (`EMAIL_SIGN_IN=false`), форма каже про це чесно | Рецензенти заходять кнопкою «read-only demo» |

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
- [ ] Форма входу за email відповідає «Email sign-in is not available on this demo yet».
- [ ] `GET /readyz` на Render — `ok`; `GET https://<vercel>/api/ops/queues` з `OPS_TOKEN` — `outbox.pending` і
      `webhooks.dead` нульові.
- [ ] Після 15+ хв тиші відкрити адмінку: перший запит чекає, поки Render прокинеться (до хвилини), і завершується
      успішно, а не сторінкою-заглушкою Render.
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
