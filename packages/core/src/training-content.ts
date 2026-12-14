/**
 * Built-in courses: house rules per area, HACCP, the instruction under § 43 IfSG (Germany) and
 * interactive app tutorials per role. Texts in English, German and Georgian.
 *
 * Legal basis (as of 2026, check with your local food authority):
 *  - Regulation (EC) No 852/2004, Annex II, Chapter XII: food handlers are supervised and
 *    instructed/trained in food hygiene matters commensurate with their work activity.
 *  - § 43 IfSG (Germany): before first working with food, a certificate from the health
 *    authority (Gesundheitsamt) or a commissioned doctor, not older than three months; the
 *    employer instructs after the start of work and then every two years and documents it;
 *    certificate and last instruction are kept at the workplace.
 *  - Georgia: Food/Feed Safety, Veterinary and Plant Protection Code; HACCP-based procedures
 *    for food business operators, supervised by the National Food Agency.
 */
import type { CourseDef, LText, TrainingQuestion } from "./training.js";

const T = (en: string, de: string, ka: string): LText => ({ en, de, ka });
const Q = (id: string, q: LText, options: LText[], correct: number[], explain?: LText): TrainingQuestion => ({ id, q, options, correct, explain });
const YES = T("True", "Richtig", "სწორია");
const NO = T("False", "Falsch", "არასწორია");

const FOOD_HANDLERS = ["owner", "manager", "server", "bartender", "kitchen", "stock", "cashier"] as const;

// ===========================================================================
// House rules for everyone
// ===========================================================================

const RULES_GENERAL: CourseDef = {
  key: "rules-general",
  kind: "rules",
  area: "general",
  icon: "🤝",
  title: T("House rules for everyone", "Hausregeln für alle", "შინაგანაწესი ყველასთვის"),
  summary: T("Time, appearance, phone, PIN, data protection and safety at work", "Zeiten, Auftreten, Handy, PIN, Datenschutz und Arbeitssicherheit", "დრო, გარეგნობა, ტელეფონი, PIN, მონაცემთა დაცვა და შრომის უსაფრთხოება"),
  profiles: ["*"],
  mandatory: true,
  validityMonths: 6,
  dueDays: 7,
  passPercent: 80,
  enforcement: "warn",
  minutes: 8,
  lessons: [
    {
      id: "time",
      title: T("Time and shifts", "Zeiten und Schichten", "დრო და ცვლები"),
      intro: T("Reliable shifts are the basis of good teamwork.", "Verlässliche Schichten sind die Basis für gutes Teamwork.", "საიმედო ცვლები კარგი გუნდური მუშაობის საფუძველია."),
      points: [
        T("Be ready to work at the start of your shift: changed and hands washed.", "Sei zu Schichtbeginn arbeitsbereit: umgezogen und Hände gewaschen.", "ცვლის დაწყებისას იყავი მზად: გამოცვლილი და ხელებდაბანილი."),
        T("Check in and out yourself in the team app. Never for someone else.", "Ein- und auschecken nur selbst in der Team-App, nie für andere.", "გუნდის აპში შესვლა და გასვლა მხოლოდ საკუთარი თავისთვის, არასდროს სხვისთვის."),
        T("Take your breaks: 30 minutes after 6 hours, 45 minutes after 9 hours.", "Pausen nehmen: 30 Minuten ab 6 Stunden, 45 Minuten ab 9 Stunden.", "შეისვენე: 30 წუთი 6 საათის შემდეგ, 45 წუთი 9 საათის შემდეგ."),
        T("Sick? Call your shift lead before the shift starts, not a message to a colleague.", "Krank? Vor Schichtbeginn die Schichtleitung anrufen, keine Nachricht an Kollegen.", "ავად ხარ? ცვლის დაწყებამდე დაურეკე ცვლის ხელმძღვანელს და არა კოლეგას მისწერო."),
        T("Swap shifts only through the app, so the plan stays right.", "Schichten nur über die App tauschen, damit der Plan stimmt.", "ცვლები გაცვალე მხოლოდ აპით, რომ გეგმა სწორი დარჩეს."),
      ],
    },
    {
      id: "appearance",
      title: T("Appearance and phone", "Auftreten und Handy", "გარეგნობა და ტელეფონი"),
      dos: [
        T("Clean work clothes, closed non-slip shoes, long hair tied back.", "Saubere Arbeitskleidung, geschlossene rutschfeste Schuhe, lange Haare zusammengebunden.", "სუფთა სამუშაო ტანსაცმელი, დახურული არამოცურებადი ფეხსაცმელი, გრძელი თმა შეკრული."),
        T("Friendly and calm, also when it is busy.", "Freundlich und ruhig, auch wenn viel los ist.", "მეგობრული და მშვიდი, მაშინაც კი, როცა ბევრი საქმეა."),
        T("Report problems to the shift lead at once.", "Probleme sofort der Schichtleitung melden.", "პრობლემები მაშინვე შეატყობინე ცვლის ხელმძღვანელს."),
      ],
      donts: [
        T("No private phone use in front of guests or at food stations.", "Kein privates Handy vor Gästen oder an Lebensmittelstationen.", "პირადი ტელეფონი არა სტუმრების წინ ან საკვებთან."),
        T("No alcohol or drugs before or during the shift.", "Kein Alkohol und keine Drogen vor oder während der Schicht.", "არც ალკოჰოლი, არც ნარკოტიკი ცვლამდე ან ცვლის დროს."),
        T("No smoking or vaping outside the marked area.", "Rauchen und Dampfen nur im gekennzeichneten Bereich.", "მოწევა და ვეიპი მხოლოდ მონიშნულ ადგილზე."),
      ],
    },
    {
      id: "pin",
      title: T("PIN, till and data protection", "PIN, Kasse und Datenschutz", "PIN, სალარო და მონაცემთა დაცვა"),
      points: [
        T("Your PIN is personal. Everything booked with it is booked in your name.", "Deine PIN ist persönlich. Alles, was damit gebucht wird, läuft auf deinen Namen.", "შენი PIN პირადია. ყველაფერი, რაც მისით ტარდება, შენს სახელზე იწერება."),
        T("Never tell anyone your PIN and log out when you leave the device.", "PIN nie weitergeben und abmelden, wenn du das Gerät verlässt.", "PIN არავის უთხრა და გამოდი სისტემიდან, როცა მოწყობილობას ტოვებ."),
        T("Every sale is booked and every guest gets a receipt (in Germany the receipt is mandatory).", "Jeder Verkauf wird gebucht, jeder Gast bekommt einen Beleg (in Deutschland Belegausgabepflicht).", "ყოველი გაყიდვა ტარდება და ყოველი სტუმარი იღებს ქვითარს."),
        T("Guest data (names, phone numbers, allergies) stays in the system: no photos, no lists on paper.", "Gästedaten (Namen, Telefonnummern, Allergien) bleiben im System: keine Fotos, keine Zettel.", "სტუმრების მონაცემები (სახელი, ტელეფონი, ალერგია) რჩება სისტემაში: არც ფოტო, არც ქაღალდის სია."),
      ],
      tip: T("Practise on the till in training mode: nothing is booked or fiscalised.", "Übe an der Kasse im Trainingsmodus: dort wird nichts gebucht oder fiskalisiert.", "ივარჯიშე სალაროზე სავარჯიშო რეჟიმში: იქ არაფერი ტარდება."),
    },
    {
      id: "safety",
      title: T("Safety at work", "Arbeitssicherheit", "შრომის უსაფრთხოება"),
      points: [
        T("Know where the first aid kit, fire extinguisher and emergency exits are.", "Wisse, wo Verbandkasten, Feuerlöscher und Notausgänge sind.", "იცოდე, სად არის პირველადი დახმარების ყუთი, ცეცხლმაქრი და საევაკუაციო გასასვლელები."),
        T("Wipe up spills at once or mark them: slipping is the most common accident.", "Verschüttetes sofort aufwischen oder absichern: Ausrutschen ist der häufigste Unfall.", "დაღვრილი მაშინვე მოწმინდე ან მონიშნე: დაცურება ყველაზე ხშირი უბედური შემთხვევაა."),
        T("Report every accident, even small cuts, and have it entered in the first aid log.", "Jeden Unfall melden, auch kleine Schnitte, und ins Verbandbuch eintragen lassen.", "შეატყობინე ყოველი შემთხვევა, პატარა ჭრილობაც კი, და ჩაიწერე პირველადი დახმარების ჟურნალში."),
        T("Keep emergency exits and escape routes free at all times.", "Notausgänge und Fluchtwege immer freihalten.", "საევაკუაციო გასასვლელები ყოველთვის თავისუფალი იყოს."),
      ],
    },
  ],
  quiz: [
    Q("g1", T("A colleague asks you to check them in because they are running late. What do you do?", "Ein Kollege bittet dich, ihn einzuchecken, weil er sich verspätet. Was tust du?", "კოლეგა გთხოვს, რომ ის შეიყვანო სისტემაში, რადგან აგვიანდება. რას აკეთებ?"),
      [T("Check them in, they are almost here", "Einchecken, er ist ja gleich da", "შევიყვან, მალე მოვა"), T("Refuse: everyone checks in only themselves", "Ablehnen: jeder checkt nur sich selbst ein", "უარს ვეუბნები: ყველა მხოლოდ თავს შეიყვანს"), T("Give them my PIN", "Ihm meine PIN geben", "ჩემს PIN-ს მივცემ")],
      [1], T("Time records must be true. Checking in for others is falsification.", "Zeiterfassung muss stimmen. Für andere einchecken ist Manipulation.", "დროის აღრიცხვა სწორი უნდა იყოს. სხვის ნაცვლად შესვლა გაყალბებაა.")),
    Q("g2", T("After how many hours of work is a 30-minute break required?", "Ab wie vielen Arbeitsstunden ist eine Pause von 30 Minuten Pflicht?", "რამდენი საათის მუშაობის შემდეგ არის 30-წუთიანი შესვენება სავალდებულო?"),
      [T("4 hours", "4 Stunden", "4 საათი"), T("6 hours", "6 Stunden", "6 საათი"), T("8 hours", "8 Stunden", "8 საათი")], [1]),
    Q("g3", T("Which statements are right? (several)", "Welche Aussagen stimmen? (mehrere)", "რომელი დებულებებია სწორი? (რამდენიმე)"),
      [T("My PIN is personal", "Meine PIN ist persönlich", "ჩემი PIN პირადია"), T("Every guest gets a receipt", "Jeder Gast bekommt einen Beleg", "ყოველი სტუმარი იღებს ქვითარს"), T("I can photograph a reservation list for later", "Ich darf die Reservierungsliste für später abfotografieren", "შემიძლია ჯავშნების სია გადავიღო მოგვიანებისთვის")],
      [0, 1], T("Guest data stays in the system.", "Gästedaten bleiben im System.", "სტუმრების მონაცემები რჩება სისტემაში.")),
    Q("g4", T("You cut your finger slightly. What do you do?", "Du schneidest dich leicht in den Finger. Was tust du?", "თითი ოდნავ გაიჭერი. რას აკეთებ?"),
      [T("Keep working, it is small", "Weiterarbeiten, ist ja klein", "ვაგრძელებ მუშაობას, პატარაა"), T("Cover it, tell the shift lead, enter it in the first aid log", "Abdecken, Schichtleitung informieren, ins Verbandbuch eintragen", "ვაფარებ, ვატყობინებ ცვლის ხელმძღვანელს, ვწერ ჟურნალში")], [1]),
    Q("g5", T("You are sick on the morning of your shift. Whom do you tell?", "Du bist am Morgen deiner Schicht krank. Wen informierst du?", "ცვლის დილით ავად ხარ. ვის ატყობინებ?"),
      [T("A colleague by message", "Einen Kollegen per Nachricht", "კოლეგას მესიჯით"), T("The shift lead by phone, before the shift", "Die Schichtleitung telefonisch, vor Schichtbeginn", "ცვლის ხელმძღვანელს ტელეფონით, ცვლამდე")], [1]),
  ],
};

// ===========================================================================
// Service
// ===========================================================================

const RULES_SERVICE: CourseDef = {
  key: "rules-service",
  kind: "rules",
  area: "service",
  icon: "🍽️",
  title: T("Service rules", "Regeln im Service", "მომსახურების წესები"),
  summary: T("Guests, allergens, orders, payment and youth protection", "Gäste, Allergene, Bestellung, Bezahlung und Jugendschutz", "სტუმრები, ალერგენები, შეკვეთა, გადახდა და არასრულწლოვანთა დაცვა"),
  profiles: ["server", "manager", "owner"],
  mandatory: true,
  validityMonths: 6,
  dueDays: 7,
  passPercent: 80,
  enforcement: "warn",
  minutes: 8,
  lessons: [
    {
      id: "guests",
      title: T("Welcoming guests", "Gäste empfangen", "სტუმრების მიღება"),
      points: [
        T("Greet every guest within one minute, even if you cannot seat them yet.", "Jeden Gast innerhalb einer Minute begrüßen, auch wenn du noch keinen Tisch hast.", "ყოველ სტუმარს მიესალმე ერთ წუთში, მაშინაც, თუ მაგიდა ჯერ არ გაქვს."),
        T("Check the reservation in the app before seating, and mark walk-ins.", "Vor dem Platzieren die Reservierung in der App prüfen, Laufkundschaft eintragen.", "დასმამდე შეამოწმე ჯავშანი აპში, ჯავშნის გარეშე მოსულები ჩაწერე."),
        T("Complaints: listen, apologise, solve or get the shift lead. Never argue.", "Beschwerden: zuhören, entschuldigen, lösen oder Schichtleitung holen. Nie diskutieren.", "საჩივარი: მოუსმინე, ბოდიში მოუხადე, მოაგვარე ან დაუძახე ხელმძღვანელს. არასდროს იკამათო."),
      ],
    },
    {
      id: "allergens",
      title: T("Allergens", "Allergene", "ალერგენები"),
      intro: T("14 allergens must be declared in the EU: gluten, crustaceans, eggs, fish, peanuts, soy, milk, nuts, celery, mustard, sesame, sulphites, lupin and molluscs.", "14 Allergene müssen in der EU gekennzeichnet werden: Gluten, Krebstiere, Eier, Fisch, Erdnüsse, Soja, Milch, Schalenfrüchte, Sellerie, Senf, Sesam, Sulfite, Lupinen und Weichtiere.", "ევროკავშირში 14 ალერგენი უნდა იყოს მითითებული: გლუტენი, კიბოსნაირები, კვერცხი, თევზი, მიწის თხილი, სოია, რძე, კაკალი, ნიახური, მდოგვი, სეზამი, სულფიტები, ლუპინი და მოლუსკები."),
      dos: [
        T("Ask about allergies when taking the order and add it as a note to the item.", "Bei der Bestellung nach Allergien fragen und als Hinweis am Artikel erfassen.", "შეკვეთისას იკითხე ალერგიაზე და ჩაწერე შენიშვნად პროდუქტზე."),
        T("Look up the allergens in the app or ask the kitchen.", "Allergene in der App nachsehen oder in der Küche fragen.", "ალერგენები ნახე აპში ან იკითხე სამზარეულოში."),
      ],
      donts: [T("Never guess. If you are not sure, say so and check.", "Nie raten. Wenn du unsicher bist, sag es und frag nach.", "არასდროს გამოიცნო. თუ არ ხარ დარწმუნებული, თქვი და გადაამოწმე.")],
    },
    {
      id: "orders",
      title: T("Orders and payment", "Bestellung und Bezahlung", "შეკვეთა და გადახდა"),
      points: [
        T("Every item goes into the till before it is served. No drinks 'on the side'.", "Jeder Artikel wird gebucht, bevor er serviert wird. Keine Getränke 'nebenbei'.", "ყოველი პროდუქტი ტარდება სალაროში მიტანამდე. არანაირი სასმელი 'გვერდით'."),
        T("Voids and discounts only with a reason; the system records who did it.", "Stornos und Rabatte nur mit Grund; das System speichert, wer es war.", "გაუქმება და ფასდაკლება მხოლოდ მიზეზით; სისტემა იმახსოვრებს, ვინ გააკეთა."),
        T("Give the receipt with every payment. Count change back to the guest.", "Bei jeder Zahlung den Beleg geben. Wechselgeld vorzählen.", "ყოველ გადახდაზე მიეცი ქვითარი. ხურდა დაუთვალე სტუმარს."),
        T("Tips are entered in the app; card tips are paid out according to the tip rules.", "Trinkgeld wird in der App erfasst; Kartentrinkgeld wird nach den Trinkgeldregeln ausgezahlt.", "ჩაის ფული აპში ფიქსირდება; ბარათით მიღებული ჩაი ნაწილდება წესების მიხედვით."),
      ],
    },
    {
      id: "youth",
      title: T("Youth protection", "Jugendschutz", "არასრულწლოვანთა დაცვა"),
      points: [
        T("Germany: beer, wine and sparkling wine from 16; spirits and drinks containing spirits from 18.", "Deutschland: Bier, Wein und Sekt ab 16, Spirituosen und spirituosenhaltige Getränke ab 18.", "გერმანია: ლუდი, ღვინო და შამპანური 16 წლიდან; მაგარი სასმელები 18 წლიდან."),
        T("Georgia: no alcohol or tobacco for under-18s.", "Georgien: kein Alkohol und kein Tabak unter 18.", "საქართველო: 18 წლამდე არც ალკოჰოლი, არც თამბაქო."),
        T("If in doubt, ask for ID. The till asks for an age check on these items.", "Im Zweifel Ausweis zeigen lassen. Die Kasse fragt bei diesen Artikeln nach dem Alter.", "ეჭვის შემთხვევაში მოითხოვე პირადობა. სალარო ამ პროდუქტებზე ასაკს ამოწმებს."),
        T("No alcohol for guests who are visibly drunk.", "Kein Alkohol an erkennbar Betrunkene.", "ალკოჰოლი არ მიეცე აშკარად მთვრალ სტუმარს."),
      ],
    },
  ],
  quiz: [
    Q("s1", T("A guest asks if a dish contains nuts. You don't know. What do you do?", "Ein Gast fragt, ob ein Gericht Nüsse enthält. Du weißt es nicht. Was tust du?", "სტუმარი გეკითხება, შეიცავს თუ არა კერძი თხილს. არ იცი. რას აკეთებ?"),
      [T("Say 'probably not'", "Sagen 'eher nicht'", "ვეუბნები 'ალბათ არა'"), T("Check in the app or ask the kitchen and come back", "In der App nachsehen oder in der Küche fragen und zurückkommen", "ვამოწმებ აპში ან ვეკითხები სამზარეულოს და ვბრუნდები")], [1]),
    Q("s2", T("How many allergens must be declared in the EU?", "Wie viele Allergene müssen in der EU gekennzeichnet werden?", "რამდენი ალერგენი უნდა იყოს მითითებული ევროკავშირში?"),
      [T("7", "7", "7"), T("14", "14", "14"), T("21", "21", "21")], [1]),
    Q("s3", T("In Germany a 17-year-old orders a gin and tonic. Allowed?", "In Deutschland bestellt eine 17-Jährige einen Gin Tonic. Erlaubt?", "გერმანიაში 17 წლის სტუმარი ჯინ-ტონიკს უკვეთავს. დაშვებულია?"),
      [T("Yes, it is a mixed drink", "Ja, ist ja ein Mischgetränk", "კი, შერეული სასმელია"), T("No, drinks containing spirits only from 18", "Nein, spirituosenhaltige Getränke erst ab 18", "არა, მაგარი სასმელის შემცველი მხოლოდ 18-დან")], [1]),
    Q("s4", T("A regular wants a coffee 'without a receipt'. Correct?", "Ein Stammgast möchte einen Kaffee 'ohne Bon'. Richtig?", "მუდმივი სტუმარი ყავას 'ქვითრის გარეშე' ითხოვს. სწორია?"),
      [T("Book it and give the receipt", "Buchen und Beleg geben", "ვატარებ და ვაძლევ ქვითარს"), T("Fine for regulars", "Bei Stammgästen ok", "მუდმივებისთვის ნორმალურია")], [0]),
  ],
};

// ===========================================================================
// Bar
// ===========================================================================

const RULES_BAR: CourseDef = {
  key: "rules-bar",
  kind: "rules",
  area: "bar",
  icon: "🍸",
  title: T("Bar rules", "Regeln an der Bar", "ბარის წესები"),
  summary: T("Serving responsibly, measures, ice and glass hygiene, tabs and cash", "Verantwortungsvoller Ausschank, Schankmaße, Eis- und Glashygiene, Tabs und Kasse", "პასუხისმგებლიანი მიწოდება, ზომები, ყინულისა და ჭიქების ჰიგიენა, ანგარიშები და სალარო"),
  profiles: ["bartender", "manager"],
  mandatory: true,
  validityMonths: 6,
  dueDays: 7,
  passPercent: 80,
  enforcement: "warn",
  minutes: 8,
  lessons: [
    {
      id: "responsible",
      title: T("Serving responsibly", "Verantwortungsvoller Ausschank", "პასუხისმგებლიანი მიწოდება"),
      points: [
        T("Age limits: Germany beer/wine 16, spirits 18 (also in mixed drinks); Georgia 18 for all alcohol.", "Altersgrenzen: Deutschland Bier/Wein 16, Spirituosen 18 (auch in Mischgetränken); Georgien 18 für jeden Alkohol.", "ასაკი: გერმანია ლუდი/ღვინო 16, მაგარი 18 (კოქტეილშიც); საქართველო 18 ყველა ალკოჰოლზე."),
        T("Check ID whenever a guest might be younger than 25.", "Ausweis prüfen, wenn ein Gast jünger als 25 aussehen könnte.", "შეამოწმე პირადობა, თუ სტუმარი 25 წელზე უმცროსად გამოიყურება."),
        T("No alcohol for visibly drunk guests. Offer water and tell the shift lead.", "Kein Alkohol an erkennbar Betrunkene. Wasser anbieten, Schichtleitung informieren.", "ალკოჰოლი არა აშკარად მთვრალებს. შესთავაზე წყალი, უთხარი ხელმძღვანელს."),
        T("At least one non-alcoholic drink must not be more expensive than the cheapest alcoholic drink (Germany).", "Mindestens ein alkoholfreies Getränk darf nicht teurer sein als das billigste alkoholische (Deutschland).", "მინიმუმ ერთი უალკოჰოლო სასმელი არ უნდა იყოს ყველაზე იაფ ალკოჰოლურზე ძვირი (გერმანია)."),
      ],
    },
    {
      id: "measures",
      title: T("Measures and booking", "Schankmaße und Buchen", "ზომები და გატარება"),
      points: [
        T("Use the jigger for every spirit: 2 cl or 4 cl as on the menu.", "Für jede Spirituose den Messbecher nutzen: 2 cl oder 4 cl laut Karte.", "ყოველ მაგარ სასმელზე გამოიყენე საზომი: 2 ან 4 სლ მენიუს მიხედვით."),
        T("Fill draught beer to the line on the glass.", "Bier bis zum Eichstrich zapfen.", "ლუდი ჩამოასხი ჭიქის ხაზამდე."),
        T("Book first, then pour. Free drinks only as 'staff' or 'invitation' with a reason.", "Erst buchen, dann ausschenken. Freigetränke nur als 'Personal' oder 'Einladung' mit Grund.", "ჯერ გაატარე, მერე ჩამოასხი. უფასო სასმელი მხოლოდ მიზეზით."),
        T("Stock counts compare poured and sold drinks. Differences are checked.", "Inventuren vergleichen Ausgeschenktes mit Verkauftem. Abweichungen werden geprüft.", "ინვენტარიზაცია ადარებს ჩამოსხმულს და გაყიდულს. სხვაობები მოწმდება."),
      ],
    },
    {
      id: "hygiene",
      title: T("Ice and glass hygiene", "Eis- und Glashygiene", "ყინულისა და ჭიქების ჰიგიენა"),
      dos: [
        T("Take ice only with the ice scoop, never with a glass or by hand.", "Eis nur mit der Eisschaufel nehmen, nie mit dem Glas oder der Hand.", "ყინული აიღე მხოლოდ ნიჩბით, არასდროს ჭიქით ან ხელით."),
        T("A glass broken near the ice: empty and clean the whole ice well.", "Glas in der Nähe des Eises zerbrochen: Eisbehälter komplett leeren und reinigen.", "ყინულთან ჭიქა გატყდა: მთლიანად დაცალე და გაასუფთავე ყინულის ყუთი."),
        T("Clean the tap lines and the glass washer as in the cleaning plan.", "Zapfanlage und Gläserspüler nach Reinigungsplan reinigen.", "ონკანის სისტემა და ჭიქის სარეცხი გაასუფთავე გეგმის მიხედვით."),
      ],
      donts: [T("No chipped glasses: throw them away.", "Keine angeschlagenen Gläser: wegwerfen.", "დაბზარული ჭიქები არა: გადააგდე.")],
    },
    {
      id: "cash",
      title: T("Tabs and cash", "Tabs und Kasse", "ანგარიშები და სალარო"),
      points: [
        T("Open a tab only with a name and, if required, a pre-authorised card.", "Tab nur mit Namen und, falls verlangt, vorautorisierter Karte öffnen.", "ანგარიში გახსენი მხოლოდ სახელით და, საჭიროებისას, წინასწარ ავტორიზებული ბარათით."),
        T("Opening the drawer without a sale needs a reason (and sometimes a manager PIN).", "Schublade ohne Verkauf öffnen nur mit Grund (teils mit Manager-PIN).", "უჯრის გახსნა გაყიდვის გარეშე მხოლოდ მიზეზით (ზოგჯერ მენეჯერის PIN-ით)."),
        T("At the end of the shift count the cash blind: the system shows the difference afterwards.", "Zum Schichtende Kasse blind zählen: die Differenz zeigt das System danach.", "ცვლის ბოლოს დაითვალე ფული ბრმად: სხვაობას სისტემა მერე აჩვენებს."),
      ],
    },
  ],
  quiz: [
    Q("b1", T("How do you take ice?", "Wie nimmst du Eis?", "როგორ იღებ ყინულს?"),
      [T("With the glass, it's faster", "Mit dem Glas, geht schneller", "ჭიქით, უფრო სწრაფია"), T("With the ice scoop", "Mit der Eisschaufel", "ყინულის ნიჩბით"), T("With clean hands", "Mit sauberen Händen", "სუფთა ხელებით")], [1]),
    Q("b2", T("A glass breaks over the ice well. What now?", "Über dem Eisbehälter zerbricht ein Glas. Was jetzt?", "ყინულის ყუთზე ჭიქა გატყდა. ახლა რა?"),
      [T("Pick out the shards", "Scherben herausfischen", "ნამსხვრევებს ამოვიღებ"), T("Empty and clean the whole ice well", "Eisbehälter komplett leeren und reinigen", "მთლიანად დავცლი და გავასუფთავებ")], [1]),
    Q("b3", T("A visibly drunk guest orders another beer.", "Ein erkennbar betrunkener Gast bestellt noch ein Bier.", "აშკარად მთვრალი სტუმარი კიდევ ერთ ლუდს უკვეთავს."),
      [T("Serve, the guest is an adult", "Ausschenken, ist ja erwachsen", "მივცემ, სრულწლოვანია"), T("Refuse politely, offer water, inform the shift lead", "Höflich ablehnen, Wasser anbieten, Schichtleitung informieren", "თავაზიანად უარს ვეტყვი, შევთავაზებ წყალს, ვეტყვი ხელმძღვანელს")], [1]),
    Q("b4", T("Pour first and book later when it is busy.", "Bei viel Betrieb erst ausschenken und später buchen.", "როცა ბევრი საქმეა, ჯერ ჩამოვასხამ და მერე გავატარებ."), [YES, NO], [1],
      T("Always book first. Unbooked drinks show up as missing stock.", "Immer zuerst buchen. Nicht gebuchte Getränke fehlen später im Bestand.", "ყოველთვის ჯერ გაატარე. გაუტარებელი სასმელი მარაგში დანაკლისად ჩანს.")),
  ],
};

// ===========================================================================
// Kitchen
// ===========================================================================

const RULES_KITCHEN: CourseDef = {
  key: "rules-kitchen",
  kind: "rules",
  area: "kitchen",
  icon: "👨‍🍳",
  title: T("Kitchen rules", "Regeln in der Küche", "სამზარეულოს წესები"),
  summary: T("Labelling, separation, allergens in recipes, knives, heat and cleaning", "Kennzeichnung, Trennung, Allergene in Rezepten, Messer, Hitze und Reinigung", "მარკირება, განცალკევება, ალერგენები რეცეპტებში, დანები, სიცხე და დასუფთავება"),
  profiles: ["kitchen", "manager"],
  mandatory: true,
  validityMonths: 6,
  dueDays: 7,
  passPercent: 80,
  enforcement: "warn",
  minutes: 8,
  lessons: [
    {
      id: "mise",
      title: T("Labelling and storage", "Kennzeichnen und Lagern", "მარკირება და შენახვა"),
      points: [
        T("Label everything you prepare: product, date, use-by, your initials. Print labels from the app.", "Alles Vorbereitete kennzeichnen: Produkt, Datum, verbrauchen bis, Kürzel. Etiketten aus der App drucken.", "ყველაფერი, რასაც ამზადებ, მონიშნე: პროდუქტი, თარიღი, ვარგისიანობა, ინიციალები. ეტიკეტი დაბეჭდე აპიდან."),
        T("First expired, first out (FEFO): older goods to the front.", "Was zuerst abläuft, wird zuerst verbraucht (FEFO): ältere Ware nach vorne.", "რაც ადრე იწურება, ის გამოიყენე პირველად (FEFO): ძველი წინ."),
        T("Raw meat and fish at the bottom of the fridge, ready-to-eat food on top.", "Rohes Fleisch und Fisch unten im Kühlschrank, verzehrfertige Speisen oben.", "უმი ხორცი და თევზი მაცივრის ქვედა თაროზე, მზა საკვები ზემოთ."),
        T("Cover all food in the fridge. Nothing stands on the floor.", "Alle Lebensmittel im Kühlschrank abdecken. Nichts steht auf dem Boden.", "მაცივარში ყველაფერი დაფარე. იატაკზე არაფერი დგას."),
      ],
    },
    {
      id: "separation",
      title: T("Separation and allergens", "Trennung und Allergene", "განცალკევება და ალერგენები"),
      points: [
        T("Use the colour-coded boards: red raw meat, blue fish, green vegetables, yellow poultry, white bread and dairy.", "Farbige Schneidbretter nutzen: rot rohes Fleisch, blau Fisch, grün Gemüse, gelb Geflügel, weiß Brot und Milchprodukte.", "გამოიყენე ფერადი დაფები: წითელი უმი ხორცი, ლურჯი თევზი, მწვანე ბოსტნეული, ყვითელი ფრინველი, თეთრი პური და რძის პროდუქტები."),
        T("Cook only by the recipe in the app: it holds the allergens. Changing an ingredient changes the allergens.", "Nur nach dem Rezept in der App kochen: es enthält die Allergene. Zutat geändert = Allergene geändert.", "მოამზადე მხოლოდ აპის რეცეპტით: იქ ალერგენებია. ინგრედიენტის შეცვლა ალერგენებსაც ცვლის."),
        T("An allergy note on a ticket: clean board, knife and pan, and prepare it separately.", "Allergie-Hinweis auf dem Bon: sauberes Brett, Messer und Pfanne, getrennt zubereiten.", "ალერგიის შენიშვნა ბილეთზე: სუფთა დაფა, დანა და ტაფა, მოამზადე ცალკე."),
      ],
    },
    {
      id: "safety",
      title: T("Knives, heat and cleaning", "Messer, Hitze und Reinigung", "დანები, სიცხე და დასუფთავება"),
      dos: [
        T("Carry knives pointing down and never leave them in the sink.", "Messer mit der Spitze nach unten tragen, nie ins Spülbecken legen.", "დანა წვერით ქვემოთ ატარე, არასდროს ჩადო ნიჟარაში."),
        T("Use dry cloths for hot pans; say 'hot' and 'behind' out loud.", "Für heiße Pfannen trockene Tücher; laut 'heiß' und 'hinter dir' sagen.", "ცხელი ტაფისთვის მშრალი ტილო; ხმამაღლა თქვი 'ცხელია' და 'უკან ვარ'."),
        T("Clean and sanitise as in the cleaning plan and tick it off in the checklist.", "Nach Reinigungsplan reinigen und desinfizieren und in der Checkliste abhaken.", "გაასუფთავე და გაუსნებოვნე გეგმის მიხედვით და მონიშნე ჩეკლისტში."),
      ],
      donts: [T("Never use a damaged or wet glove at the fryer.", "Nie mit beschädigtem oder nassem Handschuh an die Fritteuse.", "არასდროს დაგაზიანებული ან სველი ხელთათმანით ფრიტიურთან.")],
    },
  ],
  quiz: [
    Q("k1", T("Where does raw chicken belong in the fridge?", "Wo gehört rohes Hähnchen in den Kühlschrank?", "სად უნდა იყოს უმი ქათამი მაცივარში?"),
      [T("Top shelf", "Oberstes Fach", "ზედა თარო"), T("Bottom shelf", "Unterstes Fach", "ქვედა თარო"), T("Next to the salad", "Neben den Salat", "სალათის გვერდით")], [1]),
    Q("k2", T("Which board for raw fish?", "Welches Brett für rohen Fisch?", "რომელი დაფა უმი თევზისთვის?"),
      [T("Red", "Rot", "წითელი"), T("Blue", "Blau", "ლურჯი"), T("Green", "Grün", "მწვანე")], [1]),
    Q("k3", T("What belongs on a prep label? (several)", "Was gehört auf ein Etikett? (mehrere)", "რა უნდა ეწეროს ეტიკეტზე? (რამდენიმე)"),
      [T("Product", "Produkt", "პროდუქტი"), T("Date and use-by", "Datum und verbrauchen bis", "თარიღი და ვარგისიანობა"), T("Initials", "Kürzel", "ინიციალები"), T("Price", "Preis", "ფასი")], [0, 1, 2]),
    Q("k4", T("You replace butter with margarine in a recipe. What must happen?", "Du ersetzt im Rezept Butter durch Margarine. Was muss passieren?", "რეცეპტში კარაქს მარგარინით ცვლი. რა უნდა მოხდეს?"),
      [T("Nothing", "Nichts", "არაფერი"), T("Update the recipe and allergens and tell the service", "Rezept und Allergene anpassen und den Service informieren", "განაახლე რეცეპტი და ალერგენები და შეატყობინე მომსახურებას")], [1]),
  ],
};

// ===========================================================================
// Retail and till
// ===========================================================================

const RULES_RETAIL: CourseDef = {
  key: "rules-retail",
  kind: "rules",
  area: "retail",
  icon: "🛍️",
  title: T("Shop and till rules", "Regeln für Laden und Kasse", "მაღაზიისა და სალაროს წესები"),
  summary: T("Receipts, cash, returns, counterfeit money, age checks and theft", "Belege, Bargeld, Rückgaben, Falschgeld, Alterskontrolle und Diebstahl", "ქვითრები, ნაღდი ფული, დაბრუნება, ყალბი ფული, ასაკის შემოწმება და ქურდობა"),
  profiles: ["cashier", "manager"],
  mandatory: true,
  validityMonths: 6,
  dueDays: 7,
  passPercent: 80,
  enforcement: "warn",
  minutes: 7,
  lessons: [
    {
      id: "till",
      title: T("At the till", "An der Kasse", "სალაროსთან"),
      points: [
        T("Scan every item; enter prices by hand only if there is no barcode.", "Jeden Artikel scannen; Preise nur ohne Barcode von Hand eingeben.", "ყოველი პროდუქტი დაასკანერე; ფასი ხელით მხოლოდ შტრიხკოდის გარეშე."),
        T("Every sale gets a receipt. Close the drawer after every payment.", "Jeder Verkauf bekommt einen Beleg. Schublade nach jeder Zahlung schließen.", "ყოველ გაყიდვას აქვს ქვითარი. უჯრა დახურე ყოველი გადახდის შემდეგ."),
        T("Put the note on the drawer until the change is counted out.", "Den Schein auf der Schublade liegen lassen, bis das Wechselgeld vorgezählt ist.", "ბანკნოტი დატოვე უჯრაზე, სანამ ხურდას არ დაუთვლი."),
        T("Count the cash blind at the end of the shift.", "Zum Schichtende Kasse blind zählen.", "ცვლის ბოლოს ფული დაითვალე ბრმად."),
      ],
    },
    {
      id: "money",
      title: T("Counterfeit money and returns", "Falschgeld und Rückgaben", "ყალბი ფული და დაბრუნება"),
      points: [
        T("Feel – look – tilt: raised print, watermark, hologram.", "Fühlen – Sehen – Kippen: Relief, Wasserzeichen, Hologramm.", "შეეხე – დახედე – დახარე: რელიეფი, წყლის ნიშანი, ჰოლოგრამა."),
        T("Suspicious note: keep it if you can, stay calm and get the shift lead.", "Verdächtiger Schein: wenn möglich einbehalten, ruhig bleiben, Schichtleitung holen.", "საეჭვო ბანკნოტი: შეძლებისდაგვარად დაიტოვე, დამშვიდდი, დაუძახე ხელმძღვანელს."),
        T("Returns only with the receipt (or the order in the system); refunds go back to the original payment method.", "Rückgaben nur mit Beleg (oder Bestellung im System); Erstattung auf das ursprüngliche Zahlungsmittel.", "დაბრუნება მხოლოდ ქვითრით (ან სისტემაში შეკვეთით); თანხა უბრუნდება იმავე საშუალებით."),
        T("Never refund your own sale or a sale to friends or family.", "Nie eigene Verkäufe oder Verkäufe an Freunde und Familie erstatten.", "არასდროს დააბრუნო საკუთარი გაყიდვა ან მეგობრების და ოჯახის გაყიდვა."),
      ],
    },
    {
      id: "theft",
      title: T("Age checks and theft", "Alterskontrolle und Diebstahl", "ასაკის შემოწმება და ქურდობა"),
      dos: [
        T("Ask for ID for alcohol, tobacco and age-rated items when in doubt.", "Bei Alkohol, Tabak und altersbeschränkten Artikeln im Zweifel Ausweis verlangen.", "ალკოჰოლზე, თამბაქოზე და ასაკობრივ პროდუქტზე ეჭვისას მოითხოვე პირადობა."),
        T("Suspected theft: stay friendly, address the person, call the shift lead.", "Verdacht auf Diebstahl: freundlich bleiben, ansprechen, Schichtleitung rufen.", "ქურდობის ეჭვი: იყავი თავაზიანი, მიმართე პირს, დაუძახე ხელმძღვანელს."),
      ],
      donts: [T("Never chase or hold anyone physically. Your safety comes first.", "Nie hinterherlaufen oder festhalten. Deine Sicherheit geht vor.", "არასდროს დაედევნო ან ფიზიკურად დააკავო ვინმე. შენი უსაფრთხოება პირველია.")],
    },
  ],
  quiz: [
    Q("r1", T("Where does the guest's note stay while you count the change?", "Wo bleibt der Geldschein des Kunden, während du Wechselgeld zählst?", "სად რჩება მყიდველის ბანკნოტი, სანამ ხურდას ითვლი?"),
      [T("In the drawer", "In der Schublade", "უჯრაში"), T("On the drawer, visible", "Sichtbar auf der Schublade", "უჯრაზე, ხილულად")], [1]),
    Q("r2", T("How do you check a note?", "Wie prüfst du einen Geldschein?", "როგორ ამოწმებ ბანკნოტს?"),
      [T("Feel – look – tilt", "Fühlen – Sehen – Kippen", "შეეხე – დახედე – დახარე"), T("Smell it", "Daran riechen", "ვყნოსავ")], [0]),
    Q("r3", T("A thief runs out with goods. What do you do?", "Ein Dieb rennt mit Ware hinaus. Was tust du?", "ქურდი საქონლით გარბის. რას აკეთებ?"),
      [T("Run after them", "Hinterherrennen", "დავედევნები"), T("Do not chase; note what happened and call the shift lead", "Nicht verfolgen; merken, was passiert ist, Schichtleitung rufen", "არ დავედევნები; დავიმახსოვრებ რა მოხდა და დავუძახებ ხელმძღვანელს")], [1]),
    Q("r4", T("Your friend wants to return a jacket you sold her. Can you do the refund?", "Deine Freundin will eine Jacke zurückgeben, die du ihr verkauft hast. Darfst du erstatten?", "მეგობარს უნდა დააბრუნოს ქურთუკი, რომელიც შენ მიჰყიდე. შეგიძლია თანხის დაბრუნება?"),
      [T("Yes", "Ja", "კი"), T("No, a colleague or the shift lead does it", "Nein, das macht eine Kollegin oder die Schichtleitung", "არა, ამას აკეთებს კოლეგა ან ხელმძღვანელი")], [1]),
  ],
};

// ===========================================================================
// Stock and goods receiving
// ===========================================================================

const RULES_STOCK: CourseDef = {
  key: "rules-stock",
  kind: "rules",
  area: "stock",
  icon: "📦",
  title: T("Stock and goods receiving rules", "Regeln für Lager und Wareneingang", "საწყობისა და საქონლის მიღების წესები"),
  summary: T("Checking deliveries, temperatures, best-before dates, FEFO, four-eyes principle and lifting", "Lieferungen prüfen, Temperaturen, MHD, FEFO, Vier-Augen-Prinzip und Heben", "მიწოდების შემოწმება, ტემპერატურა, ვარგისიანობა, FEFO, ოთხი თვალის პრინციპი და აწევა"),
  profiles: ["stock", "kitchen", "manager"],
  mandatory: true,
  validityMonths: 6,
  dueDays: 7,
  passPercent: 80,
  enforcement: "warn",
  minutes: 7,
  lessons: [
    {
      id: "receiving",
      title: T("Checking a delivery", "Lieferung prüfen", "მიწოდების შემოწმება"),
      points: [
        T("Check every delivery in the app before signing: quantity, damage, best-before date.", "Jede Lieferung in der App prüfen, bevor du unterschreibst: Menge, Schäden, MHD.", "ყოველი მიწოდება შეამოწმე აპში ხელმოწერამდე: რაოდენობა, დაზიანება, ვარგისიანობა."),
        T("Measure the temperature of chilled and frozen goods: chilled max. 7 °C (minced meat 2 °C, fish 2 °C), frozen −18 °C or colder.", "Temperatur von Kühl- und Tiefkühlware messen: Kühlware max. 7 °C (Hackfleisch, Fisch 2 °C), TK −18 °C oder kälter.", "გაზომე გაცივებული და გაყინული საქონლის ტემპერატურა: გაცივებული მაქს. 7 °C (ფარში, თევზი 2 °C), გაყინული −18 °C ან ცივი."),
        T("Too warm, damaged or expired: refuse or note it; the app creates the supplier claim.", "Zu warm, beschädigt oder abgelaufen: ablehnen oder vermerken; die App erstellt die Reklamation.", "ძალიან თბილი, დაზიანებული ან ვადაგასული: უარი თქვი ან ჩაინიშნე; აპი ქმნის პრეტენზიას."),
        T("Chilled and frozen goods go into the cold room within 15 minutes.", "Kühl- und TK-Ware innerhalb von 15 Minuten einlagern.", "გაცივებული და გაყინული საქონელი 15 წუთში შეინახე სამაცივრეში."),
      ],
    },
    {
      id: "storage",
      title: T("Storing", "Lagern", "შენახვა"),
      points: [
        T("FEFO: what expires first is used first. New goods go to the back.", "FEFO: was zuerst abläuft, wird zuerst verbraucht. Neue Ware nach hinten.", "FEFO: რაც ადრე იწურება, ის პირველად. ახალი საქონელი უკან."),
        T("Nothing on the floor; cleaning products separate from food.", "Nichts auf dem Boden; Reinigungsmittel getrennt von Lebensmitteln.", "იატაკზე არაფერი; საწმენდი საშუალებები საკვებისგან ცალკე."),
        T("Book waste and breakage with a reason right away.", "Verderb und Bruch sofort mit Grund buchen.", "გაფუჭებული და გატეხილი მაშინვე გაატარე მიზეზით."),
      ],
    },
    {
      id: "control",
      title: T("Counts, four eyes and lifting", "Zählen, vier Augen und Heben", "დათვლა, ოთხი თვალი და აწევა"),
      points: [
        T("Spot checks are counted blind by someone who did not count last time.", "Stichproben zählt blind jemand, der beim letzten Mal nicht gezählt hat.", "შერჩევით შემოწმებას ბრმად ითვლის ის, ვინც წინა ჯერზე არ დაითვალა."),
        T("You never check your own work (four-eyes principle).", "Du prüfst nie deine eigene Arbeit (Vier-Augen-Prinzip).", "არასდროს ამოწმებ საკუთარ სამუშაოს (ოთხი თვალის პრინციპი)."),
        T("Lift with straight back and bent knees; heavy loads with two people or the trolley.", "Mit geradem Rücken und gebeugten Knien heben; schwere Lasten zu zweit oder mit dem Wagen.", "აწიე სწორი ზურგით და მოხრილი მუხლებით; მძიმე ტვირთი ორნი ან ურიკით."),
      ],
    },
  ],
  quiz: [
    Q("st1", T("Chilled meat arrives at 11 °C. What do you do?", "Kühlfleisch kommt mit 11 °C an. Was tust du?", "გაცივებული ხორცი 11 °C-ზე მოვიდა. რას აკეთებ?"),
      [T("Accept it and put it in the fridge quickly", "Annehmen und schnell kühlen", "მივიღებ და სწრაფად შევინახავ"), T("Refuse it and record the claim in the app", "Ablehnen und Reklamation in der App erfassen", "უარს ვიტყვი და ვაფიქსირებ პრეტენზიას აპში")], [1]),
    Q("st2", T("Frozen goods must be at least … cold?", "Tiefkühlware muss mindestens … kalt sein?", "გაყინული საქონელი მინიმუმ … ცივი უნდა იყოს?"),
      [T("−12 °C", "−12 °C", "−12 °C"), T("−18 °C", "−18 °C", "−18 °C"), T("0 °C", "0 °C", "0 °C")], [1]),
    Q("st3", T("What does FEFO mean?", "Was bedeutet FEFO?", "რას ნიშნავს FEFO?"),
      [T("First expired, first out", "Was zuerst abläuft, wird zuerst verbraucht", "რაც ადრე იწურება, ის პირველად"), T("Newest first", "Neueste zuerst", "უახლესი პირველად")], [0]),
    Q("st4", T("May you re-check a delivery you booked yourself?", "Darfst du eine Lieferung nachprüfen, die du selbst gebucht hast?", "შეგიძლია ხელახლა შეამოწმო მიწოდება, რომელიც თავად გაატარე?"),
      [T("Yes", "Ja", "კი"), T("No, four-eyes principle", "Nein, Vier-Augen-Prinzip", "არა, ოთხი თვალის პრინციპი")], [1]),
  ],
};

// ===========================================================================
// Management
// ===========================================================================

const RULES_MANAGEMENT: CourseDef = {
  key: "rules-management",
  kind: "rules",
  area: "management",
  icon: "🧭",
  title: T("Rules for shift leads and managers", "Regeln für Schichtleitung und Management", "წესები ცვლის ხელმძღვანელებისა და მენეჯერებისთვის"),
  summary: T("Working time law, duty of care, records, controls and sick staff", "Arbeitszeitgesetz, Fürsorgepflicht, Nachweise, Kontrollen und kranke Mitarbeiter", "სამუშაო დროის კანონი, ზრუნვის ვალდებულება, ჩანაწერები, კონტროლი და ავადმყოფი თანამშრომლები"),
  profiles: ["manager", "owner"],
  mandatory: true,
  validityMonths: 6,
  dueDays: 14,
  passPercent: 80,
  enforcement: "warn",
  minutes: 8,
  lessons: [
    {
      id: "time",
      title: T("Working time", "Arbeitszeit", "სამუშაო დრო"),
      points: [
        T("Germany (ArbZG): max. 10 hours a day, 11 hours rest between shifts (hospitality: 10 with compensation).", "Deutschland (ArbZG): max. 10 Stunden am Tag, 11 Stunden Ruhezeit zwischen Schichten (Gastronomie: 10 mit Ausgleich).", "გერმანია (ArbZG): დღეში მაქს. 10 საათი, ცვლებს შორის 11 საათი დასვენება (კვება: 10 კომპენსაციით)."),
        T("Young workers under 18: max. 8 hours, no work after 22:00 in hospitality (from 16).", "Jugendliche unter 18: max. 8 Stunden, in der Gastronomie (ab 16) nicht nach 22 Uhr.", "18 წლამდე: მაქს. 8 საათი, კვების სფეროში (16-დან) არა 22:00-ის შემდეგ."),
        T("The staff planner warns about rule breaks. Do not publish a plan with errors.", "Der Dienstplaner warnt bei Verstößen. Keinen Plan mit Fehlern veröffentlichen.", "გრაფიკის დამგეგმავი გაფრთხილებს დარღვევებზე. შეცდომიანი გეგმა არ გამოაქვეყნო."),
      ],
    },
    {
      id: "care",
      title: T("Duty of care and sick staff", "Fürsorge und kranke Mitarbeiter", "ზრუნვა და ავადმყოფი თანამშრომლები"),
      points: [
        T("Staff with diarrhoea, vomiting, fever with jaundice or infected wounds must not work with food. Send them home.", "Mitarbeiter mit Durchfall, Erbrechen, Fieber mit Gelbsucht oder infizierten Wunden dürfen nicht mit Lebensmitteln arbeiten. Nach Hause schicken.", "ფაღარათი, ღებინება, სიყვითლე ცხელებით ან ინფიცირებული ჭრილობა: საკვებთან მუშაობა აკრძალულია. გაუშვი სახლში."),
        T("New staff work with food only after the § 43 IfSG certificate (Germany) and the HACCP course.", "Neue Mitarbeiter arbeiten erst nach Bescheinigung nach § 43 IfSG (Deutschland) und HACCP-Kurs mit Lebensmitteln.", "ახალი თანამშრომელი საკვებთან მუშაობს მხოლოდ § 43 IfSG ცნობის (გერმანია) და HACCP კურსის შემდეგ."),
        T("Instruct new staff on their first day: house rules, area rules, tutorials.", "Neue Mitarbeiter am ersten Tag einweisen: Hausregeln, Bereichsregeln, Tutorials.", "ახალ თანამშრომლებს პირველივე დღეს აუხსენი: შინაგანაწესი, სფეროს წესები, გაკვეთილები."),
      ],
    },
    {
      id: "records",
      title: T("Records and controls", "Nachweise und Kontrollen", "ჩანაწერები და კონტროლი"),
      points: [
        T("Keep training records, the IfSG certificates and HACCP logs ready for the food inspector.", "Schulungsnachweise, IfSG-Bescheinigungen und HACCP-Protokolle für die Lebensmittelkontrolle bereithalten.", "ტრენინგის ჩანაწერები, IfSG ცნობები და HACCP ჟურნალები მზად იყოს ინსპექტორისთვის."),
        T("The training dashboard shows who is missing what. Goal: 100 % HACCP.", "Das Schulungs-Dashboard zeigt, wem was fehlt. Ziel: 100 % HACCP.", "ტრენინგის დაფა აჩვენებს, ვის რა აკლია. მიზანი: 100 % HACCP."),
        T("Review loss prevention alerts and do the control checks on time.", "Schwund-Alarme prüfen und Kontrollen fristgerecht durchführen.", "განიხილე დანაკარგის გაფრთხილებები და ჩაატარე შემოწმებები დროულად."),
      ],
    },
  ],
  quiz: [
    Q("m1", T("A cook has had diarrhoea since last night. What do you do?", "Ein Koch hat seit gestern Abend Durchfall. Was tust du?", "მზარეულს წუხელიდან ფაღარათი აქვს. რას აკეთებ?"),
      [T("He works with gloves", "Er arbeitet mit Handschuhen", "იმუშავებს ხელთათმანებით"), T("He must not work with food; send him home", "Er darf nicht mit Lebensmitteln arbeiten; nach Hause schicken", "საკვებთან მუშაობა არ შეიძლება; სახლში გავუშვებ")], [1]),
    Q("m2", T("Maximum working time per day in Germany?", "Maximale Arbeitszeit pro Tag in Deutschland?", "მაქსიმალური სამუშაო დრო დღეში გერმანიაში?"),
      [T("8 hours", "8 Stunden", "8 საათი"), T("10 hours", "10 Stunden", "10 საათი"), T("12 hours", "12 Stunden", "12 საათი")], [1]),
    Q("m3", T("What do you keep for the food inspector? (several)", "Was hältst du für die Lebensmittelkontrolle bereit? (mehrere)", "რას ინახავ სურსათის ინსპექტორისთვის? (რამდენიმე)"),
      [T("Training records", "Schulungsnachweise", "ტრენინგის ჩანაწერები"), T("IfSG certificates", "IfSG-Bescheinigungen", "IfSG ცნობები"), T("HACCP logs", "HACCP-Protokolle", "HACCP ჟურნალები"), T("Tip lists", "Trinkgeldlisten", "ჩაის ფულის სიები")], [0, 1, 2]),
  ],
};

// ===========================================================================
// HACCP basic course: everyone who works with food
// ===========================================================================

const HACCP_BASIC: CourseDef = {
  key: "haccp-basic",
  kind: "haccp",
  area: "hygiene",
  icon: "🧼",
  title: T("HACCP and food hygiene (basic course)", "HACCP und Lebensmittelhygiene (Grundschulung)", "HACCP და სურსათის ჰიგიენა (საბაზისო კურსი)"),
  summary: T("Mandatory for everyone, refreshed every six months: personal hygiene, temperatures, cross-contamination, cleaning and records", "Pflicht für alle, Auffrischung alle sechs Monate: Personalhygiene, Temperaturen, Kreuzkontamination, Reinigung und Dokumentation", "სავალდებულო ყველასთვის, განახლება ყოველ ექვს თვეში: პირადი ჰიგიენა, ტემპერატურა, ჯვარედინი დაბინძურება, დასუფთავება და ჩანაწერები"),
  profiles: [...FOOD_HANDLERS],
  mandatory: true,
  validityMonths: 6,
  dueDays: 3,
  passPercent: 80,
  enforcement: "block",
  minutes: 15,
  lessons: [
    {
      id: "what",
      title: T("What is HACCP?", "Was ist HACCP?", "რა არის HACCP?"),
      intro: T("HACCP (Hazard Analysis and Critical Control Points) is the system every food business uses to keep food safe. EU law (Regulation 852/2004) and Georgian law require it, and every employee who works with food must be trained.", "HACCP (Gefahrenanalyse und kritische Kontrollpunkte) ist das System, mit dem jeder Lebensmittelbetrieb Lebensmittel sicher hält. Das EU-Recht (VO 852/2004) und das georgische Recht schreiben es vor, und jede Person, die mit Lebensmitteln arbeitet, muss geschult sein.", "HACCP (საფრთხის ანალიზი და კრიტიკული საკონტროლო წერტილები) არის სისტემა, რომლითაც ყველა კვების ობიექტი საკვებს უსაფრთხოდ ინახავს. ევროკავშირის (რეგ. 852/2004) და საქართველოს კანონმდებლობა ამას მოითხოვს, და ყველა, ვინც საკვებთან მუშაობს, უნდა იყოს გადამზადებული."),
      points: [
        T("1. Find the hazards: biological (germs), chemical (cleaning agents), physical (glass, bones), allergens.", "1. Gefahren erkennen: biologisch (Keime), chemisch (Reinigungsmittel), physikalisch (Glas, Knochen), Allergene.", "1. საფრთხეების დადგენა: ბიოლოგიური (მიკრობები), ქიმიური (საწმენდი), ფიზიკური (მინა, ძვალი), ალერგენები."),
        T("2. Set critical control points (CCP), e.g. cooking, cooling, hot holding.", "2. Kritische Kontrollpunkte (CCP) festlegen, z. B. Garen, Abkühlen, Heißhalten.", "2. კრიტიკული საკონტროლო წერტილები (CCP), მაგ. მოხარშვა, გაცივება, ცხლად შენახვა."),
        T("3. Set limits, e.g. fridge max. 7 °C.", "3. Grenzwerte festlegen, z. B. Kühlschrank max. 7 °C.", "3. ზღვრები, მაგ. მაცივარი მაქს. 7 °C."),
        T("4. Monitor: measure and record.", "4. Überwachen: messen und dokumentieren.", "4. მონიტორინგი: გაზომვა და ჩაწერა."),
        T("5. Corrective action when a limit is missed.", "5. Korrekturmaßnahme, wenn ein Grenzwert nicht eingehalten wird.", "5. მაკორექტირებელი ქმედება, როცა ზღვარი დაირღვა."),
        T("6. Verify that the system works, 7. keep records.", "6. Prüfen, ob das System funktioniert, 7. dokumentieren.", "6. შემოწმება, რომ სისტემა მუშაობს, 7. ჩანაწერები."),
      ],
    },
    {
      id: "hygiene",
      title: T("Personal hygiene", "Personalhygiene", "პირადი ჰიგიენა"),
      points: [
        T("Wash hands for at least 30 seconds with soap and warm water, dry with paper towels.", "Hände mindestens 30 Sekunden mit Seife und warmem Wasser waschen, mit Papiertüchern trocknen.", "ხელები დაიბანე მინიმუმ 30 წამი საპნით და თბილი წყლით, გაიმშრალე ქაღალდის ხელსახოცით."),
        T("Always wash hands: at the start, after the toilet, after breaks and smoking, after raw meat, eggs or waste, after blowing your nose, after touching money or your phone.", "Immer Hände waschen: zu Beginn, nach der Toilette, nach Pausen und Rauchen, nach rohem Fleisch, Eiern oder Abfall, nach dem Naseputzen, nach Geld oder Handy.", "ყოველთვის დაიბანე ხელები: დასაწყისში, ტუალეტის შემდეგ, შესვენების და მოწევის შემდეგ, უმი ხორცის, კვერცხის ან ნაგვის შემდეგ, ცხვირის მოხოცვის შემდეგ, ფულის ან ტელეფონის შემდეგ."),
        T("Clean work clothes, hair covered in the kitchen, no rings, watches or bracelets.", "Saubere Arbeitskleidung, Haare in der Küche bedeckt, keine Ringe, Uhren oder Armbänder.", "სუფთა სამუშაო ტანსაცმელი, სამზარეულოში თმა დაფარული, არც ბეჭედი, საათი ან სამაჯური."),
        T("Cover wounds on hands with a blue waterproof plaster and a glove.", "Wunden an den Händen mit blauem, wasserdichtem Pflaster und Handschuh abdecken.", "ხელის ჭრილობა დაფარე ლურჯი წყალგაუმტარი პლასტირით და ხელთათმანით."),
        T("Diarrhoea, vomiting, fever, jaundice or infected wounds: tell the shift lead before starting and do not work with food.", "Durchfall, Erbrechen, Fieber, Gelbsucht oder infizierte Wunden: vor Arbeitsbeginn der Schichtleitung melden und nicht mit Lebensmitteln arbeiten.", "ფაღარათი, ღებინება, ცხელება, სიყვითლე ან ინფიცირებული ჭრილობა: სამუშაომდე უთხარი ხელმძღვანელს და საკვებთან არ იმუშაო."),
      ],
      tip: T("The team app reminds you to wash your hands during the shift. Confirm it when done.", "Die Team-App erinnert dich in der Schicht ans Händewaschen. Bestätige es, wenn erledigt.", "გუნდის აპი ცვლის დროს ხელების დაბანას შეგახსენებს. დაადასტურე, როცა დაიბან."),
    },
    {
      id: "temperatures",
      title: T("Temperatures", "Temperaturen", "ტემპერატურები"),
      intro: T("Germs multiply fastest between 5 °C and 60 °C (danger zone). Keep food cold or hot.", "Keime vermehren sich am schnellsten zwischen 5 °C und 60 °C (Gefahrenzone). Lebensmittel kalt oder heiß halten.", "მიკრობები ყველაზე სწრაფად მრავლდება 5 °C-სა და 60 °C-ს შორის (საშიში ზონა). საკვები შეინახე ცივად ან ცხლად."),
      points: [
        T("Chilled food: max. 7 °C; minced meat and fresh fish: max. 2 °C.", "Kühlware: max. 7 °C; Hackfleisch und frischer Fisch: max. 2 °C.", "გაცივებული საკვები: მაქს. 7 °C; ფარში და ახალი თევზი: მაქს. 2 °C."),
        T("Frozen food: −18 °C or colder.", "Tiefkühlware: −18 °C oder kälter.", "გაყინული: −18 °C ან ცივი."),
        T("Cooking: at least 72 °C in the core for 2 minutes (poultry, minced meat).", "Garen: mindestens 72 °C im Kern für 2 Minuten (Geflügel, Hackfleisch).", "მოხარშვა: ბირთვში მინიმუმ 72 °C 2 წუთის განმავლობაში (ფრინველი, ფარში)."),
        T("Hot holding: at least 65 °C, for a maximum of 3 hours.", "Heißhalten: mindestens 65 °C, höchstens 3 Stunden.", "ცხლად შენახვა: მინიმუმ 65 °C, მაქსიმუმ 3 საათი."),
        T("Cooling: cool cooked food quickly (to below 10 °C within 2 hours), then into the fridge.", "Abkühlen: gegarte Speisen schnell abkühlen (innerhalb von 2 Stunden unter 10 °C), dann in den Kühlschrank.", "გაცივება: მოხარშული სწრაფად გააცივე (2 საათში 10 °C-ზე ქვემოთ), მერე მაცივარში."),
        T("Thaw in the fridge, never at room temperature.", "Im Kühlschrank auftauen, nie bei Raumtemperatur.", "გაალღვე მაცივარში, არასდროს ოთახის ტემპერატურაზე."),
      ],
    },
    {
      id: "contamination",
      title: T("Cross-contamination and allergens", "Kreuzkontamination und Allergene", "ჯვარედინი დაბინძურება და ალერგენები"),
      dos: [
        T("Keep raw and ready-to-eat food apart: separate boards, knives and storage.", "Rohes und Verzehrfertiges trennen: eigene Bretter, Messer und Lagerplätze.", "უმი და მზა საკვები ცალ-ცალკე: ცალკე დაფები, დანები და შენახვა."),
        T("Change gloves after every raw product, and wash hands in between.", "Handschuhe nach jedem rohen Produkt wechseln, dazwischen Hände waschen.", "ხელთათმანი გამოცვალე ყოველი უმი პროდუქტის შემდეგ და შუაში დაიბანე ხელები."),
        T("Prepare allergy orders with clean tools and keep them covered.", "Allergie-Bestellungen mit sauberem Werkzeug zubereiten und abgedeckt halten.", "ალერგიის შეკვეთა მოამზადე სუფთა იარაღით და დაფარული შეინახე."),
      ],
      donts: [
        T("Do not taste with your finger or the cooking spoon.", "Nicht mit dem Finger oder dem Kochlöffel probieren.", "არ გასინჯო თითით ან მოსამზადებელი კოვზით."),
        T("Do not wash raw poultry: the splashes spread germs.", "Rohes Geflügel nicht abwaschen: Spritzer verteilen Keime.", "უმი ფრინველი არ გარეცხო: შხეფები მიკრობებს ავრცელებს."),
      ],
    },
    {
      id: "cleaning",
      title: T("Cleaning, pests and waste", "Reinigung, Schädlinge und Abfall", "დასუფთავება, მავნებლები და ნაგავი"),
      points: [
        T("Clean first, then disinfect: dirt stops the disinfectant from working. Keep to the contact time.", "Erst reinigen, dann desinfizieren: Schmutz verhindert die Wirkung. Einwirkzeit einhalten.", "ჯერ გაწმინდე, მერე გააუსნებოვნე: ჭუჭყი ხელს უშლის მოქმედებას. დაიცავი მოქმედების დრო."),
        T("Store cleaning agents only in labelled original containers, away from food.", "Reinigungsmittel nur in beschrifteten Originalbehältern und getrennt von Lebensmitteln lagern.", "საწმენდი საშუალებები მხოლოდ მარკირებულ ორიგინალ ტარაში, საკვებისგან მოშორებით."),
        T("Signs of pests (droppings, gnawed packs, insects): tell the shift lead at once.", "Anzeichen von Schädlingen (Kot, angefressene Packungen, Insekten): sofort der Schichtleitung melden.", "მავნებლების ნიშნები (ექსკრემენტები, დაღრღნილი შეფუთვა, მწერები): მაშინვე უთხარი ხელმძღვანელს."),
        T("Close waste bins and empty them regularly.", "Abfallbehälter geschlossen halten und regelmäßig leeren.", "ნაგვის ურნები დახურული და რეგულარულად დაცლილი."),
      ],
    },
    {
      id: "records",
      title: T("Records in Payrio", "Dokumentation in Payrio", "ჩანაწერები Payrio-ში"),
      points: [
        T("Enter temperatures in the HACCP checklists in the app; the limits are checked automatically.", "Temperaturen in den HACCP-Checklisten der App eintragen; Grenzwerte werden automatisch geprüft.", "ტემპერატურა შეიყვანე აპის HACCP ჩეკლისტებში; ზღვრები ავტომატურად მოწმდება."),
        T("A value outside the limit needs a corrective action, e.g. 'fridge set colder, measured again after 30 min'.", "Ein Wert außerhalb der Grenze braucht eine Korrekturmaßnahme, z. B. 'Kühlschrank kälter gestellt, nach 30 Min. erneut gemessen'.", "ზღვარს გარეთ მნიშვნელობას სჭირდება მაკორექტირებელი ქმედება, მაგ. 'მაცივარი დავაცივე, 30 წუთში ხელახლა გავზომე'."),
        T("Never enter a value you did not measure. Records are checked by the food inspector.", "Nie einen Wert eintragen, den du nicht gemessen hast. Die Lebensmittelkontrolle prüft die Aufzeichnungen.", "არასდროს ჩაწერო მნიშვნელობა, რომელიც არ გაგიზომავს. ჩანაწერებს ინსპექტორი ამოწმებს."),
      ],
      to: "/pos/tasks",
      tryIt: T("Open the checklists and look at a HACCP measurement.", "Öffne die Checklisten und sieh dir eine HACCP-Messung an.", "გახსენი ჩეკლისტები და ნახე HACCP გაზომვა."),
    },
  ],
  quiz: [
    Q("h1", T("How long do you wash your hands at least?", "Wie lange wäschst du dir mindestens die Hände?", "მინიმუმ რამდენ ხანს იბან ხელებს?"),
      [T("5 seconds", "5 Sekunden", "5 წამი"), T("30 seconds", "30 Sekunden", "30 წამი"), T("2 minutes", "2 Minuten", "2 წუთი")], [1]),
    Q("h2", T("When must you wash your hands? (several)", "Wann musst du Hände waschen? (mehrere)", "როდის უნდა დაიბანო ხელები? (რამდენიმე)"),
      [T("After the toilet", "Nach der Toilette", "ტუალეტის შემდეგ"), T("After handling raw meat", "Nach rohem Fleisch", "უმი ხორცის შემდეგ"), T("After the break", "Nach der Pause", "შესვენების შემდეგ"), T("Only at the end of the shift", "Nur zum Schichtende", "მხოლოდ ცვლის ბოლოს")], [0, 1, 2]),
    Q("h3", T("Which is the danger zone in which germs multiply fastest?", "In welchem Bereich vermehren sich Keime am schnellsten (Gefahrenzone)?", "რომელია საშიში ზონა, სადაც მიკრობები ყველაზე სწრაფად მრავლდება?"),
      [T("−18 to 0 °C", "−18 bis 0 °C", "−18-დან 0 °C-მდე"), T("5 to 60 °C", "5 bis 60 °C", "5-დან 60 °C-მდე"), T("65 to 100 °C", "65 bis 100 °C", "65-დან 100 °C-მდე")], [1]),
    Q("h4", T("The fridge shows 9 °C during the morning check. What is right?", "Der Kühlschrank zeigt bei der Morgenkontrolle 9 °C. Was ist richtig?", "დილის შემოწმებისას მაცივარი 9 °C-ს აჩვენებს. რა არის სწორი?"),
      [T("Enter 7 °C, it will cool down", "7 °C eintragen, wird schon kälter", "ჩავწერ 7 °C-ს, გაცივდება"), T("Enter 9 °C, take a corrective action and measure again", "9 °C eintragen, Korrekturmaßnahme ergreifen und erneut messen", "ჩავწერ 9 °C-ს, მივიღებ ზომას და ხელახლა გავზომავ")], [1],
      T("Records must be true; a deviation needs a corrective action.", "Aufzeichnungen müssen stimmen; eine Abweichung braucht eine Korrekturmaßnahme.", "ჩანაწერები სწორი უნდა იყოს; გადახრას სჭირდება მაკორექტირებელი ქმედება.")),
    Q("h5", T("What core temperature makes poultry safe?", "Welche Kerntemperatur macht Geflügel sicher?", "ბირთვის რა ტემპერატურა ხდის ფრინველს უსაფრთხოს?"),
      [T("55 °C", "55 °C", "55 °C"), T("65 °C", "65 °C", "65 °C"), T("72 °C for 2 minutes", "72 °C für 2 Minuten", "72 °C 2 წუთის განმავლობაში")], [2]),
    Q("h6", T("At what temperature do you keep soup hot on the pass?", "Bei welcher Temperatur hältst du Suppe an der Ausgabe heiß?", "რა ტემპერატურაზე ინახავ წვნიანს ცხლად გაცემაზე?"),
      [T("At least 65 °C", "Mindestens 65 °C", "მინიმუმ 65 °C"), T("About 40 °C", "Etwa 40 °C", "დაახლოებით 40 °C")], [0]),
    Q("h7", T("You have a small cut on your finger. How do you work with food?", "Du hast einen kleinen Schnitt am Finger. Wie arbeitest du mit Lebensmitteln?", "თითზე პატარა ჭრილობა გაქვს. როგორ მუშაობ საკვებთან?"),
      [T("Blue waterproof plaster plus glove", "Blaues, wasserdichtes Pflaster plus Handschuh", "ლურჯი წყალგაუმტარი პლასტირი და ხელთათმანი"), T("No need, it is small", "Nicht nötig, ist ja klein", "არ არის საჭირო, პატარაა")], [0]),
    Q("h8", T("How do you thaw frozen meat?", "Wie taust du gefrorenes Fleisch auf?", "როგორ ალღობ გაყინულ ხორცს?"),
      [T("On the counter overnight", "Über Nacht auf der Arbeitsfläche", "ღამით მაგიდაზე"), T("In the fridge", "Im Kühlschrank", "მაცივარში"), T("In warm water", "In warmem Wasser", "თბილ წყალში")], [1]),
    Q("h9", T("You vomited last night and feel better now. What do you do?", "Du hast dich gestern Nacht übergeben und fühlst dich jetzt besser. Was tust du?", "წუხელ გული აგერია და ახლა უკეთ ხარ. რას აკეთებ?"),
      [T("Start work as usual", "Ganz normal anfangen", "ჩვეულებრივად ვიწყებ"), T("Tell the shift lead before starting; no work with food until cleared", "Vor Arbeitsbeginn der Schichtleitung melden; keine Arbeit mit Lebensmitteln bis zur Klärung", "სამუშაომდე ვეუბნები ხელმძღვანელს; საკვებთან არ ვმუშაობ გარკვევამდე")], [1]),
    Q("h10", T("Clean first, then disinfect.", "Erst reinigen, dann desinfizieren.", "ჯერ გაწმენდა, მერე გაუსნებოვნება."), [YES, NO], [0]),
  ],
};

// ===========================================================================
// HACCP for kitchen and stock: CCPs in practice
// ===========================================================================

const HACCP_KITCHEN: CourseDef = {
  key: "haccp-kitchen",
  kind: "haccp",
  area: "kitchen",
  icon: "🌡️",
  title: T("HACCP in the kitchen and store room", "HACCP in Küche und Lager", "HACCP სამზარეულოსა და საწყობში"),
  summary: T("Critical control points, measuring, corrective actions and labelling", "Kritische Kontrollpunkte, Messen, Korrekturmaßnahmen und Kennzeichnung", "კრიტიკული საკონტროლო წერტილები, გაზომვა, მაკორექტირებელი ქმედებები და მარკირება"),
  profiles: ["kitchen", "stock", "manager"],
  mandatory: true,
  validityMonths: 6,
  dueDays: 14,
  passPercent: 80,
  enforcement: "warn",
  minutes: 12,
  lessons: [
    {
      id: "ccp",
      title: T("Our critical control points", "Unsere kritischen Kontrollpunkte", "ჩვენი კრიტიკული საკონტროლო წერტილები"),
      points: [
        T("Goods receiving: temperature and condition of every chilled or frozen delivery.", "Wareneingang: Temperatur und Zustand jeder Kühl- und TK-Lieferung.", "საქონლის მიღება: ყოველი გაცივებული ან გაყინული მიწოდების ტემპერატურა და მდგომარეობა."),
        T("Cold storage: fridges and freezers measured at least twice a day.", "Kühllagerung: Kühlschränke und Tiefkühler mindestens zweimal täglich messen.", "ცივი შენახვა: მაცივრები და საყინულეები დღეში მინიმუმ ორჯერ."),
        T("Cooking: core temperature with a probe thermometer for meat, poultry and egg dishes.", "Garen: Kerntemperatur mit Einstichthermometer bei Fleisch, Geflügel und Eierspeisen.", "მოხარშვა: ბირთვის ტემპერატურა ზონდ-თერმომეტრით ხორცზე, ფრინველზე და კვერცხის კერძებზე."),
        T("Cooling and reheating: fast cooling, reheat to at least 72 °C.", "Abkühlen und Regenerieren: schnell abkühlen, auf mindestens 72 °C erhitzen.", "გაცივება და გაცხელება: სწრაფად გაცივება, გაცხელება მინიმუმ 72 °C-მდე."),
        T("Hot holding at the pass: at least 65 °C.", "Heißhalten an der Ausgabe: mindestens 65 °C.", "ცხლად შენახვა გაცემაზე: მინიმუმ 65 °C."),
      ],
    },
    {
      id: "measure",
      title: T("Measuring correctly", "Richtig messen", "სწორად გაზომვა"),
      points: [
        T("Clean and disinfect the probe before and after every measurement.", "Thermometer vor und nach jeder Messung reinigen und desinfizieren.", "ზონდი გაასუფთავე და გაუსნებოვნე ყოველ გაზომვამდე და შემდეგ."),
        T("Measure in the thickest part, not touching bone or the pan.", "An der dicksten Stelle messen, ohne Knochen oder Pfanne zu berühren.", "გაზომე ყველაზე სქელ ნაწილში, ძვალს ან ტაფას არ შეეხო."),
        T("Check the thermometer monthly in ice water (0 °C) and boiling water (100 °C).", "Thermometer monatlich in Eiswasser (0 °C) und kochendem Wasser (100 °C) prüfen.", "თერმომეტრი შეამოწმე თვეში ერთხელ ყინულიან (0 °C) და მდუღარე (100 °C) წყალში."),
      ],
    },
    {
      id: "actions",
      title: T("Corrective actions", "Korrekturmaßnahmen", "მაკორექტირებელი ქმედებები"),
      points: [
        T("Fridge above 7 °C: check the door and the setting, move sensitive food, measure again after 30 minutes, call the technician if needed.", "Kühlschrank über 7 °C: Tür und Einstellung prüfen, empfindliche Ware umlagern, nach 30 Minuten erneut messen, ggf. Techniker rufen.", "მაცივარი 7 °C-ზე მეტი: შეამოწმე კარი და პარამეტრი, მგრძნობიარე საკვები გადაიტანე, 30 წუთში ხელახლა გაზომე, საჭიროებისას დაუძახე ტექნიკოსს."),
        T("Food in the danger zone for more than 2 hours: throw it away and book it as waste.", "Lebensmittel länger als 2 Stunden in der Gefahrenzone: entsorgen und als Abfall buchen.", "საკვები 2 საათზე მეტი საშიშ ზონაში: გადააგდე და გაატარე ნარჩენად."),
        T("Core temperature not reached: keep cooking and measure again.", "Kerntemperatur nicht erreicht: weitergaren und erneut messen.", "ბირთვის ტემპერატურა ვერ მიიღწია: გააგრძელე და ხელახლა გაზომე."),
        T("Write every corrective action in the app next to the value.", "Jede Korrekturmaßnahme in der App beim Messwert eintragen.", "ყოველი მაკორექტირებელი ქმედება ჩაწერე აპში მნიშვნელობის გვერდით."),
      ],
      tip: T("When in doubt, throw it out.", "Im Zweifel: weg damit.", "ეჭვის შემთხვევაში გადააგდე."),
    },
  ],
  quiz: [
    Q("hk1", T("To what temperature do you reheat a sauce?", "Auf welche Temperatur regenerierst du eine Soße?", "რა ტემპერატურამდე აცხელებ სოუსს?"),
      [T("At least 72 °C", "Mindestens 72 °C", "მინიმუმ 72 °C"), T("50 °C is enough", "50 °C reichen", "50 °C საკმარისია")], [0]),
    Q("hk2", T("Where do you measure the core temperature of a chicken breast?", "Wo misst du die Kerntemperatur einer Hähnchenbrust?", "სად ზომავ ქათმის მკერდის ბირთვის ტემპერატურას?"),
      [T("At the thinnest point", "An der dünnsten Stelle", "ყველაზე თხელ ადგილას"), T("At the thickest point", "An der dicksten Stelle", "ყველაზე სქელ ადგილას")], [1]),
    Q("hk3", T("A tray of cooked rice stood at room temperature for 3 hours. What now?", "Ein Blech gekochter Reis stand 3 Stunden bei Raumtemperatur. Was jetzt?", "მოხარშული ბრინჯი 3 საათი ოთახის ტემპერატურაზე იდგა. ახლა რა?"),
      [T("Put it in the fridge", "In den Kühlschrank stellen", "მაცივარში შევდებ"), T("Throw it away and book it as waste", "Entsorgen und als Abfall buchen", "გადავაგდებ და გავატარებ ნარჩენად")], [1]),
    Q("hk4", T("How do you check a probe thermometer?", "Wie prüfst du ein Einstichthermometer?", "როგორ ამოწმებ ზონდ-თერმომეტრს?"),
      [T("In ice water (0 °C) and boiling water (100 °C)", "In Eiswasser (0 °C) und kochendem Wasser (100 °C)", "ყინულიან (0 °C) და მდუღარე (100 °C) წყალში"), T("Not at all", "Gar nicht", "საერთოდ არა")], [0]),
    Q("hk5", T("What do you do when the fridge shows 10 °C? (several)", "Was tust du, wenn der Kühlschrank 10 °C zeigt? (mehrere)", "რას აკეთებ, როცა მაცივარი 10 °C-ს აჩვენებს? (რამდენიმე)"),
      [T("Check door and setting", "Tür und Einstellung prüfen", "ვამოწმებ კარს და პარამეტრს"), T("Measure again after 30 minutes", "Nach 30 Minuten erneut messen", "30 წუთში ხელახლა ვზომავ"), T("Record the corrective action", "Korrekturmaßnahme dokumentieren", "ვწერ მაკორექტირებელ ქმედებას"), T("Do nothing", "Nichts tun", "არაფერს")], [0, 1, 2]),
  ],
};

// ===========================================================================
// § 43 IfSG (Germany)
// ===========================================================================

const IFSG_43: CourseDef = {
  key: "ifsg-43",
  kind: "ifsg",
  area: "hygiene",
  icon: "⚕️",
  title: T("Instruction under § 43 Infection Protection Act", "Belehrung nach § 43 Infektionsschutzgesetz", "ინსტრუქტაჟი ინფექციებისგან დაცვის კანონის § 43-ის მიხედვით"),
  summary: T("Germany: employer instruction after the start of work and then every six months (the law requires at least every two years), confirmed with your signature", "Deutschland: Belehrung durch den Arbeitgeber nach Arbeitsbeginn und danach alle sechs Monate (gesetzlich mindestens alle zwei Jahre), mit deiner Unterschrift bestätigt", "გერმანია: დამსაქმებლის ინსტრუქტაჟი მუშაობის დაწყების შემდეგ და შემდეგ ყოველ ექვს თვეში (კანონით მინიმუმ ყოველ ორ წელიწადში), შენი ხელმოწერით"),
  profiles: [...FOOD_HANDLERS],
  countries: ["DE"],
  mandatory: true,
  validityMonths: 6,
  dueDays: 7,
  passPercent: 100,
  enforcement: "block",
  requiresSignature: true,
  minutes: 10,
  lessons: [
    {
      id: "who",
      title: T("Who needs it", "Für wen gilt das?", "ვის ეხება?"),
      points: [
        T("Everyone who prepares, handles or serves food, or cleans dishes and tools that touch food, in kitchens, bars and canteens.", "Alle, die Lebensmittel herstellen, behandeln oder in Verkehr bringen oder Geschirr und Geräte reinigen, die mit Lebensmitteln in Berührung kommen – in Küchen, Bars und Kantinen.", "ყველა, ვინც ამზადებს, ამუშავებს ან აწვდის საკვებს, ან რეცხავს ჭურჭელს და იარაღს, რომელიც საკვებს ეხება."),
        T("Before working with food for the first time, you need a certificate from the health authority (Gesundheitsamt) or a commissioned doctor. It must not be older than three months when you start.", "Vor der ersten Tätigkeit brauchst du eine Bescheinigung des Gesundheitsamts oder eines beauftragten Arztes. Sie darf bei Arbeitsbeginn nicht älter als drei Monate sein.", "საკვებთან პირველ მუშაობამდე გჭირდება ჯანდაცვის სამსახურის ან უფლებამოსილი ექიმის ცნობა. დაწყებისას სამ თვეზე ძველი არ უნდა იყოს."),
        T("Your employer instructs you after you start and then regularly (by law at least every two years; here every six months). This course is that instruction; your signature documents it.", "Dein Arbeitgeber belehrt dich nach Arbeitsbeginn und danach regelmäßig (gesetzlich mindestens alle zwei Jahre, bei uns alle sechs Monate). Dieser Kurs ist diese Belehrung; deine Unterschrift dokumentiert sie.", "დამსაქმებელი გაძლევს ინსტრუქტაჟს დაწყების შემდეგ და შემდეგ რეგულარულად (კანონით მინიმუმ ყოველ ორ წელიწადში, ჩვენთან ყოველ ექვს თვეში). ეს კურსი არის ეს ინსტრუქტაჟი; შენი ხელმოწერა ადასტურებს მას."),
        T("The certificate and the last instruction are kept at the workplace (in Payrio) and shown to the authorities on request.", "Bescheinigung und letzte Belehrung werden an der Arbeitsstätte aufbewahrt (in Payrio) und den Behörden auf Verlangen vorgelegt.", "ცნობა და ბოლო ინსტრუქტაჟი ინახება სამუშაო ადგილზე (Payrio-ში) და მოთხოვნისას ეჩვენება უწყებებს."),
      ],
    },
    {
      id: "bans",
      title: T("When you must not work with food", "Wann du nicht mit Lebensmitteln arbeiten darfst", "როდის არ შეიძლება საკვებთან მუშაობა"),
      intro: T("You must not work with food (§ 42 IfSG) if you have, or are suspected of having:", "Du darfst nicht mit Lebensmitteln arbeiten (§ 42 IfSG), wenn du folgende Krankheiten hast oder der Verdacht besteht:", "საკვებთან მუშაობა აკრძალულია (§ 42 IfSG), თუ გაქვს ან საეჭვოა:"),
      points: [
        T("Typhoid or paratyphoid fever, cholera, shigellosis (bacterial dysentery), salmonellosis.", "Typhus oder Paratyphus, Cholera, Shigellenruhr, Salmonellose.", "ტიფი ან პარატიფი, ქოლერა, შიგელოზი, სალმონელოზი."),
        T("Any other infectious gastroenteritis (e.g. norovirus).", "Eine andere infektiöse Magen-Darm-Erkrankung (z. B. Noroviren).", "სხვა ინფექციური კუჭ-ნაწლავის დაავადება (მაგ. ნოროვირუსი)."),
        T("Viral hepatitis A or E (inflammation of the liver).", "Virushepatitis A oder E (Leberentzündung).", "ვირუსული ჰეპატიტი A ან E."),
        T("Infected wounds or skin diseases where germs can get into food.", "Infizierte Wunden oder Hautkrankheiten, bei denen Keime in Lebensmittel gelangen können.", "ინფიცირებული ჭრილობა ან კანის დაავადება, საიდანაც მიკრობები საკვებში შეიძლება მოხვდეს."),
        T("Also if a lab test shows you excrete shigella, salmonella, EHEC or cholera germs, even without symptoms.", "Auch wenn ein Laborbefund zeigt, dass du Shigellen, Salmonellen, EHEC oder Choleravibrionen ausscheidest, selbst ohne Beschwerden.", "ასევე, თუ ანალიზი აჩვენებს, რომ გამოყოფ შიგელას, სალმონელას, EHEC-ს ან ქოლერას, თუნდაც სიმპტომების გარეშე."),
      ],
    },
    {
      id: "symptoms",
      title: T("Symptoms you must report", "Anzeichen, die du melden musst", "სიმპტომები, რომლებიც უნდა შეატყობინო"),
      points: [
        T("Diarrhoea (three or more watery stools a day), possibly with nausea, vomiting and fever.", "Durchfall (mindestens drei wässrige Stühle am Tag), ggf. mit Übelkeit, Erbrechen und Fieber.", "ფაღარათი (დღეში სამი ან მეტი წყლიანი), შესაძლოა გულისრევით, ღებინებით და ცხელებით."),
        T("High fever with severe headache, stomach ache or joint pain, and constipation (signs of typhoid).", "Hohes Fieber mit schweren Kopf-, Bauch- oder Gelenkschmerzen und Verstopfung (Hinweis auf Typhus).", "მაღალი ცხელება ძლიერი თავის, მუცლის ან სახსრების ტკივილით და შეკრულობით (ტიფის ნიშანი)."),
        T("Yellowing of the skin and the whites of the eyes, with weakness and loss of appetite (hepatitis).", "Gelbfärbung der Haut und des Augenweißes mit Schwäche und Appetitlosigkeit (Hepatitis).", "კანისა და თვალის თეთრის გაყვითლება სისუსტით და მადის დაკარგვით (ჰეპატიტი)."),
        T("Wounds or open skin on hands, arms, neck or face that are red, swollen, wet or covered with pus.", "Wunden oder offene Hautstellen an Händen, Armen, Hals oder Gesicht, die gerötet, geschwollen, nässend oder eitrig sind.", "ჭრილობა ან ღია კანი ხელებზე, მკლავებზე, კისერზე ან სახეზე, რომელიც წითელი, შეშუპებული, სველი ან ჩირქიანია."),
      ],
      dos: [
        T("Tell your shift lead immediately, before work, and see a doctor (§ 43 (2) IfSG).", "Sofort, vor Arbeitsbeginn, der Schichtleitung Bescheid geben und zum Arzt gehen (§ 43 Abs. 2 IfSG).", "მაშინვე, სამუშაომდე, უთხარი ცვლის ხელმძღვანელს და მიდი ექიმთან (§ 43 (2) IfSG)."),
        T("Tell the doctor that you work with food.", "Dem Arzt sagen, dass du mit Lebensmitteln arbeitest.", "ექიმს უთხარი, რომ საკვებთან მუშაობ."),
      ],
      donts: [T("Do not come to work with these symptoms 'because the team needs you'.", "Nicht mit diesen Anzeichen zur Arbeit kommen, 'weil das Team dich braucht'.", "ამ სიმპტომებით სამსახურში არ მოხვიდე 'რადგან გუნდს სჭირდები'.")],
    },
    {
      id: "prevent",
      title: T("Protecting guests every day", "Gäste jeden Tag schützen", "სტუმრების დაცვა ყოველდღე"),
      points: [
        T("Wash hands thoroughly, especially after the toilet and before starting work.", "Gründlich Hände waschen, vor allem nach der Toilette und vor Arbeitsbeginn.", "ხელები საფუძვლიანად დაიბანე, განსაკუთრებით ტუალეტის შემდეგ და მუშაობის დაწყებამდე."),
        T("Remove jewellery and watches, wear clean work clothes.", "Schmuck und Uhren ablegen, saubere Arbeitskleidung tragen.", "მოიხსენი სამკაულები და საათი, ატარე სუფთა სამუშაო ტანსაცმელი."),
        T("Do not cough or sneeze onto food; cover small wounds with a waterproof plaster.", "Nicht auf Lebensmittel husten oder niesen; kleine Wunden wasserdicht abdecken.", "საკვებზე არ დაახველო და არ დააცემინო; პატარა ჭრილობები წყალგაუმტარად დაფარე."),
        T("A family member at home has a gastrointestinal infection? Ask the doctor or the health authority before working.", "Jemand in deinem Haushalt hat eine Magen-Darm-Infektion? Vor der Arbeit Arzt oder Gesundheitsamt fragen.", "ოჯახის წევრს კუჭ-ნაწლავის ინფექცია აქვს? სამუშაომდე იკითხე ექიმთან ან ჯანდაცვის სამსახურში."),
      ],
    },
  ],
  quiz: [
    Q("i1", T("You have watery diarrhoea several times this morning. What do you do?", "Du hast heute Morgen mehrmals wässrigen Durchfall. Was tust du?", "დღეს დილით რამდენჯერმე წყლიანი ფაღარათი გქონდა. რას აკეთებ?"),
      [T("Go to work and wash hands more often", "Zur Arbeit gehen und öfter Hände waschen", "სამსახურში მივალ და ხშირად დავიბან ხელებს"), T("Tell the shift lead before work, do not work with food, see a doctor", "Vor Arbeitsbeginn Schichtleitung informieren, nicht mit Lebensmitteln arbeiten, zum Arzt", "სამუშაომდე ვეუბნები ხელმძღვანელს, საკვებთან არ ვმუშაობ, მივდივარ ექიმთან")], [1]),
    Q("i2", T("How old may the health authority certificate be at the start of work?", "Wie alt darf die Bescheinigung des Gesundheitsamts bei Arbeitsbeginn höchstens sein?", "რამდენად ძველი შეიძლება იყოს ჯანდაცვის ცნობა მუშაობის დაწყებისას?"),
      [T("3 months", "3 Monate", "3 თვე"), T("1 year", "1 Jahr", "1 წელი"), T("Any age", "Egal", "არ აქვს მნიშვნელობა")], [0]),
    Q("i3", T("How often does the employer have to repeat the instruction?", "Wie oft muss der Arbeitgeber die Belehrung wiederholen?", "რამდენად ხშირად უნდა გაიმეოროს დამსაქმებელმა ინსტრუქტაჟი?"),
      [T("Never", "Nie", "არასდროს"), T("Every two years", "Alle zwei Jahre", "ყოველ ორ წელიწადში"), T("Every ten years", "Alle zehn Jahre", "ყოველ ათ წელიწადში")], [1]),
    Q("i4", T("Which illnesses ban you from working with food? (several)", "Welche Erkrankungen verbieten die Arbeit mit Lebensmitteln? (mehrere)", "რომელი დაავადებები კრძალავს საკვებთან მუშაობას? (რამდენიმე)"),
      [T("Salmonellosis", "Salmonellose", "სალმონელოზი"), T("Norovirus gastroenteritis", "Norovirus-Magen-Darm-Infektion", "ნოროვირუსის ინფექცია"), T("Hepatitis A", "Hepatitis A", "ჰეპატიტი A"), T("Hay fever", "Heuschnupfen", "თივის ცხელება")], [0, 1, 2]),
    Q("i5", T("Yellow skin and eyes, tired, no appetite. What could it be and what do you do?", "Gelbe Haut und Augen, müde, kein Appetit. Was könnte es sein und was tust du?", "ყვითელი კანი და თვალები, დაღლილობა, მადის არქონა. რა შეიძლება იყოს და რას აკეთებ?"),
      [T("Hepatitis: report it and see a doctor", "Hepatitis: melden und zum Arzt", "ჰეპატიტი: ვატყობინებ და მივდივარ ექიმთან"), T("Just tired, keep working", "Nur müde, weiterarbeiten", "უბრალოდ დაღლილი ვარ, ვაგრძელებ")], [0]),
    Q("i6", T("A wound on your hand is red, swollen and has pus. May you prepare salads?", "Eine Wunde an der Hand ist gerötet, geschwollen und eitrig. Darfst du Salate zubereiten?", "ხელზე ჭრილობა წითელია, შეშუპებული და ჩირქიანი. შეგიძლია სალათის მომზადება?"),
      [T("Yes, with a glove", "Ja, mit Handschuh", "კი, ხელთათმანით"), T("No, report it first", "Nein, erst melden", "არა, ჯერ ვატყობინებ")], [1]),
  ],
};

/** The health authority certificate (first instruction) is a document the manager records. */
const IFSG_CERTIFICATE: CourseDef = {
  key: "ifsg-certificate",
  kind: "document",
  area: "hygiene",
  icon: "📄",
  title: T("Health authority certificate (§ 43 IfSG)", "Bescheinigung Gesundheitsamt (§ 43 IfSG)", "ჯანდაცვის სამსახურის ცნობა (§ 43 IfSG)"),
  summary: T("Germany: first instruction by the health authority before working with food. Recorded by a manager with a photo of the certificate.", "Deutschland: Erstbelehrung durch das Gesundheitsamt vor der ersten Tätigkeit mit Lebensmitteln. Wird von der Leitung mit Foto der Bescheinigung erfasst.", "გერმანია: პირველი ინსტრუქტაჟი ჯანდაცვის სამსახურში საკვებთან მუშაობამდე. მენეჯერი აფიქსირებს ცნობის ფოტოთი."),
  profiles: [...FOOD_HANDLERS],
  countries: ["DE"],
  mandatory: true,
  validityMonths: null,
  // existing staff get two weeks to hand in the certificate; new staff need it before the first shift
  dueDays: 14,
  passPercent: 100,
  enforcement: "block",
  minutes: 0,
  lessons: [],
  quiz: [],
};

// ===========================================================================
// Interactive app tutorials per role
// ===========================================================================

const step = (id: string, to: string, title: LText, text: LText, tryIt: LText) => ({ id, to, title, intro: text, tryIt });

const APP_TEAM: CourseDef = {
  key: "app-team",
  kind: "tutorial",
  area: "app",
  icon: "📱",
  title: T("Tutorial: the team app", "Tutorial: die Team-App", "გაკვეთილი: გუნდის აპი"),
  summary: T("Check in, checklists, hygiene reminders, shifts, swaps and leave", "Einchecken, Checklisten, Hygiene-Erinnerungen, Schichten, Tausch und Urlaub", "შესვლა, ჩეკლისტები, ჰიგიენის შეხსენებები, ცვლები, გაცვლა და შვებულება"),
  profiles: ["*"],
  mandatory: false,
  validityMonths: null,
  dueDays: 14,
  passPercent: 0,
  enforcement: "none",
  minutes: 5,
  lessons: [
    step("checkin", "/team", T("Check in and out", "Ein- und auschecken", "შესვლა და გასვლა"),
      T("Start every shift with 'Check in'. Check-in checklists open automatically; check-out may require the handover checklist.", "Starte jede Schicht mit 'Einchecken'. Check-in-Checklisten öffnen sich automatisch; zum Auschecken kann die Übergabe-Checkliste nötig sein.", "ყოველი ცვლა დაიწყე 'შესვლით'. ჩეკლისტები ავტომატურად იხსნება; გასვლისას შეიძლება გადაცემის ჩეკლისტი დაგჭირდეს."),
      T("Find the big check-in button on the 'Today' tab.", "Finde den großen Einchecken-Knopf im Tab 'Heute'.", "იპოვე დიდი შესვლის ღილაკი ჩანართში 'დღეს'.")),
    step("tasks", "/pos/tasks", T("Checklists", "Checklisten", "ჩეკლისტები"),
      T("Opening, closing, cleaning and HACCP measurements. Tick off each item; values outside the limits ask for a corrective action.", "Öffnen, Schließen, Reinigung und HACCP-Messungen. Jeden Punkt abhaken; Werte außerhalb der Grenzen verlangen eine Korrekturmaßnahme.", "გახსნა, დახურვა, დასუფთავება და HACCP გაზომვები. მონიშნე ყოველი პუნქტი; ზღვარს გარეთ მნიშვნელობა მოითხოვს მაკორექტირებელ ქმედებას."),
      T("Open a checklist and see which items need a photo or a value.", "Öffne eine Checkliste und sieh nach, welche Punkte ein Foto oder einen Wert brauchen.", "გახსენი ჩეკლისტი და ნახე, რომელ პუნქტს სჭირდება ფოტო ან მნიშვნელობა.")),
    step("shifts", "/team", T("Shifts, swaps and leave", "Schichten, Tausch und Urlaub", "ცვლები, გაცვლა და შვებულება"),
      T("Under 'Shifts' you see your plan and open shifts. Offer a shift for swapping, or request leave under 'Requests'.", "Unter 'Schichten' siehst du deinen Plan und offene Schichten. Biete eine Schicht zum Tausch an oder beantrage Urlaub unter 'Anträge'.", "'ცვლებში' ხედავ შენს გეგმას და ღია ცვლებს. შესთავაზე ცვლა გასაცვლელად ან მოითხოვე შვებულება 'მოთხოვნებში'."),
      T("Open the 'Shifts' tab.", "Öffne den Tab 'Schichten'.", "გახსენი ჩანართი 'ცვლები'.")),
    step("learn", "/learn", T("Training", "Schulungen", "ტრენინგები"),
      T("Your courses with due dates and certificates are under 'Learn'. Mandatory courses are marked; HACCP must be valid to work.", "Deine Kurse mit Fristen und Zertifikaten findest du unter 'Lernen'. Pflichtkurse sind markiert; HACCP muss gültig sein, um zu arbeiten.", "შენი კურსები ვადებით და სერტიფიკატებით 'სწავლაშია'. სავალდებულო კურსები მონიშნულია; სამუშაოდ HACCP უნდა იყოს მოქმედი."),
      T("Look at which courses are due for you.", "Sieh nach, welche Kurse für dich fällig sind.", "ნახე, რომელი კურსებია შენთვის ვადიანი.")),
  ],
  quiz: [],
};

const APP_SERVER: CourseDef = {
  key: "app-server",
  kind: "tutorial",
  area: "app",
  icon: "🪑",
  title: T("Tutorial: service on the POS", "Tutorial: Service an der Kasse", "გაკვეთილი: მომსახურება სალაროზე"),
  summary: T("Floor plan, ordering, sending to the kitchen, splitting and paying, reservations", "Tischplan, Bestellen, an die Küche senden, Teilen und Bezahlen, Reservierungen", "მაგიდების გეგმა, შეკვეთა, სამზარეულოში გაგზავნა, გაყოფა და გადახდა, ჯავშნები"),
  profiles: ["server", "manager"],
  mandatory: false,
  validityMonths: null,
  dueDays: 7,
  passPercent: 0,
  enforcement: "none",
  minutes: 6,
  lessons: [
    step("floor", "/pos", T("Floor plan", "Tischplan", "მაგიდების გეგმა"),
      T("Free tables are grey, occupied ones coloured with the time since the last order. Tap a table to open its order.", "Freie Tische sind grau, belegte farbig mit der Zeit seit der letzten Bestellung. Tippe einen Tisch an, um die Bestellung zu öffnen.", "თავისუფალი მაგიდები ნაცრისფერია, დაკავებული ფერადი ბოლო შეკვეთიდან დროით. შეეხე მაგიდას შეკვეთის გასახსნელად."),
      T("Use a register in training mode and open a table.", "Nutze eine Kasse im Trainingsmodus und öffne einen Tisch.", "გამოიყენე სალარო სავარჯიშო რეჟიმში და გახსენი მაგიდა.")),
    step("order", "/pos", T("Order and send", "Bestellen und senden", "შეკვეთა და გაგზავნა"),
      T("Add items, modifiers and notes (allergies!). Use courses for starters and mains. 'Send' prints or shows the ticket in the kitchen and bar.", "Artikel, Optionen und Hinweise (Allergien!) hinzufügen. Gänge für Vor- und Hauptspeise nutzen. 'Senden' druckt oder zeigt den Bon in Küche und Bar.", "დაამატე პროდუქტები, ვარიანტები და შენიშვნები (ალერგია!). გამოიყენე კურსები. 'გაგზავნა' ბეჭდავს ან აჩვენებს ბილეთს სამზარეულოში და ბარში."),
      T("Add an item with a note and send it.", "Füge einen Artikel mit Hinweis hinzu und sende ihn.", "დაამატე პროდუქტი შენიშვნით და გააგზავნე.")),
    step("pay", "/pos/orders", T("Split and pay", "Teilen und bezahlen", "გაყოფა და გადახდა"),
      T("Split by item or equally, take cash or card, enter the tip. Every payment creates a receipt.", "Nach Artikeln oder gleichmäßig teilen, bar oder mit Karte kassieren, Trinkgeld erfassen. Jede Zahlung erzeugt einen Beleg.", "გაყავი პროდუქტებით ან თანაბრად, მიიღე ნაღდი ან ბარათი, შეიყვანე ჩაი. ყოველი გადახდა ქმნის ქვითარს."),
      T("Open the open orders.", "Öffne die offenen Bestellungen.", "გახსენი ღია შეკვეთები.")),
    step("res", "/reservations", T("Reservations", "Reservierungen", "ჯავშნები"),
      T("Today's bookings with notes and allergies. Seat guests from here or add walk-ins.", "Heutige Buchungen mit Hinweisen und Allergien. Gäste von hier platzieren oder Laufkundschaft eintragen.", "დღევანდელი ჯავშნები შენიშვნებით და ალერგიებით. დასვი სტუმრები აქედან ან დაამატე ჯავშნის გარეშე მოსულები."),
      T("Look at today's reservations.", "Sieh dir die heutigen Reservierungen an.", "ნახე დღევანდელი ჯავშნები.")),
  ],
  quiz: [],
};

const APP_BAR: CourseDef = {
  key: "app-bar",
  kind: "tutorial",
  area: "app",
  icon: "⚡",
  title: T("Tutorial: the bar till", "Tutorial: die Bar-Kasse", "გაკვეთილი: ბარის სალარო"),
  summary: T("Quick sale, tabs, the bar display and cash", "Schnellverkauf, Tabs, Bar-Display und Kasse", "სწრაფი გაყიდვა, ანგარიშები, ბარის ეკრანი და სალარო"),
  profiles: ["bartender"],
  mandatory: false,
  validityMonths: null,
  dueDays: 7,
  passPercent: 0,
  enforcement: "none",
  minutes: 5,
  lessons: [
    step("quick", "/pos/quick", T("Quick sale", "Schnellverkauf", "სწრაფი გაყიდვა"),
      T("Drinks to go and pay at once. Age-restricted items ask for an age check.", "Getränke zum Mitnehmen, sofort bezahlen. Altersbeschränkte Artikel fragen nach dem Alter.", "სასმელი წასაღებად, დაუყოვნებლივი გადახდა. ასაკობრივი პროდუქტები ასაკს გეკითხება."),
      T("Open the quick sale.", "Öffne den Schnellverkauf.", "გახსენი სწრაფი გაყიდვა.")),
    step("tabs", "/pos", T("Tables and tabs", "Tische und Tabs", "მაგიდები და ანგარიშები"),
      T("Open a tab with the guest's name and an optional limit; the card can be pre-authorised.", "Tab mit Gastname und optionalem Limit öffnen; die Karte kann vorautorisiert werden.", "გახსენი ანგარიში სტუმრის სახელით და ლიმიტით; ბარათი შეიძლება წინასწარ ავტორიზდეს."),
      T("Look at the open tabs.", "Sieh dir die offenen Tabs an.", "ნახე ღია ანგარიშები.")),
    step("kds", "/kds", T("Bar display", "Bar-Display", "ბარის ეკრანი"),
      T("Drink orders from the service appear here. Tap 'Done' when the drinks are ready.", "Getränkebestellungen aus dem Service erscheinen hier. Tippe 'Fertig', wenn die Getränke bereit sind.", "მომსახურების სასმელის შეკვეთები აქ ჩნდება. შეეხე 'მზადაა', როცა სასმელი მზადაა."),
      T("Open the bar display.", "Öffne das Bar-Display.", "გახსენი ბარის ეკრანი.")),
    step("cash", "/pos/more", T("Cash and drawer", "Kasse und Schublade", "სალარო და უჯრა"),
      T("Cash in/out, no-sale with a reason and the blind cash count at the end of the shift.", "Einlage/Entnahme, Schublade öffnen mit Grund und blinde Kassenzählung zum Schichtende.", "შეტანა/გატანა, უჯრის გახსნა მიზეზით და ბრმა დათვლა ცვლის ბოლოს."),
      T("Open 'Register & cash'.", "Öffne 'Kasse & Bargeld'.", "გახსენი 'სალარო და ნაღდი'.")),
  ],
  quiz: [],
};

const APP_KITCHEN: CourseDef = {
  key: "app-kitchen",
  kind: "tutorial",
  area: "app",
  icon: "📺",
  title: T("Tutorial: kitchen display and prep", "Tutorial: Küchendisplay und Vorbereitung", "გაკვეთილი: სამზარეულოს ეკრანი და მომზადება"),
  summary: T("Tickets, prep list, HACCP checklists and goods receiving", "Bons, Vorbereitungsliste, HACCP-Checklisten und Wareneingang", "ბილეთები, მოსამზადებელი სია, HACCP ჩეკლისტები და საქონლის მიღება"),
  profiles: ["kitchen"],
  mandatory: false,
  validityMonths: null,
  dueDays: 7,
  passPercent: 0,
  enforcement: "none",
  minutes: 5,
  lessons: [
    step("kds", "/kds", T("Kitchen display", "Küchendisplay", "სამზარეულოს ეკრანი"),
      T("New tickets appear on the left; the colour shows the waiting time. Allergy notes are highlighted. Tap 'Ready' when the dish is on the pass.", "Neue Bons erscheinen links; die Farbe zeigt die Wartezeit. Allergie-Hinweise sind hervorgehoben. Tippe 'Fertig', wenn das Gericht am Pass steht.", "ახალი ბილეთები მარცხნივ ჩნდება; ფერი ლოდინის დროს აჩვენებს. ალერგიის შენიშვნები გამოყოფილია. შეეხე 'მზადაა', როცა კერძი გაცემაზეა."),
      T("Open the kitchen display.", "Öffne das Küchendisplay.", "გახსენი სამზარეულოს ეკრანი.")),
    step("prep", "/prep", T("Prep list", "Vorbereitungsliste", "მოსამზადებელი სია"),
      T("What to prepare today, from the forecast and the recipes.", "Was heute vorzubereiten ist, aus Prognose und Rezepten.", "რა უნდა მომზადდეს დღეს, პროგნოზისა და რეცეპტების მიხედვით."),
      T("Open the prep list.", "Öffne die Vorbereitungsliste.", "გახსენი მოსამზადებელი სია.")),
    step("haccp", "/pos/tasks", T("HACCP checklists", "HACCP-Checklisten", "HACCP ჩეკლისტები"),
      T("Fridge temperatures and core temperatures go into the checklist. Outside the limit you must add a corrective action.", "Kühlschrank- und Kerntemperaturen kommen in die Checkliste. Außerhalb der Grenze musst du eine Korrekturmaßnahme eintragen.", "მაცივრის და ბირთვის ტემპერატურა ჩეკლისტში შეიყვანე. ზღვარს გარეთ საჭიროა მაკორექტირებელი ქმედება."),
      T("Open the checklists.", "Öffne die Checklisten.", "გახსენი ჩეკლისტები.")),
    step("receiving", "/admin/receiving", T("Goods receiving", "Wareneingang", "საქონლის მიღება"),
      T("Scan the delivery, count, measure the temperature, take photos of damage and sign.", "Lieferung scannen, zählen, Temperatur messen, Schäden fotografieren und unterschreiben.", "დაასკანერე მიწოდება, დათვალე, გაზომე ტემპერატურა, გადაუღე დაზიანებას და მოაწერე ხელი."),
      T("Open goods receiving.", "Öffne den Wareneingang.", "გახსენი საქონლის მიღება.")),
  ],
  quiz: [],
};

const APP_CASHIER: CourseDef = {
  key: "app-cashier",
  kind: "tutorial",
  area: "app",
  icon: "🛒",
  title: T("Tutorial: selling in the shop", "Tutorial: Verkaufen im Laden", "გაკვეთილი: გაყიდვა მაღაზიაში"),
  summary: T("Scanning, payment, returns, customers and the daily closing", "Scannen, Bezahlen, Rückgaben, Kunden und Tagesabschluss", "სკანირება, გადახდა, დაბრუნება, მომხმარებლები და დღის დახურვა"),
  profiles: ["cashier"],
  mandatory: false,
  validityMonths: null,
  dueDays: 7,
  passPercent: 0,
  enforcement: "none",
  minutes: 5,
  lessons: [
    step("sell", "/pos", T("Sell", "Verkaufen", "გაყიდვა"),
      T("Scan or search items, then pay by cash or card. Gift cards and customer prices are applied automatically.", "Artikel scannen oder suchen, dann bar oder mit Karte bezahlen. Gutscheine und Kundenpreise werden automatisch berücksichtigt.", "დაასკანერე ან მოძებნე პროდუქტი, შემდეგ გადაიხადე ნაღდით ან ბარათით. სასაჩუქრე ბარათები და ფასები ავტომატურად."),
      T("Open the sales screen in training mode.", "Öffne den Verkaufsbildschirm im Trainingsmodus.", "გახსენი გაყიდვის ეკრანი სავარჯიშო რეჟიმში.")),
    step("returns", "/pos/orders", T("Returns", "Rückgaben", "დაბრუნება"),
      T("Find the order, choose the items and refund to the original payment method.", "Bestellung suchen, Artikel wählen und auf das ursprüngliche Zahlungsmittel erstatten.", "მოძებნე შეკვეთა, აირჩიე პროდუქტები და დააბრუნე თანხა იმავე საშუალებით."),
      T("Open orders & returns.", "Öffne Bestellungen & Rückgaben.", "გახსენი შეკვეთები და დაბრუნება.")),
    step("customers", "/admin/customers", T("Customers", "Kunden", "მომხმარებლები"),
      T("Look up customers for loyalty points, invoices and special orders.", "Kunden für Treuepunkte, Rechnungen und Sonderbestellungen suchen.", "მოძებნე მომხმარებლები ქულებისთვის, ინვოისებისთვის და სპეციალური შეკვეთებისთვის."),
      T("Open the customers.", "Öffne die Kunden.", "გახსენი მომხმარებლები.")),
    step("cash", "/pos/more", T("Cash and closing", "Kasse und Abschluss", "სალარო და დახურვა"),
      T("Cash in/out, blind cash count, X report during the day and Z report at closing.", "Einlage/Entnahme, blinde Kassenzählung, X-Bericht tagsüber und Z-Bericht zum Abschluss.", "შეტანა/გატანა, ბრმა დათვლა, X ანგარიში დღის განმავლობაში და Z ანგარიში დახურვისას."),
      T("Open 'Register & cash'.", "Öffne 'Kasse & Bargeld'.", "გახსენი 'სალარო და ნაღდი'.")),
  ],
  quiz: [],
};

const APP_STOCK: CourseDef = {
  key: "app-stock",
  kind: "tutorial",
  area: "app",
  icon: "📥",
  title: T("Tutorial: stock and purchasing", "Tutorial: Lager und Einkauf", "გაკვეთილი: საწყობი და შესყიდვა"),
  summary: T("Goods receiving, stock, counts, reorders and supplier claims", "Wareneingang, Bestand, Inventur, Nachbestellung und Reklamationen", "საქონლის მიღება, მარაგი, ინვენტარიზაცია, ხელახალი შეკვეთა და პრეტენზიები"),
  profiles: ["stock"],
  mandatory: false,
  validityMonths: null,
  dueDays: 7,
  passPercent: 0,
  enforcement: "none",
  minutes: 6,
  lessons: [
    step("receiving", "/admin/receiving", T("Goods receiving", "Wareneingang", "საქონლის მიღება"),
      T("Check the delivery against the purchase order, measure temperatures, note best-before dates and sign. Differences become claims.", "Lieferung gegen die Bestellung prüfen, Temperaturen messen, MHD erfassen und unterschreiben. Abweichungen werden zu Reklamationen.", "შეამოწმე მიწოდება შეკვეთასთან, გაზომე ტემპერატურა, ჩაწერე ვარგისიანობა და მოაწერე ხელი. სხვაობები ხდება პრეტენზია."),
      T("Open goods receiving.", "Öffne den Wareneingang.", "გახსენი საქონლის მიღება.")),
    step("stock", "/admin/stock", T("Stock levels", "Bestände", "მარაგები"),
      T("Levels per location, low stock and movements with reasons.", "Bestände je Standort, Mindestbestand und Bewegungen mit Grund.", "მარაგი ლოკაციის მიხედვით, მინიმალური მარაგი და მოძრაობები მიზეზით."),
      T("Open the stock list and filter low stock.", "Öffne die Bestandsliste und filtere den Mindestbestand.", "გახსენი მარაგის სია და გაფილტრე მცირე მარაგი.")),
    step("counts", "/admin/stock-counts", T("Stock counts", "Inventuren", "ინვენტარიზაცია"),
      T("Count with the phone; the variance is calculated after you finish.", "Mit dem Handy zählen; die Differenz wird nach dem Abschluss berechnet.", "დათვალე ტელეფონით; სხვაობა გამოითვლება დასრულების შემდეგ."),
      T("Open the stock counts.", "Öffne die Inventuren.", "გახსენი ინვენტარიზაცია.")),
    step("reorder", "/admin/reorder", T("Automatic reorder", "Automatische Nachbestellung", "ავტომატური შეკვეთა"),
      T("Suggestions from sales, forecast and shelf life. Check and send them as purchase orders.", "Vorschläge aus Verkäufen, Prognose und Haltbarkeit. Prüfen und als Bestellung senden.", "შეთავაზებები გაყიდვებიდან, პროგნოზიდან და ვარგისიანობიდან. შეამოწმე და გააგზავნე შეკვეთად."),
      T("Open the reorder suggestions.", "Öffne die Nachbestellvorschläge.", "გახსენი შეკვეთის შეთავაზებები.")),
  ],
  quiz: [],
};

const APP_MANAGER: CourseDef = {
  key: "app-manager",
  kind: "tutorial",
  area: "app",
  icon: "🧭",
  title: T("Tutorial: running the shift", "Tutorial: die Schicht führen", "გაკვეთილი: ცვლის მართვა"),
  summary: T("Home screen, staff planner, approvals, training dashboard, loss prevention and checks", "Startseite, Dienstplaner, Freigaben, Schulungs-Dashboard, Schwundkontrolle und Kontrollen", "მთავარი ეკრანი, გრაფიკი, დამტკიცებები, ტრენინგის დაფა, დანაკარგის კონტროლი და შემოწმებები"),
  profiles: ["manager", "owner"],
  mandatory: false,
  validityMonths: null,
  dueDays: 14,
  passPercent: 0,
  enforcement: "none",
  minutes: 7,
  lessons: [
    step("home", "/home", T("Home screen", "Startseite", "მთავარი ეკრანი"),
      T("Today's numbers, your shift and the most important tasks of your role.", "Die Zahlen von heute, deine Schicht und die wichtigsten Aufgaben deiner Rolle.", "დღევანდელი ციფრები, შენი ცვლა და შენი როლის მთავარი ამოცანები."),
      T("Look at the tiles on your home screen.", "Sieh dir die Kacheln auf deiner Startseite an.", "ნახე ფილები მთავარ ეკრანზე.")),
    step("planner", "/admin/planner", T("Staff planner", "Dienstplaner", "გრაფიკის დამგეგმავი"),
      T("Plan shifts from the forecast; warnings show breaks of working time rules and missing skills. Publish to send the plan to the team.", "Schichten nach Prognose planen; Warnungen zeigen Verstöße gegen Arbeitszeitregeln und fehlende Qualifikationen. Veröffentlichen schickt den Plan ans Team.", "დაგეგმე ცვლები პროგნოზით; გაფრთხილებები აჩვენებს დარღვევებს და ნაკლულ უნარებს. გამოქვეყნება გუნდს უგზავნის გეგმას."),
      T("Open the planner for this week.", "Öffne den Planer für diese Woche.", "გახსენი ამ კვირის გეგმა.")),
    step("absences", "/admin/absences", T("Leave and swaps", "Urlaub und Tausch", "შვებულება და გაცვლა"),
      T("Approve leave requests and shift swaps.", "Urlaubsanträge und Schichttausch freigeben.", "დაამტკიცე შვებულების მოთხოვნები და ცვლების გაცვლა."),
      T("Open the requests.", "Öffne die Anträge.", "გახსენი მოთხოვნები.")),
    step("training", "/admin/training", T("Training dashboard", "Schulungs-Dashboard", "ტრენინგის დაფა"),
      T("Who is missing which course, HACCP quota, overdue and expiring certificates. Send reminders and record health authority certificates here.", "Wem welcher Kurs fehlt, HACCP-Quote, überfällige und ablaufende Zertifikate. Hier Erinnerungen senden und Bescheinigungen des Gesundheitsamts erfassen.", "ვის რა კურსი აკლია, HACCP წილი, ვადაგასული და ვადაგასასვლელი სერტიფიკატები. აქ გაგზავნე შეხსენებები და დააფიქსირე ჯანდაცვის ცნობები."),
      T("Open the training dashboard.", "Öffne das Schulungs-Dashboard.", "გახსენი ტრენინგის დაფა.")),
    step("loss", "/admin/loss-prevention", T("Loss prevention and checks", "Schwund und Kontrollen", "დანაკარგი და შემოწმებები"),
      T("Risk scores and alerts per employee, cash counts, bar reconciliation and the audit trail.", "Risikowerte und Alarme je Mitarbeiter, Kassenzählungen, Bar-Abgleich und Audit-Trail.", "რისკის ქულები და გაფრთხილებები, სალაროს დათვლები, ბარის შეჯერება და აუდიტის კვალი."),
      T("Open loss prevention.", "Öffne die Schwundkontrolle.", "გახსენი დანაკარგის კონტროლი.")),
  ],
  quiz: [],
};

/** All built-in courses, in display order. */
export const BUILTIN_COURSES: CourseDef[] = [
  HACCP_BASIC,
  IFSG_CERTIFICATE,
  IFSG_43,
  RULES_GENERAL,
  RULES_SERVICE,
  RULES_BAR,
  RULES_KITCHEN,
  RULES_RETAIL,
  RULES_STOCK,
  RULES_MANAGEMENT,
  HACCP_KITCHEN,
  APP_TEAM,
  APP_SERVER,
  APP_BAR,
  APP_KITCHEN,
  APP_CASHIER,
  APP_STOCK,
  APP_MANAGER,
];

export const builtinCourse = (key: string | null | undefined) => BUILTIN_COURSES.find((c) => c.key === key);
