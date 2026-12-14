# Planung & KI-Assistent

Payrio enthält einen Assistenten für die Betriebssteuerung von Restaurant, Café und Bar
(Back-Office → **Planung**). Er besteht aus drei Teilen, die auch ohne KI funktionieren,
und dem Claude-Assistenten, der darauf aufsetzt.

## Bedarfsprognose (`/admin/forecast`)

Erklärbares Modell pro Standort und Tag (`packages/core/src/forecast.ts`):

- **Basis**: gewichteter Durchschnitt desselben Wochentags der letzten 8 Wochen
  (nur „normale“ Tage, ohne Feiertage/Events/Schließungen; jüngere Wochen zählen mehr).
- **Faktoren** werden aus der eigenen Historie gelernt (Median Ist/Basis an Tagen mit
  demselben Merkmal) und mit einer vorsichtigen Startannahme gemischt, solange es wenige
  Beispiele gibt:
  - Feiertage, Brückentage und Anlässe (Valentinstag, Muttertag, Silvester …) für DE inkl.
    Bundesländer, AT und CH (`packages/core/src/holidays.ts`)
  - Wetter von Open-Meteo (Regen, Starkregen, Schnee, warm, heiß, kalt), Vorhersage 16 Tage,
    Historie aus dem Archiv
  - lokale Events (Spiel, Stadtfest, Messe) – gelernt oder mit angegebener Wirkung in %
  - eigene Events/Feiern mit Gästezahl werden zusätzlich addiert
  - reservierte Gäste wirken als Untergrenze
- **Spanne** (80 %) aus der Streuung normaler Tage, Sicherheitsstufe pro Tag.
- Ruhetage werden aus der Historie erkannt.
- Prognosen werden alle 6 Stunden gespeichert (`forecast_snapshots`) → Tab „Genauigkeit“.

Daraus abgeleitet:

- **Personal pro Stunde** (Service/Bar/Küche) aus dem Stundenprofil des Wochentags und
  einstellbaren Personalschlüsseln, verglichen mit geplanten Schichten.
- **Waren- und Zutatenbedarf** pro Artikel und über Rezepturen (`product_components`)
  pro Zutat, gegen den Lagerbestand.

Schnittstellen für andere Module (Schichtplanung, Nachbestellung) in
`apps/server/src/services/forecast.ts`: `forecastRange()`, `staffingForDay()` /
`staffingRange()`, `forecastProductDemand()` / `productDemandFor()`.

## Events (`/admin/events`)

Eigene Events, private Feiern, Catering und lokale Events. Pro Event: Aufgabenliste mit
Fälligkeiten (Vorlagen je Typ), Menü pro Gast, Einkaufsliste aus Rezepturen, Zusatzpersonal
und Personalkosten, Umsatz/Kosten/Marge/Break-even, nach dem Event das Ist aus der Kasse.

## Tagesbriefing

Regelbasierte Hinweise (`services/briefing.ts`): fehlende/zu viele Schichten, Engpässe bei
Zutaten, starke und ruhige Tage, Feiertage, Wetter, überfällige Event-Aufgaben, gestern vs.
Prognose. Erscheint auf der Assistenten-Startseite.

## Claude-Assistent (`/admin/assistant`)

Claude (`claude-opus-5-5`, Effort `medium`, serverseitige Fallbacks) mit Werkzeugen über die
Payrio-Daten: Kennzahlen, Berichte, Prognose, Personalbedarf, Waren-/Zutatenbedarf, Lager,
Events und Eventplan (inkl. Anlegen von Event-Entwürfen), Feiertage, Wetter, Reservierungen,
Personal, Prognosegüte, Briefing, eine **nur lesende** SQL-Abfrage (ohne Secrets) und
Websuche für Markt-, Trend- und Wettbewerbsrecherche. Unterhaltungen werden pro Mitarbeiter
gespeichert; der Fortschritt wird per Server-Sent Events angezeigt.

Voraussetzungen: Anthropic API-Schlüssel unter Integrationen → Claude AI (oder
`ANTHROPIC_API_KEY`). Berechtigung `reports.view`.

## Einstellungen

- Prognose → Einstellungen: Bundesland, Koordinaten (leer = aus dem Ort ermittelt), Sitzplätze,
  Personalschlüssel.
- Integrationen → Wetter (Open-Meteo): ohne Schlüssel die freie, nicht-kommerzielle API;
  für gewerbliche Nutzung einen Open-Meteo API-Schlüssel eintragen.

## Externe Signale und Social Media

Integrationen → *Marktsignale*: PredictHQ-Token (Events mit erwarteter Besucherzahl) oder Ticketmaster-Key,
OpenHolidays (Schulferien, kostenlos, braucht das Bundesland im Prognose-Profil), SerpApi-Key (Google Trends für
Bestseller und eigene Suchbegriffe), „Trends per Claude-Websuche" (Food, Getränke, Social). Wo kein Schlüssel
hinterlegt ist, erzeugt der Simulator deterministische Demodaten (`simulated = 1`, in der Oberfläche als „Demo" markiert).
Der Job `market_signals` lädt alle 12 Stunden neu.

- Event-Wirkung: `eventImpactPercent()` (Besucher, Entfernung, Kategorie), begrenzt auf 60 %, mehrere Events am Tag mit abnehmender Wirkung; als Tagesfaktor in der Prognose.
- Trend-Wirkung: `trendDemandFactor()` (−15 % bis +25 %) auf die Mengen passender Karten-Artikel im Waren-/Zutatenbedarf.
- Empfehlungen: `services/recommendations.ts` (Personal, Einkauf, Karte, Marketing, Betrieb) mit Schritten, Gründen und Umsatzwirkung.
- Social: `services/social.ts`; Veröffentlichung über Integrationen → *Social Media* (Seiten-Token, Facebook-Seiten-ID, Instagram-Business-ID; Instagram braucht eine Bild-/Video-URL). Der Job `social_posts` veröffentlicht fällige Beiträge.

## API

| Methode | Pfad | |
|---|---|---|
| GET | `/api/planning/forecast?location_id&from&days` | Prognose bis 31 Tage |
| GET | `/api/planning/staffing?location_id&from&days` | Personal pro Stunde |
| GET | `/api/planning/demand?location_id&from&days` | Artikel- und Zutatenbedarf |
| GET | `/api/planning/accuracy?location_id&days` | Prognose vs. Ist |
| GET | `/api/planning/briefing?location_id` | Tagesbriefing |
| GET | `/api/planning/calendar?location_id&from&to` | Feiertage & Anlässe |
| GET/PUT | `/api/planning/profile?location_id` | Prognose-Profil |
| GET | `/api/market/signals?location_id&kind` | Marktsignale (Events, Schulferien, Trends) + betroffene Artikel |
| POST | `/api/market/refresh?location_id` | Signale jetzt neu laden |
| PUT | `/api/market/signals/:id` | `status` active/ignored, `impact_percent` |
| POST | `/api/market/signals/:id/event` | Event aus Signal in den Eventplaner übernehmen |
| GET | `/api/market/recommendations?location_id` | Handlungsempfehlungen |
| PUT | `/api/market/recommendations/state` | `{key, status: done\|dismissed\|null}` |
| GET | `/api/social/suggestions?location_id` | Beitragsvorschläge |
| GET/POST/PUT/DELETE | `/api/social/posts[/:id]` | Social-Media-Plan |
| POST | `/api/social/posts/:id/publish` | Jetzt veröffentlichen (Meta Graph API, ohne Token Demo) |
| CRUD | `/api/events` | Events |
| GET | `/api/events/:id/plan` | Eventplan |
| POST | `/api/events/:id/tasks/:taskId` | Aufgabe abhaken |
| GET | `/api/assistant/status` | verfügbar?, Vorschläge |
| POST | `/api/assistant/chat` | Frage stellen (JSON oder `text/event-stream`) |
| GET/DELETE | `/api/assistant/conversations[/:id]` | Verlauf |
