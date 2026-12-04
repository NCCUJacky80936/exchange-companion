import { TELEGRAM_MAX_TEXT_CHARACTERS } from "./telegram.ts";

type RecordValue = Record<string, unknown>;
type Kind = "transport" | "slot" | "call" | "school" | "email" | "stop";
type AssistantOptions = {
  enabled?: boolean;
  timeZone?: string;
  morningTime?: string;
  travelLeadMinutes?: number;
  homeAddress?: string;
  completedTasks?: string[];
  trips?: Record<string, { timeZone?: string; morningTime?: string }>;
  stays?: { id: string; checkIn: string; checkOut: string; address: string }[];
  details?: Record<string, RecordValue>;
  actions?: RecordValue[];
};

type Action = {
  key: string;
  category: "travel" | "task";
  relatedKeys: string[];
  titles: string[];
  kind: Kind;
  title: string;
  date: string;
  timeZone: string;
  start: number | null;
  arrive: number | null;
  depart: number | null;
  destination: string;
  address: string;
  tentative: boolean;
  optional: boolean;
  inactive: boolean;
  preparation: string;
  platform: string;
  emailUrl: string;
  instruction: string;
  dueDate: string;
  dueAt: number | null;
  originQuestion: string;
  estimate: boolean;
  trip: string;
};

const minute = 60_000;
const day = 86_400_000;
const kinds = new Set(["transport", "slot", "call", "school", "email", "stop"]);
const formatters = new Map<string, Intl.DateTimeFormat>();

function obj(value: unknown): RecordValue {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
}

function rows(value: unknown): RecordValue[] {
  return Array.isArray(value) ? value.map(obj) : [];
}

function str(value: unknown, limit = 300): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, limit) : "";
}

function clock(value: unknown): string {
  const match = str(value).match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  return match ? `${match[1].padStart(2, "0")}:${match[2]}` : "";
}

function dateOnly(value: unknown): string {
  const date = str(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
  const time = Date.parse(date);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? date : "";
}

function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(date) + days * day).toISOString().slice(0, 10);
}

function formatter(timeZone: string): Intl.DateTimeFormat {
  const previous = formatters.get(timeZone);
  if (previous) return previous;
  const next = new Intl.DateTimeFormat("sv-SE", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  if (formatters.size < 100) formatters.set(timeZone, next);
  return next;
}

function zone(value: unknown, fallback: string): string {
  if (typeof value !== "string" || value.length > 64) return fallback;
  try {
    formatter(value);
    return value;
  } catch {
    return fallback;
  }
}

function local(at: number, timeZone: string): { date: string; time: string } {
  const [date, time] = formatter(timeZone).format(at).split(/[\s,]+/);
  return { date, time };
}

function stamp(date: string, value: unknown, timeZone: string): number | null {
  const time = clock(value);
  if (!date || !time) return null;
  const wall = Date.parse(`${date}T${time}Z`);
  const candidates = new Set<number>();
  for (const sample of [wall - day, wall, wall + day]) {
    const parts = local(sample, timeZone);
    const offset = Date.parse(`${parts.date}T${parts.time}Z`) - sample;
    const candidate = wall - offset;
    const check = local(candidate, timeZone);
    if (check.date === date && check.time === time) candidates.add(candidate);
  }
  return candidates.size === 1 ? [...candidates][0] : null;
}

function instant(value: unknown, date: string, timeZone: string): number | null {
  const text = str(value);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(text)) {
    const time = Date.parse(text);
    return Number.isFinite(time) ? time : null;
  }
  const [localDate, time] = text.split("T");
  return time ? stamp(dateOnly(localDate), time, timeZone) : stamp(date, text, timeZone);
}

function before(value: unknown, date: string, limit: number | null, timeZone: string): number | null {
  let time = instant(value, date, timeZone);
  if (time !== null && limit !== null && time > limit && clock(value)) {
    // A clock overnight needs an explicit date unless it belongs to a late-night departure.
    const arrival = local(limit, timeZone).time;
    if (arrival < "06:00" && clock(value) >= "18:00") time = stamp(shiftDate(date, -1), value, timeZone);
  }
  return time !== null && (limit === null || time <= limit) ? time : null;
}

function gmailUrl(value: unknown): string {
  const url = str(value, 500);
  return /^https:\/\/mail\.google\.com\/mail\/(?:u\/(?:\d+|[a-z\d._%+-]+@[a-z\d.-]+)\/)?#(?:all|inbox)\/[a-z\d_-]+$/i.test(url) ? url : "";
}

function bounded(value: unknown, max: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max ? value : null;
}

function originFor(data: RecordValue, options: AssistantOptions, night: string): string {
  if (data.origin === "home") return str(options.homeAddress) ? "home" : "";
  if (data.origin !== "overnight" || !night) return "";
  const stays = rows(options.stays).filter((stay) => {
    const checkIn = dateOnly(stay.checkIn);
    const checkOut = dateOnly(stay.checkOut);
    return checkIn && checkOut && checkIn <= night && night < checkOut && str(stay.address);
  });
  return stays.length === 1 ? str(stays[0].id) : "";
}

function fromRecord(key: string, data: RecordValue, options: AssistantOptions): Action | null {
  const title = str(data.title, 130);
  if (!title) return null;
  const trip = str(data.trip);
  const timeZone = zone(data.timeZone, zone(options.trips?.[trip]?.timeZone, zone(options.timeZone, "Europe/Berlin")));
  const kind = kinds.has(str(data.kind)) ? data.kind as Kind : "stop";
  const dueDate = dateOnly(data.dueDate);
  const start = instant(data.startAt, dateOnly(data.date) || dueDate, timeZone);
  const dueAt = instant(data.dueAt, dueDate || dateOnly(data.date), timeZone);
  const occurrence = start ?? dueAt;
  const date = occurrence === null ? dateOnly(data.date) || dueDate : local(occurrence, timeZone).date;
  const tentative = data.tentative === true;
  const requiresRoute = kind === "transport" || kind === "slot" || kind === "call" || Boolean(data.origin);
  const arrivalLead = bounded(data.arriveBeforeMinutes, 720);
  const arrive = tentative ? null : start !== null && arrivalLead !== null
    ? start - arrivalLead * minute
    : before(data.arriveAt, date, start, timeZone);
  const routeMinutes = bounded(data.routeMinutes, 720);
  const buffers = obj(data.buffers);
  const defaultBuffer = kind === "transport" ? 10 : 5;
  const buffer = (bounded(buffers.walk, 120) ?? defaultBuffer)
    + (bounded(buffers.wait, 120) ?? defaultBuffer)
    + (bounded(buffers.platform, 120) ?? (kind === "transport" ? 10 : 0));
  const address = tentative ? "" : str(data.address);
  const fixed = before(data.departAt, date, arrive ?? start, timeZone);
  const origin = originFor(data, options, date ? shiftDate(date, -1) : "");
  const routeMatches = Boolean(origin && (origin === "home" || data.routeOrigin === origin));
  const estimated = arrive !== null && routeMinutes !== null && routeMatches
    ? arrive - (routeMinutes + buffer) * minute : null;
  const depart = address && origin && !tentative ? fixed ?? estimated : null;
  const originQuestion = requiresRoute && !tentative && !origin ? "你會從哪裡出發？" : "";
  return {
    key, kind, title, date, timeZone, start, arrive, depart,
    category: data.category === "task" || kind === "school" || kind === "email" ? "task" : "travel",
    relatedKeys: [key], titles: [title],
    destination: str(data.destination),
    address, tentative, originQuestion,
    optional: data.optional === true,
    inactive: ["done", "cancelled", "not-applicable"].includes(str(data.status)),
    preparation: str(data.preparation, 420), platform: str(data.platform, 50),
    emailUrl: gmailUrl(data.emailUrl), instruction: str(data.instruction, 480),
    dueDate, dueAt, estimate: fixed === null && depart !== null, trip,
  };
}

function sameTitle(left: string, right: string): boolean {
  const normalize = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const title = normalize(left);
  return Boolean(title && title === normalize(right));
}

function corroborates(action: Action, email: Action): boolean {
  if (action.emailUrl && action.emailUrl === email.emailUrl) return true;
  return Boolean(action.date && action.date === email.date && sameTitle(action.title, email.title));
}

function emailEnrichment(primary: Action, email: Action): Action {
  return {
    ...primary,
    relatedKeys: [...new Set([...primary.relatedKeys, ...email.relatedKeys])],
    titles: [...new Set([...primary.titles, ...email.titles])],
    emailUrl: email.emailUrl || primary.emailUrl,
    instruction: email.instruction || primary.instruction,
    dueDate: primary.dueDate || email.dueDate,
    dueAt: primary.dueAt ?? email.dueAt,
    inactive: primary.inactive || email.inactive,
  };
}

export function buildItinerary(stateValue: unknown, settingsValue: unknown, cloudPlans: unknown[] = [], now = Date.now()) {
  const state = obj(stateValue);
  const settings = obj(settingsValue) as AssistantOptions;
  const byKey = new Map<string, Action>();
  const trips: { id: string; start: string; end: string }[] = [];
  const plans = new Map(rows(state.travelPlans).map((plan) => [str(plan.id), plan]));
  for (const plan of rows(cloudPlans)) {
    const id = str(plan.id);
    const saved = plans.get(id);
    if (!saved || str(plan.updatedAt) >= str(saved.updatedAt)) plans.set(id, plan);
  }
  const add = (key: string, value: RecordValue) => {
    const details = obj(settings.details?.[key]);
    const merged = { ...value, ...details };
    if (value.startAt && (details.arriveAt || details.departAt)) {
      const timeZone = zone(merged.timeZone, zone(settings.trips?.[str(merged.trip)]?.timeZone, zone(settings.timeZone, "Europe/Berlin")));
      const date = dateOnly(value.date);
      const currentStart = instant(value.startAt, date, timeZone);
      const checkedStart = instant(details.expectedStartAt, date, timeZone);
      if (checkedStart === null || checkedStart !== currentStart) {
        merged.arriveAt = value.arriveAt;
        merged.departAt = value.departAt;
      }
    }
    const action = fromRecord(key, merged, settings);
    if (action) byKey.set(key, action);
  };
  for (const [trip, plan] of plans) {
    if (!trip) continue;
    const start = dateOnly(plan.startDate);
    const end = dateOnly(plan.endDate);
    if (start && end) trips.push({ id: trip, start, end });
    for (const dateRow of rows(plan.days)) {
      for (const stop of rows(dateRow.activities)) {
        const id = str(stop.id);
        if (!id || stop.kind === "note") continue;
        const notes = str(stop.notes, 2000);
        const title = str(stop.title);
        const transport = stop.kind === "transport"
          && (stop.booked === true || /(?:ICE|IC|EC|RJX|NJ)\s*\d|夜車|長途|機場航班|聖誕列車|高鐵|Eurostar|FlixBus|飛機|航班/i.test(title))
          && !/市區|電車|捷運|地鐵|U[- ]?Bahn|S[- ]?Bahn|tram/i.test(title);
        add(`travel:${trip}:${id}`, {
          trip, title: stop.title, date: dateRow.date, startAt: stop.time, destination: stop.location,
          kind: transport ? "transport" : stop.booked === true && stop.kind === "place" ? "slot" : "stop",
          optional: stop.optional === true || /可跳過|可選景點|\boptional\b/i.test(notes),
          address: stop.address || (/\d/.test(str(stop.location))
            && /,|straße|strasse|street|platz|road/i.test(str(stop.location)) ? stop.location : undefined),
          preparation: /紙本票|print(?:ed)? ticket/i.test(notes) ? "帶紙本票" : undefined,
        });
      }
    }
  }
  for (const task of rows(state.tasks)) {
    const id = str(task.id);
    if (!id) continue;
    const emailUrl = gmailUrl(task.sourceUrl);
    const kind = task.templateKind === "school-admin" || (task.templateKind === "course" && task.priority === "high")
      ? "school" : emailUrl && task.priority === "high" ? "email" : "stop";
    add(`task:${id}`, {
      title: task.title, category: "task", kind, status: task.status, dueDate: task.dueDate, timeZone: task.timeZone,
      startAt: task.scheduledAt, destination: task.location, emailUrl,
      instruction: task.description,
    });
  }
  for (const event of rows(state.studyEvents)) {
    const id = str(event.id);
    if (!id) continue;
    const schoolDeadline = event.kind === "deadline" && event.mandatory === true;
    const fixed = event.mandatory === true && ["exam", "orientation"].includes(str(event.kind));
    const first = dateOnly(event.startDate);
    if (!first) continue;
    const timeZone = zone(settings.timeZone, "Europe/Berlin");
    const today = local(now, timeZone).date;
    const last = dateOnly(event.endDate) || shiftDate(today, 7);
    const weekday = bounded(event.weekday, 6) ?? new Date(first).getUTCDay();
    const dates = event.repeatWeekly === true
      ? Array.from({ length: 8 }, (_, offset) => shiftDate(today, offset))
        .filter((date) => first <= date && date <= last && new Date(date).getUTCDay() === weekday)
      : [first];
    for (const date of dates) {
      const key = `event:${id}${event.repeatWeekly === true ? `:${date}` : ""}`;
      add(key, {
        title: event.title, category: "task", date, startAt: schoolDeadline ? undefined : event.startTime,
        dueAt: schoolDeadline ? event.startTime : undefined, destination: event.location || event.classroom,
        status: event.status, kind: schoolDeadline ? "school" : fixed ? "slot" : "stop",
        dueDate: schoolDeadline ? date : undefined, optional: event.mandatory === false,
      });
    }
  }
  for (const source of rows(settings.actions)) {
    const id = str(source.id);
    if (!id) continue;
    const linked = str(source.ref);
    const email = fromRecord(`private:${id}`, source, settings);
    if (source.kind === "email" && email?.emailUrl) {
      const matches = [...byKey.values()].filter((item) => item.kind !== "email" && corroborates(item, email));
      const primary = linked ? byKey.get(linked) : matches.length === 1 ? matches[0] : undefined;
      if (linked && !primary) continue;
      if (primary) {
        const aliases = Array.isArray(source.aliases) ? source.aliases.map((alias) => str(alias)) : [];
        const related = aliases.filter((alias) => alias !== primary.key).map((alias) => byKey.get(alias)).filter((item): item is Action => Boolean(item));
        const grouped = related.reduce((current, item) => emailEnrichment(current, item), primary);
        const enriched = emailEnrichment(grouped, email);
        if (enriched.kind === "stop") enriched.kind = "email";
        for (const item of related) byKey.delete(item.key);
        byKey.set(primary.key, enriched);
        continue;
      }
    }
    if (!linked && (source.kind !== "email" || email?.emailUrl)) add(`private:${id}`, source);
  }
  // Existing Gmail-derived tasks can be paired to a saved calendar item without editing either source.
  for (const action of byKey.values()) {
    if (!action.emailUrl || !/^(task|private):/.test(action.key)) continue;
    const matches = [...byKey.values()].filter((other) => other.key !== action.key
      && (other.key.startsWith("event:") || other.key.startsWith("travel:")) && corroborates(other, action));
    if (matches.length !== 1) continue;
    const primary = matches[0];
    const enriched = emailEnrichment(primary, action);
    if (enriched.kind === "stop") enriched.kind = "email";
    byKey.set(primary.key, enriched);
    byKey.delete(action.key);
  }
  // Templates can contain the same message in multiple task lists.
  const output = new Map<string, Action>();
  for (const action of byKey.values()) {
    const identity = action.emailUrl && action.kind === "email" ? `gmail:${action.emailUrl.split("/").at(-1)}` : action.key;
    const previous = output.get(identity);
    output.set(identity, previous ? emailEnrichment(previous, action) : action);
  }
  const actions = [...output.entries()].filter(([, action]) => !action.inactive)
    .map(([, action]) => action);
  return { actions, settings, trips };
}

type Itinerary = ReturnType<typeof buildItinerary>;
type Delivery = { key: string; text: string };

type ItineraryQuestion = "travel" | "departure" | "task";

export function parseItineraryQuestion(text: string): ItineraryQuestion | null {
  const clean = text.trim().replace(/[？?]$/, "");
  if (clean === "下一步去哪" || /^\/next(?:@[A-Za-z0-9_]{5,32})?$/i.test(clean)) return "travel";
  if (clean === "我幾點該出門" || /^\/leave(?:@[A-Za-z0-9_]{5,32})?$/i.test(clean)) return "departure";
  if (clean === "下一件待辦是什麼" || /^\/tasks(?:@[A-Za-z0-9_]{5,32})?$/i.test(clean)) return "task";
  return null;
}

function isCompleted(action: Action, settings: AssistantOptions): boolean {
  return action.category === "task" && Array.isArray(settings.completedTasks)
    && action.relatedKeys.some((key) => settings.completedTasks?.includes(key));
}

export function completionTarget(text: string): string {
  const line = text.trim().split(/\r?\n/, 1)[0].trim();
  const match = line.match(/^(?:我\s*)?(?:已經\s*|已\s*)?(?:完成|上傳|繳交|提交)(了|完了)?\s*(.+?)[。！!]*$/u);
  if (!match || (!match[1] && !/^(?:我\s*)?已/.test(line))) return "";
  return match[2].trim();
}

export function matchCompletedTask(itinerary: Itinerary, target: string): Action | null {
  const normalize = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const name = normalize(target);
  if (target.length > 130 || !name) return null;
  const matches = itinerary.actions.filter((action) => action.category === "task" && action.titles.some((title) => {
    const saved = normalize(title);
    return saved === name || (name.length >= 7 && saved.includes(name));
  }));
  return matches.length === 1 ? matches[0] : null;
}

function timeLabel(at: number, action: Action, now: number): string {
  const { date, time } = local(at, action.timeZone);
  const overnight = action.start !== null && local(action.start, action.timeZone).time < "06:00"
    && date === shiftDate(local(action.start, action.timeZone).date, -1) && time >= "18:00";
  if (overnight || date !== local(now, action.timeZone).date) {
    const weekday = "日一二三四五六"[new Date(date).getUTCDay()];
    return `${date.slice(5).replace("-", "/")} 週${weekday}${overnight ? "深夜" : ""} ${time}`;
  }
  return time;
}

function navigation(address: string, destination: string): string {
  const query = encodeURIComponent(address || destination);
  return address
    ? `導航 https://www.google.com/maps/dir/?api=1&destination=${query}`
    : `地點搜尋 https://www.google.com/maps/search/?api=1&query=${query}`;
}

function locationLines(action: Action): string[] {
  const lines = action.destination ? [`地點｜${action.destination}${action.tentative ? "（待確認）" : ""}`] : [];
  if (action.tentative) return lines.length ? lines : ["地點待確認"];
  if (action.kind === "email" || action.kind === "school") {
    if (!action.address && !action.destination) return [];
  }
  lines.push(action.address ? `地址｜${action.address}` : "完整地址待確認");
  if (action.address || action.destination) lines.push(navigation(action.address, action.destination));
  return lines;
}

function actionText(action: Action, now: number): string {
  const lines = [action.title];
  if (action.instruction) lines.push(`要做｜${action.instruction}`);
  if (action.start !== null) {
    const label = action.kind === "transport"
      ? /航班|飛機|flight/i.test(action.title) ? "起飛" : "發車"
      : "開始";
    lines.push(`${label}｜${timeLabel(action.start, action, now)}`);
  } else if (action.category === "travel") {
    lines.push("開始時間待確認");
  }
  if (action.category === "task" || action.emailUrl) {
    const due = action.dueAt !== null ? timeLabel(action.dueAt, action, now)
      : action.dueDate ? `${action.dueDate}，時間待確認` : "待確認";
    lines.push(`截止｜${due}`);
  }
  if (action.depart !== null) {
    const late = action.depart <= now ? "（時間已到）" : "";
    lines.splice(1, 0, `建議出門｜${timeLabel(action.depart, action, now)}${late}${action.estimate ? "（含轉乘緩衝的估算）" : ""}`);
  } else if (action.originQuestion) {
    lines.push(action.originQuestion);
  } else if (action.category === "travel") {
    lines.push("建議出門時間待確認");
  }
  if (action.arrive !== null) {
    const label = action.kind === "call" ? "希望到達" : "最晚到達";
    lines.splice(action.depart === null ? 1 : 2, 0, `${label}｜${timeLabel(action.arrive, action, now)}${action.kind === "call" ? "" : " 前"}${action.platform ? `到第 ${action.platform} 月台` : ""}`);
  }
  lines.push(...locationLines(action));
  if (action.preparation) lines.push(`準備｜${action.preparation}`);
  if (action.kind === "transport" && action.start !== null) lines.push("以上為表定時間");
  if (action.emailUrl) lines.push(`原信｜${action.emailUrl}`);
  return lines.join("\n");
}

function safeText(value: string, settings: AssistantOptions): string {
  const homeAddress = str(settings.homeAddress);
  if (!homeAddress) return value;
  const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = new RegExp([homeAddress, encodeURIComponent(homeAddress)].map(escaped).join("|"), "giu");
  return value.split("\n").map((line) => line.replace(matches, "（住址已隱藏）")).join("\n");
}

function deadline(action: Action): number | null {
  if (action.start !== null || action.dueAt !== null) return action.start ?? action.dueAt;
  const date = action.dueDate || action.date;
  return date ? stamp(shiftDate(date, 1), "00:00", action.timeZone) : null;
}

function actionTime(action: Action): number | null {
  return action.depart ?? action.arrive ?? action.start ?? action.dueAt
    ?? (action.dueDate ? deadline(action) : action.date ? stamp(action.date, "12:00", action.timeZone) : null);
}

export function nextItineraryReply(itinerary: Itinerary, now = Date.now(), question: ItineraryQuestion = "travel"): string {
  const actions = itinerary.actions.filter((action) => {
    if (action.optional || isCompleted(action, itinerary.settings)) return false;
    if (question === "task") {
      return action.category === "task" && (action.kind === "school" || action.kind === "email"
        || action.key.startsWith("task:")) && (deadline(action) ?? Infinity) >= now;
    }
    if (action.category !== "travel" || (question === "departure" && !action.destination && !action.address
      && action.kind !== "transport")) return false;
    return (deadline(action) ?? Infinity) >= now && (action.kind !== "stop" || action.date);
  });
  actions.sort((left, right) => (actionTime(left) ?? Infinity) - (actionTime(right) ?? Infinity));
  if (actions.length) return safeText(actionText(actions[0], now), itinerary.settings);
  if (question === "task") return "目前沒有已存的待辦。";
  return "目前沒有已同步的下一段旅行行程。";
}

function morningDelivery(itinerary: Itinerary, now: number): Delivery | null {
  const { settings, trips, actions } = itinerary;
  const defaultZone = zone(settings.timeZone, "Europe/Berlin");
  const activeTrips = trips.filter((trip) => {
    const tripZone = zone(settings.trips?.[trip.id]?.timeZone, defaultZone);
    const date = local(now, tripZone).date;
    return trip.start <= date && date <= trip.end;
  });
  const primary = activeTrips.find((trip) => settings.trips?.[trip.id]) ?? activeTrips[0];
  const rule = primary ? settings.trips?.[primary.id] : undefined;
  const timeZone = zone(rule?.timeZone, defaultZone);
  const { date, time } = local(now, timeZone);
  const morning = clock(rule?.morningTime) || clock(settings.morningTime) || "08:00";
  if (time < morning || time >= "12:00") return null;
  const today = actions.filter((action) => {
    if (isCompleted(action, settings)) return false;
    const localDate = local(now, action.timeZone).date;
    return action.date === localDate
      || (action.start !== null && action.date === shiftDate(localDate, 1)
        && local(action.start, action.timeZone).time < "06:00");
  }).sort((left, right) => (left.start ?? deadline(left) ?? Infinity) - (right.start ?? deadline(right) ?? Infinity));
  const parts = [`${date} 行程`];
  for (const action of today) {
    const timeLabelText = action.start !== null
      ? timeLabel(action.start, action, now)
      : action.dueAt !== null ? `${timeLabel(action.dueAt, action, now)} 截止`
      : action.dueDate ? "今日截止（時間待確認）" : "時間待確認";
    parts.push([
      `${timeLabelText}｜${action.title}${action.optional ? "（可跳過）" : ""}`,
      action.depart !== null ? `建議出門｜${timeLabel(action.depart, action, now)}` : action.originQuestion,
      ...locationLines(action),
      action.preparation ? `準備｜${action.preparation}` : "",
      action.instruction,
      action.emailUrl,
    ].filter(Boolean).join("\n"));
  }
  if (parts.length === 1) parts.push("今天沒有已存的行程。");
  return { key: `morning:${date}`, text: safeText(parts.join("\n\n"), settings) };
}

function reminderTime(action: Action, settings: AssistantOptions): number | null {
  if (action.kind === "transport") {
    const choice = bounded(settings.travelLeadMinutes, 60);
    const lead = choice !== null && choice >= 30 ? choice : 45;
    return action.depart === null ? null : action.depart - lead * minute;
  }
  if (action.kind === "slot" || action.kind === "call") {
    const anchor = action.depart ?? action.arrive ?? action.start;
    return anchor === null ? null : anchor - 30 * minute;
  }
  if (action.kind === "school" || action.kind === "email") {
    const date = action.dueDate;
    return action.dueAt !== null ? action.dueAt - day : date ? stamp(shiftDate(date, -1), "09:00", action.timeZone) : null;
  }
  return null;
}

export function dueItineraryDeliveries(itinerary: Itinerary, now = Date.now()): Delivery[] {
  const { settings, actions } = itinerary;
  if (settings.enabled !== true) return [];
  const morning = morningDelivery(itinerary, now);
  const deliveries = morning ? [morning] : [];
  const checked = new Set<string>();
  for (const action of actions) {
    if (action.optional || action.kind === "stop" || checked.has(action.key) || isCompleted(action, settings)) continue;
    const due = reminderTime(action, settings);
    const end = action.kind === "transport" ? action.depart : deadline(action);
    const missingDeadline = due === null && (action.kind === "email" || action.kind === "school");
    if (end !== null && now >= end) continue;
    if (!missingDeadline && (due === null || due > now || end === null)) continue;
    checked.add(action.key);
    deliveries.push({ key: `reminder:${action.key}`, text: safeText(actionText(action, now), settings) });
  }
  return deliveries;
}

export function telegramItineraryPayload(text: string): { text?: string; document?: string } {
  // Telegram text is bounded. An exceptionally long day remains a single complete message.
  return Array.from(text).length <= TELEGRAM_MAX_TEXT_CHARACTERS ? { text } : { document: text };
}
