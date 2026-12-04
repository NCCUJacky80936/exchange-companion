# 部署

## Gate

```bash
npm run security:check
npm run audit:production
npm run check
```

並實際檢查 `390×844`、`768×1024`、`1440×900`。確認 `.openai/hosting.json` 沒有別人的 `project_id`，`supabase/config.toml` 沒有別人的正式網址，且 `PUBLIC_SITE_URL` 是目前正式 origin。完整安全門檻見 [資安上線檢查表](SECURITY-CHECKLIST.md)。

## Routing precedence (mandatory)

Resolve the hosting route before running any provider command:

1. If `.openai/hosting.json` exists and contains a non-empty `project_id`, the existing Codex Sites project is the canonical production target. Reuse that binding with the Sites building/hosting workflow for normal releases.
2. If there is no Sites project binding and the environment provides Sites hosting, use Sites to create or select the user-owned site according to the Sites skill.
3. Use Cloudflare Workers only when the user explicitly requests a Worker migration or a separate Worker deployment. The repository guard requires `ALLOW_CLOUDFLARE_WORKERS_DEPLOY=1` for that one command; do not persist the override.

Do not run Wrangler login, Wrangler preflight, or the Cloudflare deploy scripts for an ordinary update while a Sites binding exists. Installing Cloudflare agent skills or MCP servers is a separate tooling setup and does not change this routing precedence.

## Codex Sites

如果環境提供 Sites hosting，請 Codex 使用 `$create-exchange-companion` 完成最後驗證。若 `.openai/hosting.json` 已有 `project_id`，沿用既有站點，不要重新建立站點；第一次部署新站點後取得的 project binding 只留在自己的部署環境，不要提交到公開模板。

`PUBLIC_SITE_URL`、`NEXT_PUBLIC_SUPABASE_URL` 與 `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` 雖由 Sites 保存，但也必須在 production build 當下提供。更新既有站點時，先讀取該站目前的環境設定，再只在建置程序中傳入；不要寫入 `.env`、Git 或公開模板。完成部署後必須用全新瀏覽器狀態確認第一個畫面是公開介紹／登入入口，而不是任何私人手帳內容。

正式發布包一律使用 `npm run build:production`；它會在缺少公開 Supabase 設定，或設定沒有真正進入前端檔案時中止，避免發布出看得到登入頁、卻無法送出登入的版本。

使用 Codex Sites 發布時，`.openai/hosting.json` 仍應保持不進 Git；由 Sites 的官方封裝流程在部署包內加入站台綁定。不要為了讓遠端建置讀到它而把個人的 `project_id` 提交到公開 repository。

若正式站顯示「免費雲端尚未建立」或登入按鈕停用，應視為建置失敗並停止發布；不要把這種降級畫面當成可接受的正式版本。

## Cloudflare Workers (explicit exception only)

This is not the normal production path when `.openai/hosting.json` contains a Sites binding. Only use it for an explicit Worker deployment or migration request.

正式站若啟用 Agent 雲端連結，先把 `supabase/migrations/` 套用到自己的 Supabase 專案，再部署 `exchange-concierge-sync` Edge Function。這個 Function 使用 Supabase 自動提供的 server-side secret，不能把 secret 寫入前端環境或 Git：

```bash
npx supabase db push
npx supabase functions deploy exchange-concierge-sync --no-verify-jwt
```

Edge Function 會自行驗證登入者或可撤銷的 Agent token；Agent token 只能讀取一趟旅程的最新版本並提交 pending proposals。

### Telegram Concierge（選用）

Telegram 入口需要專用 Bot，且只能在 action-time 確認後設定正式環境。以下四個值只存於 Supabase Edge Function secrets，不可寫入 `.env`、前端、提案或 Git：

- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_WEBHOOK_SECRET`
- `TELEGRAM_BOT_USERNAME`
- `EXCHANGE_COMPANION_URL`
- `EXCHANGE_COMPANION_ALLOWED_ORIGINS`（選填；preview／staging origins，以逗號分隔）

先套用 migration，再部署兩個 Function；最後才以 Telegram `setWebhook` 設定 `secret_token` 與只接收 `message` update：

```bash
npx supabase db push
npx supabase functions deploy exchange-concierge-sync --no-verify-jwt
npx supabase functions deploy telegram-concierge-webhook --no-verify-jwt
```

設定完成後須以 `getWebhookInfo` 確認正式 URL、pending update 數與最後錯誤，並用真實私人帳號完成「配對、收件、claim、pending inbox、完成通知」smoke test。不得將 Bot token 放在 command history、部署紀錄或驗證截圖中；呼叫 Telegram API 時應由安全的 secrets 注入流程完成。

第一次使用 Wrangler 時，先登入自己的 Cloudflare 帳號：

```bash
npx wrangler login
```

若帳號底下有多個 Cloudflare account，先將目標帳號的 ID 設為本機／部署環境的 `CLOUDFLARE_ACCOUNT_ID`，或在自己的 Wrangler 設定加入 `account_id`；不要把個人帳號 ID 寫回公開模板。

```bash
ALLOW_CLOUDFLARE_WORKERS_DEPLOY=1 npm run deploy:preflight
ALLOW_CLOUDFLARE_WORKERS_DEPLOY=1 npm run deploy:cloudflare
```

第一個指令只確認目前登入的 Cloudflare 帳號；第二個會重新執行全部檢查、production build，然後部署 `dist/server/wrangler.json`。部署前請先確認當下免費方案與帳號額度。

## 其他 hosting

也可部署到相容的 Cloudflare Workers 環境。若改用其他平台，先確認 Vinext／Worker build 支援、環境變數、PWA、SPA／RSC routes 與分享連結的重整行為。

部署完成後，重新測試首頁、`robots.txt`、`sitemap.xml`、canonical、JSON-LD、安全標頭、設定、旅行分享、手機安裝與社群預覽。再以無 Token、錯 Token、另一位帳號的 ID 與不允許的 Origin 測試後端，記錄 public URL 與被驗證的 Git commit。

### Telegram 行程助理

沿用已配對的 Telegram Bot。套用 `telegram_daily_assistant` 和 `telegram_itinerary_gmail_ingest` migrations，部署 `telegram-concierge-webhook` 和 `telegram-itinerary-tick`。這次的資料和設定限後端管理角色存取。購票信原文、住家和飯店起點不進網站、提案匯出或 Git。

正式環境需有 `pg_cron`、`pg_net` 和 Vault。以資料庫管理角色在 SQL Editor 執行以下設定。把範例專案網址換成已部署的 Supabase Edge Function 網址。SQL 會在資料庫內產生呼叫密鑰，Cron 從 Vault 取用，Edge Function 只比對雜湊。相同名稱的排程會更新，停用時可執行 `select cron.unschedule('exchange-telegram-itinerary');`。

```sql
do $$
declare
  secret_value text;
begin
  select decrypted_secret into secret_value
  from vault.decrypted_secrets where name = 'exchange_telegram_itinerary_tick';
  if secret_value is null then
    secret_value := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
    perform vault.create_secret(secret_value, 'exchange_telegram_itinerary_tick');
  end if;
  insert into public.telegram_itinerary_tick_guard (id, token_hash)
    values (true, encode(sha256(convert_to(secret_value, 'UTF8')), 'hex'))
    on conflict (id) do update set token_hash = excluded.token_hash;
end $$;

select cron.schedule('exchange-telegram-itinerary', '* * * * *', $job$
  select net.http_post(
    url := 'https://PROJECT-REF.supabase.co/functions/v1/telegram-itinerary-tick',
    headers := jsonb_build_object('X-Itinerary-Tick-Secret', secret.decrypted_secret),
    timeout_milliseconds := 55000
  )
  from vault.decrypted_secrets secret
  where secret.name = 'exchange_telegram_itinerary_tick'
    and exists (select 1 from public.telegram_itinerary_settings where settings @> '{"enabled":true}');
$job$);
```

`telegram_itinerary_settings` 以已配對的手帳擁有人 `user_id` 為索引。確認私有資料後再設 `enabled: true`。固定問法與 `/next`、`/leave` 沿用配對授權。晨報預設當地 08:00，交通提前量預設 45 分鐘。以下為欄位示例，範例資料不可直接開啟推播。

```json
{
  "enabled": false,
  "timeZone": "Europe/Berlin",
  "morningTime": "08:00",
  "travelLeadMinutes": 45,
  "homeAddress": "",
  "trips": { "trip-id": { "timeZone": "Europe/Paris", "morningTime": "07:30" } },
  "stays": [
    { "id": "last-hotel", "checkIn": "2026-01-03", "checkOut": "2026-01-04", "address": "已確認住宿的完整地址" }
  ],
  "details": {
    "travel:trip-id:stop-id": {
      "kind": "transport",
      "destination": "出發車站",
      "address": "車站的完整地址",
      "arriveBeforeMinutes": 15,
      "origin": "overnight",
      "routeOrigin": "last-hotel",
      "routeMinutes": 15,
      "buffers": { "walk": 5, "wait": 5, "platform": 10 },
      "platform": "13",
      "preparation": "帶紙本票"
    }
  },
  "actions": []
}
```

- `details` 用 `travel:旅程ID:站點ID`、`event:行事曆ID` 或 `task:任務ID` 補資訊。旅遊站點時間沿用手帳資料。跨日或跨時區時用帶日期及 UTC offset 的時間。`arriveBeforeMinutes` 會隨手帳開始時間更新。若補上已核對的絕對時間 `arriveAt` 或 `departAt`，也要填當時核對的 `expectedStartAt`。手帳開始時間變更時，排程會忽略過期的絕對時間。
- `origin` 可填 `home` 或 `overnight`。沿用家中設定，或找該段交通當地出發日之前一晚唯一確認的住宿。跨城估算的 `routeOrigin` 須符合該晚的住宿 ID，`routeMinutes` 填該起點的表定交通時間。導航連結只帶目的地。
- `actions` 可加私有臨時行程，填 `id`、`title`、`kind`、`date` 與其他對應欄位。類型包括 `transport`、`slot`、`call`、`school`、`email`、`stop`。可跳過填 `optional: true`，場地未確認填 `tentative: true`，完成或取消填 `status: "done"` 或 `"cancelled"`。
- 寄送紀錄按帳號及穩定項目鍵去重。Telegram 回應明確限流時會重試。網路中斷或結果不明時保留紀錄，先查 Bot 送達狀態再由管理者重試，以免重複傳送。

#### Gmail 歸檔同步

在既有已授權的 Gmail 歸檔排程成功後執行 `scripts/sync-telegram-gmail.py --archive-root <私有歸檔目錄> --rules <私有規則檔> --apply`。規則檔只在本機私有目錄保留，設為僅擁有人讀取。由管理者為該擁有人產生 32 位元組的隨機 token，只將 SHA-256 雜湊寫入 `telegram_itinerary_gmail_credentials.token_hash`。移除 `--apply` 只計算符合的事項數。腳本不開啟 Gmail、不抓附件，只從列名的已授權歸檔檔案擷取明確指令、截止和原信連結。

規則檔含 `supabaseUrl`、專用的 `syncToken` 與 `rules`。每條規則指定 `id`、歸檔檔名 `archive`、精確的 `sender` 與 `recipient`、日期界線 `after`／`through`、`subjectPattern`、選填的 `bodyPattern`、Telegram 要顯示的 `title`／`instruction`。同一規則只同步最新符合的一封。可為 `deadlinePattern` 指定具名群組 `date`，直接匹配信中的 `YYYY-MM-DD`，或指定 `year`、`month`、`day` 讀取德文完整日期，另可指定 `time` 與規則時區。日期缺失或相互矛盾時顯示待確認。可用 `cancelledPattern`／`donePattern` 處理後續狀態。已存在於手帳的同一件事，用 `ref` 指向原有項目，同件事的其他手帳項目列入 `aliases`。任一來源記錄完成或取消後，會停止提醒。
