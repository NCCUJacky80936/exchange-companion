import assert from "node:assert/strict";
import test from "node:test";
import {
  buildItinerary, completionTarget, dueItineraryDeliveries, matchCompletedTask, nextItineraryReply, parseItineraryQuestion,
} from "../supabase/functions/_shared/itinerary.ts";

const userSettings = {
  enabled: true, timeZone: "Europe/Berlin", homeAddress: "Privatweg 99, Berlin",
  stays: [
    { id: "departure-hotel", checkIn: "2026-12-03", checkOut: "2026-12-05", address: "Old Hotel, an example address" },
    { id: "destination-hotel", checkIn: "2026-12-05", checkOut: "2026-12-06", address: "New Hotel, an example address" },
  ],
};
const berlinTrain = {
  id: "christmas", kind: "transport", title: "柏林聖誕列車",
  date: "2026-12-04", startAt: "16:10", arriveAt: "15:55", departAt: "15:20",
  origin: "home", platform: "13", preparation: "帶紙本票",
  destination: "Berlin Hauptbahnhof", address: "Europaplatz 1, 10557 Berlin",
};
const friday = (time: string) => Date.parse(`2026-12-04T${time}:00+01:00`);
const itinerary = (actions: object[], settings = userSettings) => buildItinerary({}, { ...settings, actions });

test("Berlin train is due at 14:35 and includes departure, required arrival, timetabled start and paper ticket", () => {
  const plan = itinerary([berlinTrain]);
  assert.deepEqual(dueItineraryDeliveries(plan, friday("14:34")), []);
  const [delivery] = dueItineraryDeliveries(plan, friday("14:35"));
  assert.match(delivery.text, /建議出門｜15:20\n最晚到達｜15:55 前到第 13 月台\n發車｜16:10/);
  assert.match(delivery.text, /Europaplatz 1, 10557 Berlin/);
  assert.match(delivery.text, /maps\/dir\/\?api=1&destination=/);
  assert.match(delivery.text, /帶紙本票/);
  assert.match(delivery.text, /表定時間/);
  assert.doesNotMatch(delivery.text, /Privatweg|origin=/);
  assert.deepEqual(dueItineraryDeliveries(plan, friday("15:20")), []);
});

test("Saturday 00:54 is approached Friday night using the prior night's confirmed hotel", () => {
  const data = {
    ...berlinTrain, date: "2026-12-05", startAt: "00:54", arriveAt: "00:40", departAt: undefined,
    origin: "overnight", routeOrigin: "departure-hotel", routeMinutes: 25,
  };
  const [delivery] = dueItineraryDeliveries(itinerary([data]), friday("23:00"));
  assert.match(delivery.text, /建議出門｜12\/04 週五深夜 23:45/);
  assert.match(delivery.text, /發車｜12\/05 週六 00:54/);
  assert.doesNotMatch(delivery.text, /Old Hotel|New Hotel/);
  assert.doesNotMatch(nextItineraryReply(itinerary([{ ...data, routeOrigin: "destination-hotel" }]), friday("22:00")), /23:45/);
  const unknown = itinerary([data], { ...userSettings, stays: userSettings.stays.slice(1) });
  assert.match(nextItineraryReply(unknown, friday("22:00")), /你會從哪裡出發？/);
});

test("call keeps preferred arrival separate and treats an unconfirmed café as tentative", () => {
  const data = { ...berlinTrain, platform: "", preparation: "", kind: "call", title: "重要通話",
    startAt: "16:00", arriveAt: "15:45", destination: "咖啡廳" };
  const confirmed = itinerary([data]);
  assert.match(nextItineraryReply(confirmed, friday("14:00")), /希望到達｜15:45\n開始｜16:00/);
  assert.match(dueItineraryDeliveries(confirmed, friday("14:50"))[0].text, /希望到達｜15:45\n開始｜16:00/);
  const tentative = itinerary([{ ...data, tentative: true }]);
  const reply = nextItineraryReply(tentative, friday("14:00"));
  assert.match(reply, /開始｜16:00/);
  assert.match(reply, /咖啡廳（待確認）/);
  assert.doesNotMatch(reply, /15:45|15:20|導航/);
});

test("Gmail links merge into a saved calendar action, with completion and cancellation suppressing it", () => {
  const email = {
    id: "mail", kind: "email", title: "表單", ref: "event:form",
    instruction: "確認後回傳表單", emailUrl: "https://mail.google.com/mail/#all/abcd",
  };
  const form = { id: "form", title: "表單", startDate: "2026-12-04", kind: "deadline", mandatory: true };
  const now = friday("13:00");
  const plan = buildItinerary({ studyEvents: [form] }, { ...userSettings, actions: [email] });
  const result = dueItineraryDeliveries(plan, now);
  assert.equal(result.length, 1);
  assert.match(result[0].text, /確認後回傳表單/);
  assert.match(result[0].text, /2026-12-04，時間待確認/);
  assert.match(result[0].text, /mail\.google\.com/);
  const withoutDeadline = itinerary([{ ...email, ref: undefined }]);
  assert.match(nextItineraryReply(withoutDeadline, now, "task"), /截止｜待確認/);
  const cancelled = buildItinerary({ studyEvents: [form] }, { ...userSettings, actions: [{ ...email, status: "cancelled" }] });
  assert.deepEqual(dueItineraryDeliveries(cancelled, now), []);
  const completed = buildItinerary({ studyEvents: [{ ...form, status: "done" }] }, { ...userSettings, actions: [email] });
  assert.deepEqual(dueItineraryDeliveries(completed, now), []);
});

test("reschedules an existing key and keeps regular stops in the morning digest", () => {
  const stops = [
    { id: "place", kind: "stop", title: "展館", date: "2026-12-04", startAt: "10:00", optional: true, address: "Platz der Republik 1, Berlin" },
    { id: "food", kind: "stop", title: "餐廳", date: "2026-12-04", startAt: "09:00", address: "Friedrichstraße 1, Berlin" },
  ];
  const old = itinerary([berlinTrain, ...stops]);
  const changed = itinerary([{ ...berlinTrain, departAt: "15:30" }, ...stops]);
  assert.deepEqual(dueItineraryDeliveries(changed, friday("14:35")), []);
  assert.equal(dueItineraryDeliveries(changed, friday("14:45"))[0].key, dueItineraryDeliveries(old, friday("14:35"))[0].key);
  const [digest] = dueItineraryDeliveries(old, friday("08:00"));
  assert.match(digest.text, /09:00｜餐廳[\s\S]*10:00｜展館（可跳過）[\s\S]*16:10｜柏林聖誕列車/);
  assert.equal(dueItineraryDeliveries(old, friday("10:00")).length, 1);
  assert.match(nextItineraryReply(old, friday("09:01")), /柏林聖誕列車/);
  assert.equal(parseItineraryQuestion("下一步去哪？"), "travel");
  assert.equal(parseItineraryQuestion("我幾點該出門？"), "departure");
  assert.equal(parseItineraryQuestion("很想知道我幾點該出門"), null);
});

test("missing origin never falls back to start minus 45 minutes", () => {
  const plan = itinerary([{ ...berlinTrain, origin: "unknown" }]);
  assert.deepEqual(dueItineraryDeliveries(plan, friday("15:25")), []);
  assert.doesNotMatch(nextItineraryReply(plan, friday("15:05")), /15:20/);
  assert.match(nextItineraryReply(plan, friday("15:05")), /你會從哪裡出發？/);
});

test("saved itinerary edits recompute the departure and invalidate previously checked absolute times", () => {
  const withStart = (time: string) => ({
    travelPlans: [{ id: "trip", days: [{ date: "2026-12-04", activities: [{ id: "train", time,
      kind: "transport", booked: true, title: "長途列車", location: "出發車站" }] }] }],
  });
  const settings = { ...userSettings, details: { "travel:trip:train": {
    origin: "home", address: "Europaplatz 1, 10557 Berlin", arriveBeforeMinutes: 15,
    routeMinutes: 5, expectedStartAt: "16:10", departAt: "15:20",
  } } };
  const old = buildItinerary(withStart("16:10"), settings);
  const changed = buildItinerary(withStart("17:10"), settings);
  assert.deepEqual(dueItineraryDeliveries(changed, friday("14:35")), []);
  const [delivery] = dueItineraryDeliveries(changed, friday("15:35"));
  assert.equal(delivery.key, dueItineraryDeliveries(old, friday("14:35"))[0].key);
  assert.match(delivery.text, /建議出門｜16:20/);
  assert.match(delivery.text, /最晚到達｜16:55/);
  assert.doesNotMatch(delivery.text, /15:20/);
});

test("an email can link a calendar deadline and its task, preserving the task's completion", () => {
  const state = {
    tasks: [{ id: "assignment", title: "上傳作業 PDF", templateKind: "course", priority: "high",
      dueDate: "2026-12-04", status: "not-started" }],
    studyEvents: [{ id: "submission", title: "作業截止", kind: "deadline", mandatory: true,
      startDate: "2026-12-04", startTime: "23:00" }],
  };
  const settings = { ...userSettings, actions: [{
    id: "moodle", kind: "email", title: "作業期限", ref: "event:submission", aliases: ["task:assignment"],
    emailUrl: "https://mail.google.com/mail/#all/abcd", instruction: "上傳 PDF",
  }] };
  assert.equal(dueItineraryDeliveries(buildItinerary(state, settings), friday("20:00")).length, 1);
  state.tasks[0].status = "done";
  assert.deepEqual(dueItineraryDeliveries(buildItinerary(state, settings), friday("20:00")), []);
});

test("the Telegram queries separate tonight's travel from a school deadline and honor a report of completion", () => {
  const state = {
    tasks: [{ id: "he", title: "完成 Usability Engineering 作業：Report on HE", templateKind: "course", priority: "high",
      scheduledAt: "2026-12-05T00:15", dueDate: "2026-12-05", status: "not-started" }],
    studyEvents: [{ id: "deadline", title: "Usability Engineering 作業截止：Report on HE", kind: "deadline", mandatory: true,
      startDate: "2026-12-05", startTime: "00:15" }],
  };
  const settings = { ...userSettings, actions: [
    { ...berlinTrain, date: "2026-12-05", startAt: "00:54", arriveAt: "00:25", departAt: "23:30", title: "ICE 698",
      destination: "Stuttgart Hauptbahnhof", address: "Arnulf-Klett-Platz 2, 70173 Stuttgart", platform: "" },
    { id: "school", kind: "email", title: "繳交 Report on HE", ref: "event:deadline", aliases: ["task:he"],
      emailUrl: "https://mail.google.com/mail/#all/abcd", instruction: "到 Moodle 上傳 Report on HE" },
  ] };
  const now = friday("21:46");
  const plan = buildItinerary(state, settings);
  for (const question of ["travel", "departure"] as const) {
    const reply = nextItineraryReply(plan, now, question);
    assert.match(reply, /週五深夜 23:30/);
    assert.match(reply, /週六 00:54/);
    assert.doesNotMatch(reply, /Report on HE|Privatweg/);
  }
  assert.match(nextItineraryReply(plan, now, "task"), /Report on HE/);
  assert.equal(parseItineraryQuestion("下一件待辦是什麼？"), "task");
  assert.equal(completionTarget("還沒上傳 Report on HE"), "");
  assert.equal(completionTarget("完成 Report on HE"), "");
  const target = completionTarget("上傳了Report on HE\n\n要做｜到 Moodle 上傳 Report on HE");
  assert.equal(matchCompletedTask(plan, target)?.key, "event:deadline");
  const completed = buildItinerary(state, { ...settings, completedTasks: ["task:he"] });
  assert.doesNotMatch(nextItineraryReply(completed, now, "task"), /Report on HE/);
  assert.doesNotMatch(JSON.stringify(dueItineraryDeliveries(completed, now)), /Report on HE/);
});

test("departure reports missing travel data without returning unrelated tasks", () => {
  const plan = buildItinerary({ tasks: [{ id: "application", title: "填表", dueDate: "2026-12-05", status: "not-started" }] }, {});
  assert.match(nextItineraryReply(plan, friday("21:46"), "departure"), /沒有已同步的下一段旅行/);
  assert.match(nextItineraryReply(plan, friday("21:46"), "task"), /填表/);
});
