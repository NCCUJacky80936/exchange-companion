import { jsonResponse, readJsonBodyWithLimit } from "./http.ts";
import { itineraryAdmin } from "./itinerary-server.ts";
import { sha256Hex } from "./telegram.ts";

type Fields = Record<string, unknown>;

function record(value: unknown): Fields | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : null;
}

function reference(value: unknown): value is string {
  return typeof value === "string" && /^(task|event|travel):[a-z0-9_:-]{1,140}$/i.test(value);
}

function parseAction(value: unknown) {
  const row = record(value);
  if (!row || typeof row.id !== "string" || !/^[a-z0-9_-]{1,100}$/i.test(row.id)) return null;
  const action = record(row.action);
  if (!action || typeof action.title !== "string" || typeof action.instruction !== "string"
    || !action.title.trim() || action.title.length > 130 || !action.instruction.trim() || action.instruction.length > 480
    || typeof action.emailUrl !== "string" || !/^https:\/\/mail\.google\.com\/mail\/u\/[a-z\d._%+-]+@[a-z\d.-]+\/#all\/[a-f0-9]+$/i.test(action.emailUrl)) return null;
  return {
    id: row.id,
    action: {
      title: action.title, instruction: action.instruction, emailUrl: action.emailUrl,
      ...(reference(action.ref) ? { ref: action.ref } : {}),
      ...(Array.isArray(action.aliases) ? { aliases: action.aliases.filter(reference).slice(0, 10) } : {}),
      ...(typeof action.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(action.dueDate) ? { dueDate: action.dueDate } : {}),
      ...(typeof action.dueAt === "string" && /^\d{1,2}:\d{2}$/.test(action.dueAt) ? { dueAt: action.dueAt } : {}),
      ...(typeof action.timeZone === "string" && /^[A-Za-z0-9_+/-]{1,64}$/.test(action.timeZone) ? { timeZone: action.timeZone } : {}),
      ...(action.status === "done" || action.status === "cancelled" ? { status: action.status } : {}),
    },
  };
}

export async function syncGmailActions(request: Request): Promise<Response> {
  const supplied = request.headers.get("X-Itinerary-Gmail-Token") ?? "";
  if (!/^[a-f0-9]{64}$/.test(supplied)) return jsonResponse({ error: "unauthorized" }, 401);
  const admin = itineraryAdmin();
  const account = await admin.from("telegram_itinerary_gmail_credentials").select("user_id")
    .eq("token_hash", await sha256Hex(supplied)).maybeSingle();
  if (account.error) throw account.error;
  if (!account.data) return jsonResponse({ error: "unauthorized" }, 401);
  let rows: unknown;
  try {
    rows = await readJsonBodyWithLimit(request, 32_768);
  } catch {
    return jsonResponse({ error: "invalid_gmail_actions" }, 400);
  }
  if (!Array.isArray(rows) || !rows.length || rows.length > 20) return jsonResponse({ error: "invalid_gmail_actions" }, 400);
  const actions = rows.map(parseAction);
  if (actions.some((action) => !action) || new Set(actions.map((action) => action?.id)).size !== actions.length) {
    return jsonResponse({ error: "invalid_gmail_actions" }, 400);
  }
  const userId = account.data.user_id;
  const stored = await admin.from("telegram_itinerary_email_actions")
    .upsert(actions.map((action) => ({ ...action!, user_id: userId })), { onConflict: "user_id,id" });
  if (stored.error) throw stored.error;
  return jsonResponse({ synced: actions.length });
}
