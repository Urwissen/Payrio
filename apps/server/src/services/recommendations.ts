import { formatMoneyIn, Lang, LOCALE_TAGS, matchTrend } from "@payrio/core";
import type { Ctx } from "../context.js";
import { defaultLang } from "../i18n.js";
import { forecastRange, productDemandFor, staffingForDay, todayLocal } from "./forecast.js";
import { listSignals, menuProducts, productTrends } from "./market.js";

/**
 * Recommendations: concrete next steps from the forecast and the market signals (events nearby,
 * school holidays, weather, food/drink/search/social trends). Each one says what to do, by when,
 * why (the signals behind it) and roughly what it is worth. The team marks them done or dismissed.
 */

export type RecCategory = "staff" | "purchasing" | "menu" | "marketing" | "operations";

export interface Recommendation {
  key: string;
  date: string | null;
  category: RecCategory;
  priority: "high" | "medium" | "low";
  title: string;
  detail: string;
  steps: string[];
  reasons: { kind: string; label: string; simulated?: boolean }[];
  link: string;
  /** expected extra revenue (cents) when acted on, or at stake */
  revenue_effect: number | null;
  status: "open" | "done" | "dismissed";
}

const T: Record<Lang, Record<string, string>> = {
  de: {
    staffUp: "{day}: Personal aufstocken", staffUpDetail: "Prognose {revenue} ({pct} gegenüber normal). Es fehlen bis zu {missing} Personen zwischen {from} und {to} Uhr.",
    staffUpStep1: "Schichten im Personalplaner ergänzen ({hours} Stunden fehlen)", staffUpStep2: "Offene Schicht im Team-Chat ausschreiben", staffUpStep3: "Reservierungen bestätigen und Stationen einteilen",
    staffDown: "{day}: Personal schlanker planen", staffDownDetail: "Prognose {revenue} ({pct}). In {hours} Stunden sind 2+ Personen mehr eingeplant als nötig.", staffDownStep: "Schichten kürzen oder auf Abruf setzen",
    eventPrep: "{event}: Ware und Prep vorbereiten", eventPrepDetail: "{day}, ca. {attendance} Besucher in {distance} km, erwartet +{impact} % Nachfrage. Meistgefragt: {top}.",
    eventPrepStep1: "Prep-Liste für den Tag prüfen", eventPrepStep2: "Zusätzliche Ware bis {order} bestellen", eventPrepStep3: "Schnelle Karte / Event-Special für Besucher vor und nach dem Event",
    eventMarketing: "{event}: Besucher ansprechen", eventMarketingDetail: "Ein Post am Vortag und eine Story am Tag selbst erreichen Besucher, die vorher oder nachher essen und trinken wollen.",
    eventMarketingStep1: "Social-Post im Planer übernehmen", eventMarketingStep2: "Google-Unternehmensprofil: Öffnungszeiten und Hinweis aktualisieren", eventMarketingStep3: "Ggf. länger öffnen ({day})",
    quiet: "{day}: ruhigen Tag beleben", quietDetail: "Prognose {revenue} ({pct}). Eine Aktion mit Ankündigung am Vortag bringt Gäste.",
    quietStep1: "Aktion festlegen, z. B. Happy Hour 17–19 Uhr oder Mittagsmenü", quietStep2: "Post am Vortag einplanen", quietStep3: "Stammgäste per Kampagne einladen",
    hot: "{day}: heiß ({temp} °C) – Terrasse und kalte Getränke", hotDetail: "Bei Hitze steigt die Nachfrage nach kalten Getränken, Eis und leichten Gerichten.",
    hotStep1: "Mehr Eis, Zitrus, Spritz-/Softdrink-Vorrat bestellen", hotStep2: "Terrasse und Sonnenschirme vorbereiten", hotStep3: "Story mit kalten Drinks posten",
    rain: "{day}: Regen ({mm} mm) – Lieferung und Takeaway pushen", rainDetail: "Weniger Laufkundschaft erwartet. Lieferung und Abholung gezielt bewerben.", rainStep1: "Liefer-Aktion auf Lieferplattformen aktivieren", rainStep2: "Gemütlichkeits-Post (Suppe, Heißgetränke) planen",
    trendUp: "Trend nutzen: {product} (+{change} %)", trendUpDetail: "„{trend}“ gewinnt an Interesse. {product} steht auf der Karte: sichtbar machen und Bestand anpassen.",
    trendUpStep1: "In Karte und Kasse hervorheben (Empfehlung des Hauses)", trendUpStep2: "Reel oder Post mit {product} einplanen", trendUpStep3: "Bestand für +{factor} % Nachfrage prüfen",
    trendNew: "Special testen: {trend}", trendNewDetail: "{description} Steht noch nicht auf der Karte ({change}).",
    trendNewStep1: "Rezept und Wareneinsatz kalkulieren (Food-Cost)", trendNewStep2: "Zwei Wochen als Wochen-Special anbieten", trendNewStep3: "Launch mit Reel ankündigen und Verkäufe vergleichen",
    trendDown: "Weniger einplanen: {product} ({change} %)", trendDownDetail: "Das Interesse an „{trend}“ sinkt. Bestellmengen anpassen oder neu inszenieren.", trendDownStep: "Bestellmenge und Prep reduzieren",
    social: "Content-Format nutzen: {trend}", socialDetail: "{description}", socialStep1: "Format diese Woche einmal ausprobieren", socialStep2: "Reichweite mit bisherigen Posts vergleichen",
    holidays: "{name} ab {day}", holidaysDetail: "Schulferien ändern den Tagesablauf: mehr Familien am Mittag, weniger Berufstätige. Gelernter Effekt: {pct}.",
    holidaysStep1: "Familien- oder Kinderangebot planen", holidaysStep2: "Personal an die Ferienwoche anpassen", holidaysStep3: "Ferien-Post einplanen",
    short: "Nachbestellen: {n} Artikel reichen nicht", shortDetail: "Für die nächsten 3 Tage (inkl. Events und Trends): {items}.", shortStep: "Bestellvorschläge prüfen und senden",
    plan: "Social-Media-Plan füllen", planDetail: "Für die nächsten 7 Tage sind {planned} Posts geplant. {ready} Vorschläge passend zu Events, Feiertagen und Trends liegen bereit.", planStep: "Vorschläge im Social-Media-Planer übernehmen",
    reasonForecast: "Prognose {pct}", reasonWeather: "Wetter", reasonCalendar: "Kalender",
  },
  en: {
    staffUp: "{day}: add staff", staffUpDetail: "Forecast {revenue} ({pct} vs. normal). Up to {missing} people missing between {from}:00 and {to}:00.",
    staffUpStep1: "Add shifts in the staff planner ({hours} hours missing)", staffUpStep2: "Post an open shift in the team chat", staffUpStep3: "Confirm reservations and assign sections",
    staffDown: "{day}: plan leaner", staffDownDetail: "Forecast {revenue} ({pct}). In {hours} hours 2+ more people are planned than needed.", staffDownStep: "Shorten shifts or put staff on call",
    eventPrep: "{event}: prepare goods and prep", eventPrepDetail: "{day}, about {attendance} visitors {distance} km away, +{impact} % demand expected. Most wanted: {top}.",
    eventPrepStep1: "Check the prep list for the day", eventPrepStep2: "Order extra goods by {order}", eventPrepStep3: "Quick menu / event special for visitors before and after",
    eventMarketing: "{event}: reach the visitors", eventMarketingDetail: "A post the day before and a story on the day reach visitors who want to eat and drink before or after.",
    eventMarketingStep1: "Take over the social post in the planner", eventMarketingStep2: "Google Business Profile: update opening hours and add a note", eventMarketingStep3: "Consider opening longer ({day})",
    quiet: "{day}: liven up a quiet day", quietDetail: "Forecast {revenue} ({pct}). A promotion announced the day before brings guests.",
    quietStep1: "Pick a promotion, e.g. happy hour 5–7 pm or a lunch menu", quietStep2: "Schedule a post the day before", quietStep3: "Invite regulars with a campaign",
    hot: "{day}: hot ({temp} °C) – terrace and cold drinks", hotDetail: "Heat raises demand for cold drinks, ice and light dishes.",
    hotStep1: "Order more ice, citrus, spritz and soft drinks", hotStep2: "Prepare the terrace and parasols", hotStep3: "Post a story with cold drinks",
    rain: "{day}: rain ({mm} mm) – push delivery and takeaway", rainDetail: "Fewer walk-ins expected. Promote delivery and pick-up.", rainStep1: "Activate a delivery promotion on the platforms", rainStep2: "Plan a cosy post (soup, hot drinks)",
    trendUp: "Use the trend: {product} (+{change} %)", trendUpDetail: "Interest in “{trend}” is rising. {product} is on the menu: make it visible and adjust stock.",
    trendUpStep1: "Highlight it on the menu and at the till (house recommendation)", trendUpStep2: "Schedule a reel or post with {product}", trendUpStep3: "Check stock for +{factor} % demand",
    trendNew: "Test a special: {trend}", trendNewDetail: "{description} Not on the menu yet ({change}).",
    trendNewStep1: "Calculate recipe and food cost", trendNewStep2: "Offer it as a weekly special for two weeks", trendNewStep3: "Announce the launch with a reel and compare sales",
    trendDown: "Plan less: {product} ({change} %)", trendDownDetail: "Interest in “{trend}” is falling. Adjust order quantities or present it differently.", trendDownStep: "Reduce order quantity and prep",
    social: "Use the content format: {trend}", socialDetail: "{description}", socialStep1: "Try the format once this week", socialStep2: "Compare the reach with earlier posts",
    holidays: "{name} from {day}", holidaysDetail: "School holidays change the day: more families at lunch, fewer office workers. Learned effect: {pct}.",
    holidaysStep1: "Plan a family or kids offer", holidaysStep2: "Adjust staff for the holiday week", holidaysStep3: "Schedule a holiday post",
    short: "Reorder: {n} items will run out", shortDetail: "For the next 3 days (incl. events and trends): {items}.", shortStep: "Check and send the order suggestions",
    plan: "Fill the social media plan", planDetail: "{planned} posts are planned for the next 7 days. {ready} suggestions matching events, holidays and trends are ready.", planStep: "Take over suggestions in the social media planner",
    reasonForecast: "Forecast {pct}", reasonWeather: "Weather", reasonCalendar: "Calendar",
  },
  ka: {
    staffUp: "{day}: დაამატეთ პერსონალი", staffUpDetail: "პროგნოზი {revenue} ({pct} ჩვეულებრივთან შედარებით). {from}:00–{to}:00 აკლია {missing} ადამიანამდე.",
    staffUpStep1: "დაამატეთ ცვლები გეგმაში ({hours} საათი აკლია)", staffUpStep2: "გამოაცხადეთ ღია ცვლა გუნდის ჩატში", staffUpStep3: "დაადასტურეთ ჯავშნები და გაანაწილეთ ზონები",
    staffDown: "{day}: დაგეგმეთ ნაკლები პერსონალი", staffDownDetail: "პროგნოზი {revenue} ({pct}). {hours} საათში საჭიროზე 2+ ადამიანით მეტია დაგეგმილი.", staffDownStep: "შეამოკლეთ ცვლები ან დატოვეთ გამოძახებით",
    eventPrep: "{event}: მოამზადეთ საქონელი და მზადება", eventPrepDetail: "{day}, დაახლ. {attendance} სტუმარი {distance} კმ-ში, მოსალოდნელია +{impact} % მოთხოვნა. ყველაზე მოთხოვნადი: {top}.",
    eventPrepStep1: "შეამოწმეთ დღის მოსამზადებელი სია", eventPrepStep2: "დამატებითი საქონელი შეუკვეთეთ {order}-მდე", eventPrepStep3: "სწრაფი მენიუ / სპეციალური შეთავაზება ღონისძიების წინ და შემდეგ",
    eventMarketing: "{event}: მიმართეთ სტუმრებს", eventMarketingDetail: "პოსტი წინა დღეს და სთორი იმავე დღეს მიაღწევს სტუმრებს, ვისაც ღონისძიებამდე ან შემდეგ ჭამა და დალევა სურს.",
    eventMarketingStep1: "გადაიტანეთ პოსტი დამგეგმავში", eventMarketingStep2: "Google-ის ბიზნეს პროფილი: განაახლეთ სამუშაო საათები", eventMarketingStep3: "განიხილეთ უფრო გვიან დახურვა ({day})",
    quiet: "{day}: გამოაცოცხლეთ მშვიდი დღე", quietDetail: "პროგნოზი {revenue} ({pct}). წინა დღეს გამოცხადებული აქცია სტუმრებს მოიყვანს.",
    quietStep1: "აირჩიეთ აქცია, მაგ. Happy Hour 17–19 ან სადილის მენიუ", quietStep2: "დაგეგმეთ პოსტი წინა დღისთვის", quietStep3: "მოიწვიეთ მუდმივი სტუმრები კამპანიით",
    hot: "{day}: ცხელა ({temp} °C) – ტერასა და ცივი სასმელები", hotDetail: "სიცხეში იზრდება ცივი სასმელების, ყინულისა და მსუბუქი კერძების მოთხოვნა.",
    hotStep1: "შეუკვეთეთ მეტი ყინული, ციტრუსი და გამაგრილებელი", hotStep2: "მოამზადეთ ტერასა და ქოლგები", hotStep3: "გამოაქვეყნეთ სთორი ცივი სასმელებით",
    rain: "{day}: წვიმა ({mm} მმ) – გააქტიურეთ მიტანა და წასაღები", rainDetail: "ნაკლები შემთხვევითი სტუმარია მოსალოდნელი. მიზანმიმართულად ირეკლამეთ მიტანა.", rainStep1: "ჩართეთ აქცია მიტანის პლატფორმებზე", rainStep2: "დაგეგმეთ თბილი პოსტი (წვნიანი, ცხელი სასმელები)",
    trendUp: "გამოიყენეთ ტრენდი: {product} (+{change} %)", trendUpDetail: "„{trend}“ სულ უფრო პოპულარულია. {product} მენიუშია: გახადეთ თვალსაჩინო და მოარგეთ მარაგი.",
    trendUpStep1: "გამოყავით მენიუსა და სალაროში (სახლის რეკომენდაცია)", trendUpStep2: "დაგეგმეთ რილსი ან პოსტი {product}-ით", trendUpStep3: "შეამოწმეთ მარაგი +{factor} % მოთხოვნისთვის",
    trendNew: "გამოცადეთ სპეციალური კერძი: {trend}", trendNewDetail: "{description} ჯერ მენიუში არ არის ({change}).",
    trendNewStep1: "გამოთვალეთ რეცეპტი და თვითღირებულება", trendNewStep2: "შესთავაზეთ ორი კვირის განმავლობაში კვირის სპეციალად", trendNewStep3: "გამოაცხადეთ რილსით და შეადარეთ გაყიდვები",
    trendDown: "დაგეგმეთ ნაკლები: {product} ({change} %)", trendDownDetail: "„{trend}“-ისადმი ინტერესი იკლებს. შეამცირეთ შეკვეთა ან სხვაგვარად წარადგინეთ.", trendDownStep: "შეამცირეთ შეკვეთის რაოდენობა და მზადება",
    social: "გამოიყენეთ კონტენტის ფორმატი: {trend}", socialDetail: "{description}", socialStep1: "სცადეთ ფორმატი ამ კვირაში ერთხელ", socialStep2: "შეადარეთ წვდომა წინა პოსტებს",
    holidays: "{name} {day}-დან", holidaysDetail: "სასკოლო არდადეგები ცვლის დღის რიტმს: მეტი ოჯახი სადილზე, ნაკლები დასაქმებული. ნასწავლი ეფექტი: {pct}.",
    holidaysStep1: "დაგეგმეთ საოჯახო ან საბავშვო შეთავაზება", holidaysStep2: "მოარგეთ პერსონალი არდადეგების კვირას", holidaysStep3: "დაგეგმეთ არდადეგების პოსტი",
    short: "შეუკვეთეთ: {n} პროდუქტი არ ეყოფა", shortDetail: "მომდევნო 3 დღისთვის (ღონისძიებებისა და ტრენდების ჩათვლით): {items}.", shortStep: "შეამოწმეთ და გაგზავნეთ შეკვეთის შეთავაზებები",
    plan: "შეავსეთ სოციალური მედიის გეგმა", planDetail: "მომდევნო 7 დღისთვის დაგეგმილია {planned} პოსტი. მზადაა {ready} შეთავაზება ღონისძიებების, დღესასწაულებისა და ტრენდების მიხედვით.", planStep: "გადაიტანეთ შეთავაზებები სოციალური მედიის დამგეგმავში",
    reasonForecast: "პროგნოზი {pct}", reasonWeather: "ამინდი", reasonCalendar: "კალენდარი",
  },
};

const DAY = 86_400_000;
const addDays = (date: string, n: number) => new Date(new Date(`${date}T00:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);

export async function recommendations(ctx: Ctx, locationId: string, opts: { days?: number; lang?: Lang; socialReady?: number } = {}) {
  const lang = opts.lang ?? defaultLang(ctx);
  const tr = (key: string, vars: Record<string, string | number> = {}) => T[lang][key].replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] == null ? m : String(vars[k])));
  const money = (c: number) => formatMoneyIn(lang, c);
  const pct = (r: number) => `${r >= 1 ? "+" : ""}${Math.round((r - 1) * 100)} %`;
  const weekday = (date: string) => new Intl.DateTimeFormat(LOCALE_TAGS[lang], { weekday: "long", day: "numeric", month: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
  const today = todayLocal();
  const days = Math.min(Math.max(opts.days ?? 14, 3), 21);
  const f = await forecastRange(ctx, { locationId, from: today, days });
  const out: Recommendation[] = [];
  const push = (r: Omit<Recommendation, "status">) => out.push({ ...r, status: "open" });

  const reasonsOf = (d: (typeof f.days)[number]) => [
    ...d.signals.events.map((e) => ({ kind: "local_event", label: `${e.title} (+${e.impact_percent} %)`, simulated: e.simulated })),
    ...d.calendar.map((c) => ({ kind: "calendar", label: c })),
    ...d.events.map((e) => ({ kind: "event", label: e.name })),
    ...(d.signals.school_holiday ? [{ kind: "school_holiday", label: d.signals.school_holiday }] : []),
    ...d.factors.filter((x) => x.tag.startsWith("weather:")).map((x) => ({ kind: "weather", label: x.label })),
  ];

  // staff: the next 7 days against planned shifts
  for (const d of f.days.slice(0, 7)) {
    if (d.closed || d.baseline.revenue <= 0) continue;
    const ratio = d.revenue / d.baseline.revenue;
    const s = staffingForDay(ctx, locationId, d, f.hourly);
    const under = s.hours.filter((h) => h.gap < 0);
    const over = s.hours.filter((h) => h.gap >= 2);
    const hasShifts = s.staff_hours_scheduled > 0;
    const soon = d.date <= addDays(today, 2);
    // without any shifts the briefing already warns; here only days with a plan that does not fit, or busy days
    if (under.length && (hasShifts || ratio >= 1.15)) {
      const missing = under.reduce((a, h) => a - h.gap, 0);
      push({
        key: `staff-up:${d.date}`, date: d.date, category: "staff", priority: soon || ratio >= 1.25 ? "high" : "medium",
        title: tr("staffUp", { day: weekday(d.date) }),
        detail: tr("staffUpDetail", { revenue: money(d.revenue), pct: pct(ratio), missing: Math.max(...under.map((h) => -h.gap)), from: under[0].hour, to: under.at(-1)!.hour + 1 }),
        steps: [tr("staffUpStep1", { hours: missing }), tr("staffUpStep2"), tr("staffUpStep3")],
        reasons: [{ kind: "forecast", label: tr("reasonForecast", { pct: pct(ratio) }) }, ...reasonsOf(d)], link: "/admin/planner", revenue_effect: Math.max(0, d.revenue - d.baseline.revenue) || null,
      });
    } else if (hasShifts && over.length >= 2 && ratio <= 0.95) {
      push({
        key: `staff-down:${d.date}`, date: d.date, category: "staff", priority: "medium", title: tr("staffDown", { day: weekday(d.date) }),
        detail: tr("staffDownDetail", { revenue: money(d.revenue), pct: pct(ratio), hours: over.length }), steps: [tr("staffDownStep")],
        reasons: [{ kind: "forecast", label: tr("reasonForecast", { pct: pct(ratio) }) }, ...reasonsOf(d)], link: "/admin/planner", revenue_effect: null,
      });
    }
    // quiet day: promotion
    if (ratio <= 0.85 && d.date > today) {
      push({
        key: `quiet:${d.date}`, date: d.date, category: "marketing", priority: "medium", title: tr("quiet", { day: weekday(d.date) }),
        detail: tr("quietDetail", { revenue: money(d.revenue), pct: pct(ratio) }), steps: [tr("quietStep1"), tr("quietStep2"), tr("quietStep3")],
        reasons: [{ kind: "forecast", label: tr("reasonForecast", { pct: pct(ratio) }) }, ...reasonsOf(d)], link: "/admin/social", revenue_effect: Math.round((d.baseline.revenue - d.revenue) * 0.5),
      });
    }
    // weather (next 3 days)
    if (d.date <= addDays(today, 3) && d.weather) {
      if ((d.weather.temp_max ?? 0) >= 27)
        push({ key: `hot:${d.date}`, date: d.date, category: "operations", priority: "medium", title: tr("hot", { day: weekday(d.date), temp: Math.round(d.weather.temp_max!) }), detail: tr("hotDetail"), steps: [tr("hotStep1"), tr("hotStep2"), tr("hotStep3")], reasons: [{ kind: "weather", label: `${d.weather.text}, ${Math.round(d.weather.temp_max!)} °C` }], link: "/admin/purchase-orders", revenue_effect: null });
      else if ((d.weather.precipitation_mm ?? 0) >= 8)
        push({ key: `rain:${d.date}`, date: d.date, category: "marketing", priority: "low", title: tr("rain", { day: weekday(d.date), mm: Math.round(d.weather.precipitation_mm!) }), detail: tr("rainDetail"), steps: [tr("rainStep1"), tr("rainStep2")], reasons: [{ kind: "weather", label: `${d.weather.text}, ${d.weather.precipitation_mm} mm` }], link: "/admin/social", revenue_effect: null });
    }
  }

  // local events nearby: prep and marketing
  const seen = new Set<string>();
  for (const d of f.days) {
    if (d.closed) continue;
    for (const e of d.signals.events) {
      if (e.impact_percent < 8 || seen.has(e.id)) continue;
      seen.add(e.id);
      const dem = productDemandFor(ctx, locationId, [d]).products.slice(0, 3).map((p) => `${Math.round(p.quantity)}× ${p.name}`);
      const reason = { kind: "local_event", label: `${e.title} (+${e.impact_percent} %)`, simulated: e.simulated };
      const effect = Math.round(d.baseline.revenue * (e.impact_percent / 100));
      push({
        key: `event-prep:${e.id}`, date: d.date, category: "purchasing", priority: d.date <= addDays(today, 3) ? "high" : "medium", title: tr("eventPrep", { event: e.title }),
        detail: tr("eventPrepDetail", { day: weekday(d.date), attendance: e.attendance ? e.attendance.toLocaleString(LOCALE_TAGS[lang]) : "?", distance: e.distance_km ?? "?", impact: e.impact_percent, top: dem.join(", ") || "–" }),
        steps: [tr("eventPrepStep1"), tr("eventPrepStep2", { order: weekday(addDays(d.date, -2)) }), tr("eventPrepStep3")], reasons: [reason], link: "/admin/prep-list", revenue_effect: effect || null,
      });
      push({
        key: `event-marketing:${e.id}`, date: addDays(d.date, -1) < today ? today : addDays(d.date, -1), category: "marketing", priority: e.impact_percent >= 15 ? "medium" : "low", title: tr("eventMarketing", { event: e.title }),
        detail: tr("eventMarketingDetail"), steps: [tr("eventMarketingStep1"), tr("eventMarketingStep2"), tr("eventMarketingStep3", { day: weekday(d.date) })], reasons: [reason], link: "/admin/social", revenue_effect: null,
      });
    }
  }

  // school holidays starting in the period
  const holidayStart = f.days.find((d, i) => d.signals.school_holiday && (i === 0 ? true : !f.days[i - 1].signals.school_holiday));
  if (holidayStart) {
    const learned = f.learned.find((l) => l.tag === "school_holiday");
    push({
      key: `school-holiday:${holidayStart.date}`, date: holidayStart.date, category: "menu", priority: "low", title: tr("holidays", { name: holidayStart.signals.school_holiday!, day: weekday(holidayStart.date) }),
      detail: tr("holidaysDetail", { pct: learned ? pct(learned.factor) : "–" }), steps: [tr("holidaysStep1"), tr("holidaysStep2"), tr("holidaysStep3")],
      reasons: [{ kind: "school_holiday", label: holidayStart.signals.school_holiday! }], link: "/admin/forecast", revenue_effect: null,
    });
  }

  // trends linked to the menu
  const linked = productTrends(ctx, locationId);
  for (const t of linked.filter((x) => (x.signal.change_percent ?? 0) >= 20).slice(0, 4)) {
    push({
      key: `trend-up:${t.product_id}:${t.signal.id}`, date: null, category: "menu", priority: (t.signal.change_percent ?? 0) >= 40 ? "medium" : "low",
      title: tr("trendUp", { product: t.name, change: t.signal.change_percent ?? 0 }), detail: tr("trendUpDetail", { trend: t.signal.title, product: t.name }),
      steps: [tr("trendUpStep1"), tr("trendUpStep2", { product: t.name }), tr("trendUpStep3", { factor: Math.round((t.factor - 1) * 100) })],
      reasons: [{ kind: t.signal.kind, label: `${t.signal.title} (+${t.signal.change_percent} %)`, simulated: t.signal.simulated }], link: "/admin/social", revenue_effect: null,
    });
  }
  for (const t of linked.filter((x) => (x.signal.change_percent ?? 0) <= -20).slice(0, 2)) {
    push({
      key: `trend-down:${t.product_id}:${t.signal.id}`, date: null, category: "purchasing", priority: "low", title: tr("trendDown", { product: t.name, change: t.signal.change_percent ?? 0 }),
      detail: tr("trendDownDetail", { trend: t.signal.title }), steps: [tr("trendDownStep")], reasons: [{ kind: t.signal.kind, label: `${t.signal.title} (${t.signal.change_percent} %)`, simulated: t.signal.simulated }], link: "/admin/reorder", revenue_effect: null,
    });
  }
  // rising food/drink trends that are not on the menu yet
  const products = menuProducts(ctx);
  const trends = listSignals(ctx, locationId, { kinds: ["food_trend", "drink_trend", "social_trend"] }).filter((s) => s.status === "active");
  for (const s of trends.filter((x) => x.kind !== "social_trend" && (x.change_percent ?? 0) >= 25 && (x.score ?? 0) >= 50 && !matchTrend(x, products).length).slice(0, 3)) {
    push({
      key: `trend-new:${s.id}`, date: null, category: "menu", priority: (s.change_percent ?? 0) >= 50 ? "medium" : "low", title: tr("trendNew", { trend: s.title }),
      detail: tr("trendNewDetail", { description: s.description ?? "", change: `+${s.change_percent} %` }), steps: [tr("trendNewStep1"), tr("trendNewStep2"), tr("trendNewStep3")],
      reasons: [{ kind: s.kind, label: `${s.title} (+${s.change_percent} %)`, simulated: !!s.simulated }], link: "/admin/food-cost", revenue_effect: null,
    });
  }
  for (const s of trends.filter((x) => x.kind === "social_trend" && x.category === "format" && (x.score ?? 0) >= 55).slice(0, 2)) {
    push({
      key: `social-format:${s.id}`, date: null, category: "marketing", priority: "low", title: tr("social", { trend: s.title }), detail: tr("socialDetail", { description: s.description ?? "" }),
      steps: [tr("socialStep1"), tr("socialStep2")], reasons: [{ kind: s.kind, label: s.title, simulated: !!s.simulated }], link: "/admin/social", revenue_effect: null,
    });
  }

  // shortfalls for the next 3 days (forecast incl. events and trends)
  const short = productDemandFor(ctx, locationId, f.days.slice(0, 3)).ingredients.filter((i) => i.shortfall > 0);
  if (short.length)
    push({
      key: `shortfall:${today}`, date: today, category: "purchasing", priority: "high", title: tr("short", { n: short.length }),
      detail: tr("shortDetail", { items: short.slice(0, 5).map((i) => `${i.name} (${Math.round(i.shortfall * 10) / 10} ${i.unit})`).join(", ") }), steps: [tr("shortStep")],
      reasons: [{ kind: "forecast", label: tr("reasonForecast", { pct: "3 d" }) }], link: "/admin/reorder", revenue_effect: null,
    });

  // social media plan coverage
  const planned = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM social_posts WHERE location_id = ? AND status IN ('scheduled', 'published') AND scheduled_at >= ? AND scheduled_at < ?", locationId, `${today}T00:00`, `${addDays(today, 7)}T23:59`)!.n;
  if (planned < 3 && (opts.socialReady ?? 0) > 0)
    push({ key: `social-plan:${today}`, date: today, category: "marketing", priority: planned === 0 ? "medium" : "low", title: tr("plan"), detail: tr("planDetail", { planned, ready: opts.socialReady ?? 0 }), steps: [tr("planStep")], reasons: [], link: "/admin/social", revenue_effect: null });

  // state set by the team
  const states = new Map(ctx.db.all<{ key: string; status: "done" | "dismissed" }>("SELECT key, status FROM recommendation_states WHERE location_id = ?", locationId).map((s) => [s.key, s.status]));
  for (const r of out) r.status = states.get(r.key) ?? "open";
  const prio = { high: 0, medium: 1, low: 2 };
  out.sort((a, b) => (a.status === "open" ? 0 : 1) - (b.status === "open" ? 0 : 1) || prio[a.priority] - prio[b.priority] || (a.date ?? "9999").localeCompare(b.date ?? "9999"));
  return { location: f.location, generated_at: new Date().toISOString(), recommendations: out };
}

export function setRecommendationState(ctx: Ctx, locationId: string, key: string, status: "done" | "dismissed" | null, employeeId?: string) {
  if (!status) ctx.db.run("DELETE FROM recommendation_states WHERE location_id = ? AND key = ?", locationId, key);
  else
    ctx.db.run(
      "INSERT INTO recommendation_states (location_id, key, status, employee_id, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(location_id, key) DO UPDATE SET status = excluded.status, employee_id = excluded.employee_id, updated_at = excluded.updated_at",
      locationId, key, status, employeeId ?? null, new Date().toISOString(),
    );
  return { key, status: status ?? "open" };
}
