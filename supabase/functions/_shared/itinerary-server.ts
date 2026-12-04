import { createClient } from "npm:@supabase/supabase-js@2.112.2";
import { buildItinerary, dueItineraryDeliveries, telegramItineraryPayload } from "./itinerary.ts";
import { isActiveRecipeConnection } from "./recipe.ts";
import { sha256Hex } from "./telegram.ts";

type Admin = ReturnType<typeof createClient>;

export function itineraryEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error("itinerary_missing_configuration");
  return value;
}

export function itineraryAdmin(): Admin {
  const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
  return createClient(itineraryEnv("SUPABASE_URL"), keys.default || itineraryEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function loadItinerary(admin: Admin, userId: string, journeyId: string, now = Date.now()) {
  const [state, config, cloud, email] = await Promise.all([
    admin.from("private_app_states").select("state").eq("user_id", userId).maybeSingle(),
    admin.from("telegram_itinerary_settings").select("settings").eq("user_id", userId).maybeSingle(),
    admin.from("travel_plans").select("payload").eq("owner_id", userId),
    admin.from("telegram_itinerary_email_actions").select("id,action").eq("user_id", userId),
  ]);
  if (state.error || config.error || cloud.error || email.error) throw new Error("itinerary_load_failed");
  if (state.data?.state?.journey?.id !== journeyId) return null;
  const settings = config.data?.settings ?? {};
  const actions = Array.isArray(settings.actions) ? settings.actions : [];
  return buildItinerary(state.data.state, {
    ...settings,
    actions: [...actions, ...email.data.map((row) => ({ ...row.action, id: `gmail:${row.id}`, kind: "email" }))],
  }, cloud.data.map((row) => row.payload), now);
}

async function sendItinerary(token: string, chatId: number, text: string): Promise<"sent" | "retry" | "unknown"> {
  const payload = telegramItineraryPayload(text);
  let body: BodyInit;
  let headers: HeadersInit | undefined;
  let method = "sendMessage";
  if (payload.document) {
    const form = new FormData();
    form.set("chat_id", String(chatId));
    form.set("caption", text.split("\n")[0]);
    form.set("document", new Blob([payload.document], { type: "text/plain;charset=utf-8" }), "行程.txt");
    body = form;
    method = "sendDocument";
  } else {
    headers = { "Content-Type": "application/json" };
    body = JSON.stringify({ chat_id: chatId, text: payload.text, link_preview_options: { is_disabled: true } });
  }
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST", headers, body, signal: AbortSignal.timeout(8_000),
    });
    const data = await response.json().catch(() => null);
    if (response.ok && data?.ok === true) return "sent";
    if (response.status === 429 && data?.ok === false) return "retry";
    return "unknown";
  } catch {
    // Telegram has no client-supplied idempotency key. A timeout may already have reached the chat.
    return "unknown";
  }
}

export async function dispatchItineraries(admin: Admin, token: string, now = Date.now()) {
  const linkQuery = await admin.from("telegram_links")
    .select("id,user_id,journey_id,connection_id,telegram_chat_id,concierge_connections!inner(scopes,expires_at,revoked_at)")
    .is("revoked_at", null).is("concierge_connections.revoked_at", null)
    .gt("concierge_connections.expires_at", new Date(now).toISOString()).order("linked_at", { ascending: false });
  if (linkQuery.error) throw linkQuery.error;
  const settings = await admin.from("telegram_itinerary_settings").select("user_id").contains("settings", { enabled: true });
  if (settings.error) throw settings.error;
  const enabled = new Set(settings.data.map((row) => row.user_id));
  const seen = new Set<string>();
  const result = { sent: 0, retry: 0, uncertain: 0, failed: 0 };
  for (const link of linkQuery.data) {
    if (!enabled.has(link.user_id) || seen.has(link.user_id) || !isActiveRecipeConnection(link.concierge_connections, now)) continue;
    seen.add(link.user_id);
    try {
      const itinerary = await loadItinerary(admin, link.user_id, link.journey_id, now);
      if (!itinerary) continue;
      for (const delivery of dueItineraryDeliveries(itinerary, now)) {
        const key = await sha256Hex(delivery.key);
        const claim = await admin.from("telegram_itinerary_deliveries")
          .upsert({ user_id: link.user_id, delivery_key: key }, { onConflict: "user_id,delivery_key", ignoreDuplicates: true })
          .select("delivery_key").maybeSingle();
        if (claim.error) throw claim.error;
        if (!claim.data) continue;
        const release = async () => {
          const outcome = await admin.from("telegram_itinerary_deliveries").delete()
            .eq("user_id", link.user_id).eq("delivery_key", key);
          if (outcome.error) throw outcome.error;
        };
        // Refresh before sending so edits, cancellations, and revoked links supersede a pending delivery.
        let current;
        try {
          const [active, activeItinerary] = await Promise.all([
            admin.from("telegram_links").select("id,concierge_connections!inner(scopes,expires_at,revoked_at)")
              .eq("id", link.id).is("revoked_at", null).maybeSingle(),
            loadItinerary(admin, link.user_id, link.journey_id, now),
          ]);
          if (active.error) throw active.error;
          if (active.data && isActiveRecipeConnection(active.data.concierge_connections, now) && activeItinerary) {
            current = dueItineraryDeliveries(activeItinerary, now).find((candidate) => candidate.key === delivery.key);
          }
        } catch (error) {
          await release();
          throw error;
        }
        if (!current) {
          await release();
          continue;
        }
        const outcome = await sendItinerary(token, link.telegram_chat_id, current.text);
        if (outcome === "sent") {
          result.sent++;
          const marked = await admin.from("telegram_itinerary_deliveries").update({ sent_at: new Date().toISOString() })
            .eq("user_id", link.user_id).eq("delivery_key", key);
          if (marked.error) throw marked.error;
        } else if (outcome === "retry") {
          result.retry++;
          await release();
        } else {
          result.uncertain++;
        }
      }
    } catch {
      result.failed++;
    }
  }
  return result;
}
