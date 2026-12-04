import { dispatchItineraries, itineraryAdmin, itineraryEnv } from "../_shared/itinerary-server.ts";
import { syncGmailActions } from "../_shared/itinerary-gmail.ts";
import { jsonResponse } from "../_shared/http.ts";
import { constantTimeEqual, sha256Hex } from "../_shared/telegram.ts";

export async function handler(request: Request): Promise<Response> {
  if (request.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);
  try {
    if (new URL(request.url).pathname.endsWith("/telegram-itinerary-tick/gmail")) return await syncGmailActions(request);
    const supplied = request.headers.get("X-Itinerary-Tick-Secret") ?? "";
    if (!/^[a-f0-9]{64}$/.test(supplied)) return jsonResponse({ error: "unauthorized" }, 401);
    const admin = itineraryAdmin();
    const guard = await admin.from("telegram_itinerary_tick_guard").select("token_hash").eq("id", true).maybeSingle();
    if (guard.error) throw guard.error;
    if (!guard.data || !constantTimeEqual(await sha256Hex(supplied), guard.data.token_hash)) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
    const result = await dispatchItineraries(admin, itineraryEnv("TELEGRAM_BOT_TOKEN"));
    return jsonResponse(result, result.failed || result.uncertain ? 502 : 200);
  } catch {
    return jsonResponse({ error: "itinerary_tick_failed" }, 500);
  }
}

if (import.meta.main) Deno.serve(handler);
