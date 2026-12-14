import { bestPostTime, hashtagsFor, Lang, LOCALE_TAGS } from "@payrio/core";
import type { Ctx } from "../context.js";
import { HttpError, notFound } from "../errors.js";
import { getIntegration, isConfigured, logIntegration } from "../integrations/config.js";
import { http } from "../integrations/http.js";
import { defaultLang } from "../i18n.js";
import { upcomingEvents } from "./event-planning.js";
import { forecastRange, todayLocal } from "./forecast.js";
import { listSignals, productTrends } from "./market.js";

/**
 * Social media planner: post suggestions that fit what is coming up (own events, events nearby,
 * holidays, weather, quiet days) and what guests are interested in (trends linked to the menu,
 * content formats that work now). Suggestions are taken over into the plan, edited, scheduled and
 * published to Facebook and Instagram through the Meta Graph API (demo mode without a token).
 */

export type Channel = "instagram" | "facebook" | "tiktok" | "google";
export type PostFormat = "post" | "reel" | "story" | "carousel";

export interface PostSuggestion {
  key: string;
  date: string;
  time: string;
  topic: "event" | "local_event" | "holiday" | "trend" | "format" | "quiet_day" | "weather";
  channels: Channel[];
  format: PostFormat;
  caption: string;
  hashtags: string[];
  image_idea: string;
  reason: string;
  product_id: string | null;
  simulated: boolean;
  /** already taken over into the plan */
  planned: boolean;
}

const C: Record<Lang, Record<string, string>> = {
  de: {
    ownEventAnnounce: "Save the date: {name} am {day}! 🎉 Sichert euch jetzt euren Platz – Reservierung per Link in der Bio oder direkt bei uns.",
    ownEventTomorrow: "Morgen ist es so weit: {name}! Wir freuen uns auf euch. Letzte Plätze noch frei. ✨",
    ownEventImage: "Vorbereitung im Team, Deko, Bühne oder das Event-Gericht im Close-up",
    localEvent: "{name} steht an! Vorher stärken oder danach anstoßen? Wir sind ganz in der Nähe und haben für euch geöffnet. 🍻",
    localEventStory: "Heute {name}: Kommt vorbei – kalte Getränke und schnelle Küche warten auf euch!",
    localEventImage: "Team mit Getränken in Event-Farben, Weg vom Veranstaltungsort zu uns",
    holiday: "{name} am {day}: Feiert mit uns! Jetzt Tisch reservieren – die Plätze sind begehrt. 💛",
    holidayImage: "Festlich gedeckter Tisch oder Menü-Highlight des Tages",
    trend: "Alle reden über {trend} – bei uns gibt's {product}! Schon probiert? Schreibt uns eure Meinung in die Kommentare. 👇",
    trendImage: "Reel: {product} in der Zubereitung, Close-up mit Ton (Food-ASMR)",
    format: "Ein Blick hinter die Kulissen: So entsteht bei uns jeden Tag euer Lieblingsessen. 👩‍🍳",
    formatImage: "15–30 Sekunden aus Küche oder Bar, Hochformat, ohne Text-Overlays starten",
    quiet: "Kleiner Tipp für {day}: {offer}. Wir freuen uns auf euch! 🙌",
    quietOffer: "Happy Hour von 17 bis 19 Uhr",
    quietImage: "Zwei Drinks auf dem Tresen, warmes Licht",
    hot: "Sonne satt! ☀️ Unsere Terrasse ist offen und die Drinks sind eiskalt. Wir sehen uns!",
    hotImage: "Terrasse mit Sonnenschirmen und einem beschlagenen Glas",
    rain: "Regenwetter? Wir liefern – oder ihr macht es euch bei uns gemütlich. ☔",
    rainImage: "Dampfende Suppe oder Heißgetränk am Fenster mit Regentropfen",
    reasonOwnEvent: "Eigenes Event", reasonLocal: "Event in der Nähe, +{impact} % Nachfrage erwartet", reasonHoliday: "Feier-/Anlasstag", reasonTrend: "Trend +{change} %",
    reasonFormat: "Format mit hoher Reichweite", reasonQuiet: "Ruhiger Tag laut Prognose ({pct})", reasonHot: "Heiß, {temp} °C", reasonRain: "Regen, {mm} mm",
  },
  en: {
    ownEventAnnounce: "Save the date: {name} on {day}! 🎉 Grab your seat now – book via the link in bio or with us.",
    ownEventTomorrow: "Tomorrow is the day: {name}! We can't wait to see you. Last seats available. ✨",
    ownEventImage: "Team preparing, decoration, stage or the event dish in close-up",
    localEvent: "{name} is coming up! Fuel up before or celebrate after? We're just around the corner and open for you. 🍻",
    localEventStory: "{name} today: drop by – cold drinks and a quick kitchen are waiting for you!",
    localEventImage: "Team with drinks in the event colours, the way from the venue to us",
    holiday: "{name} on {day}: celebrate with us! Book your table now – seats go fast. 💛",
    holidayImage: "Festive table or the menu highlight of the day",
    trend: "Everyone's talking about {trend} – try our {product}! Tried it yet? Tell us in the comments. 👇",
    trendImage: "Reel: {product} being made, close-up with sound (food ASMR)",
    format: "Behind the scenes: this is how your favourite food is made every day. 👩‍🍳",
    formatImage: "15–30 seconds from the kitchen or bar, portrait, start without text overlays",
    quiet: "Tip for {day}: {offer}. See you there! 🙌",
    quietOffer: "happy hour from 5 to 7 pm",
    quietImage: "Two drinks on the counter, warm light",
    hot: "Sunshine! ☀️ Our terrace is open and the drinks are ice cold. See you!",
    hotImage: "Terrace with parasols and a frosted glass",
    rain: "Rainy day? We deliver – or get cosy with us. ☔",
    rainImage: "Steaming soup or hot drink by a rainy window",
    reasonOwnEvent: "Own event", reasonLocal: "Event nearby, +{impact} % demand expected", reasonHoliday: "Holiday or occasion", reasonTrend: "Trend +{change} %",
    reasonFormat: "High-reach format", reasonQuiet: "Quiet day forecast ({pct})", reasonHot: "Hot, {temp} °C", reasonRain: "Rain, {mm} mm",
  },
  ka: {
    ownEventAnnounce: "დაიმახსოვრეთ: {name} – {day}! 🎉 დაჯავშნეთ ადგილი ახლავე – ბმული ბიოში ან პირდაპირ ჩვენთან.",
    ownEventTomorrow: "ხვალ არის: {name}! მოუთმენლად გელით. ბოლო ადგილები ჯერ თავისუფალია. ✨",
    ownEventImage: "გუნდი ემზადება, დეკორაცია, სცენა ან ღონისძიების კერძი ახლო ხედით",
    localEvent: "მალე {name}! ძალის მოკრება წინ თუ აღნიშვნა შემდეგ? ჩვენ ახლოს ვართ და ღია ვართ თქვენთვის. 🍻",
    localEventStory: "დღეს {name}: შემოგვიარეთ – ცივი სასმელები და სწრაფი სამზარეულო გელოდებათ!",
    localEventImage: "გუნდი სასმელებით ღონისძიების ფერებში, გზა ადგილიდან ჩვენამდე",
    holiday: "{name} – {day}: იზეიმეთ ჩვენთან! დაჯავშნეთ მაგიდა ახლავე. 💛",
    holidayImage: "სადღესასწაულოდ გაწყობილი მაგიდა ან დღის მთავარი კერძი",
    trend: "ყველა {trend}-ზე საუბრობს – ჩვენთან არის {product}! უკვე გასინჯეთ? დაგვიწერეთ კომენტარებში. 👇",
    trendImage: "რილსი: {product}-ის მომზადება, ახლო ხედი ხმით (Food ASMR)",
    format: "კულისებს მიღმა: ასე მზადდება ყოველდღე თქვენი საყვარელი კერძი. 👩‍🍳",
    formatImage: "15–30 წამი სამზარეულოდან ან ბარიდან, ვერტიკალურად",
    quiet: "რჩევა {day}-ისთვის: {offer}. გელოდებით! 🙌",
    quietOffer: "Happy Hour 17:00-დან 19:00-მდე",
    quietImage: "ორი სასმელი დახლზე, თბილი შუქი",
    hot: "მზიანი დღეა! ☀️ ტერასა ღიაა და სასმელები ყინულივით ცივია. გელით!",
    hotImage: "ტერასა ქოლგებით და ცივი ჭიქა",
    rain: "წვიმს? ჩვენ მოგიტანთ – ან მოდით და გათბით ჩვენთან. ☔",
    rainImage: "ორთქლიანი წვნიანი ან ცხელი სასმელი წვიმიან ფანჯარასთან",
    reasonOwnEvent: "საკუთარი ღონისძიება", reasonLocal: "ღონისძიება ახლოს, მოსალოდნელია +{impact} % მოთხოვნა", reasonHoliday: "დღესასწაული", reasonTrend: "ტრენდი +{change} %",
    reasonFormat: "ფორმატი დიდი წვდომით", reasonQuiet: "მშვიდი დღე პროგნოზით ({pct})", reasonHot: "ცხელა, {temp} °C", reasonRain: "წვიმა, {mm} მმ",
  },
};

const DAY = 86_400_000;
const addDays = (date: string, n: number) => new Date(new Date(`${date}T00:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);
const ALL: Channel[] = ["instagram", "facebook"];

/** Post suggestions for the next days. */
export async function socialSuggestions(ctx: Ctx, locationId: string, opts: { days?: number; lang?: Lang } = {}): Promise<PostSuggestion[]> {
  const lang = opts.lang ?? defaultLang(ctx);
  const tr = (key: string, vars: Record<string, string | number> = {}) => C[lang][key].replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] == null ? m : String(vars[k])));
  const day = (date: string) => new Intl.DateTimeFormat(LOCALE_TAGS[lang], { weekday: "long", day: "numeric", month: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
  const today = todayLocal();
  const n = Math.min(Math.max(opts.days ?? 14, 3), 21);
  const f = await forecastRange(ctx, { locationId, from: today, days: n });
  const city = f.location.city;
  const extra = getIntegration(ctx.db, "social").hashtags ?? [];
  const tags = (keywords: (string | null | undefined)[] = []) => hashtagsFor({ city, keywords, extra });
  const shares = (date: string) => f.hourly[new Date(`${date}T00:00:00Z`).getUTCDay()];
  const out: Omit<PostSuggestion, "planned">[] = [];
  const add = (s: Omit<PostSuggestion, "planned">) => {
    if (s.date < today) s.date = today;
    out.push(s);
  };

  // own events: announce a week before and remind the day before
  for (const e of upcomingEvents(ctx, n + 7, locationId).filter((x) => ["own_event", "promotion"].includes(x.kind))) {
    const d = e.starts_at.slice(0, 10);
    if (addDays(d, -7) >= today) add({ key: `own-event-7:${e.id}`, date: addDays(d, -7), time: bestPostTime(shares(addDays(d, -7)), "evening"), topic: "event", channels: ALL, format: "carousel", caption: tr("ownEventAnnounce", { name: e.name, day: day(d) }), hashtags: tags([e.name]), image_idea: tr("ownEventImage"), reason: tr("reasonOwnEvent"), product_id: null, simulated: false });
    if (addDays(d, -1) >= today) add({ key: `own-event-1:${e.id}`, date: addDays(d, -1), time: bestPostTime(shares(addDays(d, -1)), "evening"), topic: "event", channels: ["instagram"], format: "story", caption: tr("ownEventTomorrow", { name: e.name }), hashtags: tags([e.name]), image_idea: tr("ownEventImage"), reason: tr("reasonOwnEvent"), product_id: null, simulated: false });
  }

  // events nearby: post the day before, story on the day
  const seen = new Set<string>();
  for (const d of f.days) {
    if (d.closed) continue;
    for (const e of d.signals.events.filter((x) => x.impact_percent >= 6)) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      const before = addDays(d.date, -1);
      add({ key: `local-event:${e.id}`, date: before, time: bestPostTime(shares(before), "evening"), topic: "local_event", channels: ALL, format: "post", caption: tr("localEvent", { name: e.title }), hashtags: tags([e.title.split(" ")[0]]), image_idea: tr("localEventImage"), reason: tr("reasonLocal", { impact: e.impact_percent }), product_id: null, simulated: e.simulated });
      if (e.impact_percent >= 12) add({ key: `local-event-story:${e.id}`, date: d.date, time: bestPostTime(shares(d.date), "peak"), topic: "local_event", channels: ["instagram"], format: "story", caption: tr("localEventStory", { name: e.title }), hashtags: tags(), image_idea: tr("localEventImage"), reason: tr("reasonLocal", { impact: e.impact_percent }), product_id: null, simulated: e.simulated });
    }
    // holidays and occasions: 4 days before
    for (const name of d.calendar.filter((c) => !/Brückentag|bridge/i.test(c))) {
      const at = addDays(d.date, -4);
      add({ key: `holiday:${d.date}:${name}`, date: at, time: bestPostTime(shares(at), "evening"), topic: "holiday", channels: ALL, format: "post", caption: tr("holiday", { name, day: day(d.date) }), hashtags: tags([name]), image_idea: tr("holidayImage"), reason: tr("reasonHoliday"), product_id: null, simulated: false });
    }
  }

  // quiet days: promotion the day before (next 7 days)
  for (const d of f.days.slice(1, 7)) {
    if (d.closed || d.baseline.revenue <= 0) continue;
    const ratio = d.revenue / d.baseline.revenue;
    if (ratio > 0.85) continue;
    const at = addDays(d.date, -1);
    add({ key: `quiet:${d.date}`, date: at, time: bestPostTime(shares(at), "evening"), topic: "quiet_day", channels: ALL, format: "post", caption: tr("quiet", { day: day(d.date), offer: tr("quietOffer") }), hashtags: tags(["HappyHour"]), image_idea: tr("quietImage"), reason: tr("reasonQuiet", { pct: `${Math.round((ratio - 1) * 100)} %` }), product_id: null, simulated: false });
  }

  // weather (next 3 days)
  for (const d of f.days.slice(0, 3)) {
    if (d.closed || !d.weather) continue;
    if ((d.weather.temp_max ?? 0) >= 25) add({ key: `hot:${d.date}`, date: d.date, time: "11:30", topic: "weather", channels: ["instagram"], format: "story", caption: tr("hot"), hashtags: tags(["Terrasse"]), image_idea: tr("hotImage"), reason: tr("reasonHot", { temp: Math.round(d.weather.temp_max!) }), product_id: null, simulated: false });
    else if ((d.weather.precipitation_mm ?? 0) >= 8) add({ key: `rain:${d.date}`, date: d.date, time: "11:00", topic: "weather", channels: ["instagram"], format: "story", caption: tr("rain"), hashtags: tags(), image_idea: tr("rainImage"), reason: tr("reasonRain", { mm: Math.round(d.weather.precipitation_mm!) }), product_id: null, simulated: false });
  }

  // trends linked to the menu: a reel on the next busy weekday (Thu–Sat)
  const busy = f.days.filter((d) => !d.closed && [4, 5, 6].includes(d.weekday) && d.date > today);
  for (const [i, t] of productTrends(ctx, locationId).filter((x) => (x.signal.change_percent ?? 0) >= 15).slice(0, 3).entries()) {
    const d = busy[i]?.date ?? addDays(today, i + 1);
    add({ key: `trend:${t.product_id}:${t.signal.id}`, date: d, time: bestPostTime(shares(d), "peak"), topic: "trend", channels: ["instagram", "tiktok"], format: "reel", caption: tr("trend", { trend: t.signal.title, product: t.name }), hashtags: tags([t.signal.title, t.name]), image_idea: tr("trendImage", { product: t.name }), reason: tr("reasonTrend", { change: t.signal.change_percent ?? 0 }), product_id: t.product_id, simulated: t.signal.simulated });
  }

  // a content format that works now: once a week
  const format = listSignals(ctx, locationId, { kinds: ["social_trend"] }).filter((s) => s.status === "active" && s.category === "format").sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0];
  if (format) {
    const d = f.days.find((x) => !x.closed && x.weekday === 3 && x.date > today)?.date ?? addDays(today, 2);
    add({ key: `format:${format.id}:${d}`, date: d, time: bestPostTime(shares(d), "evening"), topic: "format", channels: ["instagram", "tiktok"], format: "reel", caption: tr("format"), hashtags: tags([format.keyword]), image_idea: tr("formatImage"), reason: `${tr("reasonFormat")}: ${format.title}`, product_id: null, simulated: !!format.simulated });
  }

  const planned = new Set(ctx.db.all<{ suggestion_key: string }>("SELECT suggestion_key FROM social_posts WHERE location_id = ? AND suggestion_key IS NOT NULL AND status != 'cancelled'", locationId).map((r) => r.suggestion_key));
  const unique = new Map(out.map((s) => [s.key, s]));
  return [...unique.values()].map((s) => ({ ...s, planned: planned.has(s.key) })).sort((a, b) => `${a.date}T${a.time}`.localeCompare(`${b.date}T${b.time}`));
}

// ---------------------------------------------------------------------------- posts

export interface SocialPost {
  id: string;
  location_id: string;
  suggestion_key: string | null;
  status: "draft" | "scheduled" | "published" | "failed" | "cancelled";
  scheduled_at: string | null;
  channels: Channel[];
  format: PostFormat;
  topic: string;
  caption: string;
  hashtags: string[];
  image_idea: string | null;
  image_url: string | null;
  reason: string | null;
  product_id: string | null;
  results: { channel: Channel; ok: boolean; id?: string; simulated?: boolean; error?: string; manual?: boolean }[];
  published_at: string | null;
}

export function getPost(ctx: Ctx, id: string): SocialPost {
  const p = ctx.db.get<SocialPost>("SELECT * FROM social_posts WHERE id = ?", id);
  if (!p) throw notFound("post");
  return p;
}

export function listPosts(ctx: Ctx, locationId: string, opts: { from?: string } = {}) {
  return ctx.db.all<SocialPost>(
    `SELECT * FROM social_posts WHERE location_id = ? ${opts.from ? "AND (scheduled_at IS NULL OR scheduled_at >= ?)" : ""} AND status != 'cancelled' ORDER BY COALESCE(scheduled_at, created_at)`,
    locationId, ...(opts.from ? [opts.from] : []),
  );
}

export function savePost(ctx: Ctx, data: Partial<SocialPost> & { location_id: string }, id?: string, employeeId?: string) {
  if (id) {
    const old = getPost(ctx, id);
    if (old.status === "published") throw new HttpError(409, "The post is already published");
    return ctx.db.update<SocialPost>("social_posts", id, { ...data, updated_at: new Date().toISOString() });
  }
  if (data.suggestion_key) {
    const existing = ctx.db.get<{ id: string }>("SELECT id FROM social_posts WHERE location_id = ? AND suggestion_key = ? AND status != 'cancelled'", data.location_id, data.suggestion_key);
    if (existing) return getPost(ctx, existing.id);
  }
  return ctx.db.insert<SocialPost>("social_posts", { status: "draft", channels: ["instagram"], format: "post", topic: "general", hashtags: [], ...data, created_by: employeeId ?? null });
}

/** Caption with hashtags as published. */
export const fullCaption = (p: Pick<SocialPost, "caption" | "hashtags">) => [p.caption.trim(), p.hashtags.join(" ")].filter(Boolean).join("\n\n");

/**
 * Publishes a post on its channels. Facebook and Instagram go through the Meta Graph API;
 * Instagram needs an image URL. TikTok and Google Business Profile are marked for manual posting
 * (caption ready to copy). Without a page token everything runs in demo mode.
 */
export async function publishPost(ctx: Ctx, id: string) {
  const p = getPost(ctx, id);
  if (p.status === "published") return p;
  const cfg = getIntegration(ctx.db, "social");
  const live = isConfigured(ctx.db, "social");
  const graph = `https://graph.facebook.com/${cfg.apiVersion ?? "v23.0"}`;
  const text = fullCaption(p);
  const results: SocialPost["results"] = [];
  for (const ch of p.channels) {
    if (ch === "tiktok" || ch === "google") {
      results.push({ channel: ch, ok: true, manual: true });
      continue;
    }
    if (!live) {
      results.push({ channel: ch, ok: true, simulated: true, id: `demo_${ch}_${Date.now()}` });
      continue;
    }
    try {
      if (ch === "facebook") {
        if (!cfg.facebookPageId) throw new Error("Facebook page ID missing");
        const r = p.image_url
          ? await http<{ id: string; post_id?: string }>(`${graph}/${cfg.facebookPageId}/photos`, { form: { url: p.image_url, caption: text, access_token: cfg.pageAccessToken } })
          : await http<{ id: string }>(`${graph}/${cfg.facebookPageId}/feed`, { form: { message: text, access_token: cfg.pageAccessToken } });
        results.push({ channel: ch, ok: true, id: (r.data as { post_id?: string; id: string }).post_id ?? r.data.id });
      } else {
        if (!cfg.instagramAccountId) throw new Error("Instagram account ID missing");
        if (!p.image_url) throw new Error("Instagram needs an image or video URL");
        const isVideo = /\.(mp4|mov)(\?|$)/i.test(p.image_url);
        const media = await http<{ id: string }>(`${graph}/${cfg.instagramAccountId}/media`, {
          form: { ...(isVideo ? { video_url: p.image_url, media_type: p.format === "story" ? "STORIES" : "REELS" } : { image_url: p.image_url, ...(p.format === "story" ? { media_type: "STORIES" } : {}) }), caption: text, access_token: cfg.pageAccessToken },
        });
        const pub = await http<{ id: string }>(`${graph}/${cfg.instagramAccountId}/media_publish`, { form: { creation_id: media.data.id, access_token: cfg.pageAccessToken } });
        results.push({ channel: ch, ok: true, id: pub.data.id });
      }
      logIntegration(ctx.db, "social", "out", `publish ${ch}`, "ok");
    } catch (e) {
      results.push({ channel: ch, ok: false, error: (e as Error).message });
      logIntegration(ctx.db, "social", "out", `publish ${ch}`, "error", (e as Error).message);
    }
  }
  const ok = results.every((r) => r.ok);
  return ctx.db.update<SocialPost>("social_posts", id, { status: ok ? "published" : "failed", results, published_at: ok ? new Date().toISOString() : null, updated_at: new Date().toISOString() });
}

/** Background job: publish scheduled posts that are due. */
export async function publishDuePosts(ctx: Ctx, now = new Date()) {
  if (getIntegration(ctx.db, "social").autoPublish === false) return;
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  for (const p of ctx.db.all<{ id: string }>("SELECT id FROM social_posts WHERE status = 'scheduled' AND scheduled_at <= ?", local)) await publishPost(ctx, p.id);
}
