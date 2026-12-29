// Intl differential generator (dfz): one deterministic, seeded program that runs on Node 26 (type stripping) and as a lith-compiled
// release binary; tools/intl-dfz/run.mjs diffs the two outputs line by line. Output line: `<api> <n> <desc> => <result>`.
// Usage: <program> [api-prefix ...]   (no argument: every API). The seed is the constant SEED below.
const SEED = 20261213;
const LOCALES = ["en", "en-GB", "de", "fr", "ja", "zh-Hans", "ar", "he", "hi", "tr", "ru"] as const;

let state = 1;
function reseed(tag: number): void {
  state = (SEED ^ Math.imul(tag + 1, 0x9e3779b1)) | 0;
}
function rnd(): number {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function int(n: number): number {
  return Math.floor(rnd() * n);
}
function pick<T>(a: readonly T[]): T {
  return a[int(a.length)]!;
}
function chance(p: number): boolean {
  return rnd() < p;
}

// run.mjs rewrites this line to run one API family at a time (comma-separated prefixes); empty means every API.
const ONLY: string = "";
const filters: string[] = ONLY === "" ? [] : ONLY.split(",");
let produced = 0;
function wanted(api: string): boolean {
  if (filters.length === 0) return true;
  for (const f of filters) if (api.startsWith(f)) return true;
  return false;
}
function emit(api: string, i: number, desc: string, f: () => string): void {
  let r: string;
  try {
    r = f();
  } catch (e) {
    r = "!" + (e as Error).name;
  }
  console.log(`${api} ${i} ${desc} => ${JSON.stringify(r)}`);
  produced++;
}
function num(v: number): string {
  return Object.is(v, -0) ? "-0" : String(v);
}

// ---- DateTimeFormat ------------------------------------------------------------------------------------------------
const TZ = ["UTC", "America/New_York", "America/Los_Angeles", "Europe/Berlin", "Europe/London", "Asia/Tokyo", "Asia/Kolkata", "Asia/Kathmandu",
  "Australia/Lord_Howe", "Pacific/Auckland", "Asia/Shanghai", "Europe/Moscow", "Asia/Tehran", "Africa/Cairo", "America/Sao_Paulo", "Etc/GMT+5"] as const;
const WD = ["narrow", "short", "long"] as const;
const YR = ["numeric", "2-digit"] as const;
const MO = ["numeric", "2-digit", "narrow", "short", "long"] as const;
const TZN = ["short", "long", "shortOffset", "longOffset", "shortGeneric", "longGeneric"] as const;
const STY = ["full", "long", "medium", "short"] as const;
const HC = ["h11", "h12", "h23", "h24"] as const;
const DP = ["narrow", "short", "long"] as const;
const EDGE_T = [Date.UTC(2024, 2, 10, 6, 59, 59), Date.UTC(2024, 2, 10, 7, 0, 0), Date.UTC(2024, 10, 3, 5, 59, 59), Date.UTC(2024, 10, 3, 6, 0, 0),
  Date.UTC(1999, 11, 31, 23, 59, 59, 999), Date.UTC(2000, 0, 1, 0, 0, 0), Date.UTC(2024, 1, 29, 12), Date.UTC(1970, 0, 1), 0, -1, Date.UTC(2038, 0, 19, 3, 14, 8),
  Date.UTC(2024, 9, 5, 14, 30, 0, 500), Date.UTC(1582, 9, 4), Date.UTC(1582, 9, 15), Date.UTC(2024, 3, 6, 15, 30), Date.UTC(2024, 9, 5, 16, 15)];
function randTime(): number {
  const k = rnd();
  if (k < 0.45) return int(2208988800000);
  if (k < 0.65) return Date.UTC(1900, 0, 1) + int(6311433600000);
  if (k < 0.8) return pick(EDGE_T);
  if (k < 0.92) return -62135596800000 + int(60000000000000) - 30000000000000;
  return int(16000000000000) - 8000000000000;
}
function dtfDesc(loc: string, o: Intl.DateTimeFormatOptions, t: number): string {
  return `${loc} ${JSON.stringify(o)} ${t}`;
}
function componentOpts(): Intl.DateTimeFormatOptions {
  const o: Intl.DateTimeFormatOptions = {};
  o.timeZone = pick(TZ);
  if (chance(0.3)) o.weekday = pick(WD);
  if (chance(0.2)) o.era = pick(WD);
  if (chance(0.5)) o.year = pick(YR);
  if (chance(0.55)) o.month = pick(MO);
  if (chance(0.5)) o.day = pick(YR);
  if (chance(0.5)) o.hour = pick(YR);
  if (chance(0.45)) o.minute = pick(YR);
  if (chance(0.35)) o.second = pick(YR);
  if (chance(0.08)) o.fractionalSecondDigits = pick([1, 2, 3] as const);
  if (chance(0.2)) o.timeZoneName = pick(TZN);
  if (chance(0.08)) o.dayPeriod = pick(DP);
  const h = rnd();
  if (h < 0.15) o.hour12 = chance(0.5);
  else if (h < 0.35) o.hourCycle = pick(HC);
  return o;
}
function styleOpts(): Intl.DateTimeFormatOptions {
  const o: Intl.DateTimeFormatOptions = {};
  o.timeZone = pick(TZ);
  const k = rnd();
  if (k < 0.4) o.dateStyle = pick(STY);
  else if (k < 0.7) o.timeStyle = pick(STY);
  else {
    o.dateStyle = pick(STY);
    o.timeStyle = pick(STY);
  }
  if (chance(0.2)) o.hourCycle = pick(HC);
  if (chance(0.1)) o.hour12 = chance(0.5);
  return o;
}
// Options an ICU4X semantic field set can express exactly (full date skeletons, h / hm / hms, optional zone name): any divergence here is
// a data or pattern difference, not the documented "skeleton cannot be expressed" limitation.
function canonOpts(): Intl.DateTimeFormatOptions {
  const o: Intl.DateTimeFormatOptions = { timeZone: pick(TZ) };
  const tk = int(5);
  // a date next to a time is always the full date in ICU4X (month-only + time cannot be expressed), so only full dates are generated with one
  const dk = tk === 0 ? 1 + int(9) : pick([0, 1, 7]);
  const m = pick(["numeric", "short", "long"] as const);
  if (dk === 1 || dk === 7) { o.year = "numeric"; o.month = m; o.day = "numeric"; }
  else if (dk === 2) { o.year = "numeric"; o.month = m; }
  else if (dk === 3 || dk === 8) { o.month = m; o.day = "numeric"; }
  else if (dk === 4) o.year = "numeric";
  else if (dk === 5) o.month = "long";
  else if (dk === 6) o.day = "numeric";
  if (dk === 7 || dk === 8) o.weekday = pick(["short", "long"] as const);
  if (dk === 9) o.weekday = pick(["short", "long"] as const);
  if (tk >= 1) o.hour = "numeric";
  if (tk >= 2) o.minute = "2-digit";
  if (tk >= 3) o.second = "2-digit";
  if (tk >= 1) {
    const h = int(4);
    if (h === 1) o.hourCycle = "h12";
    else if (h === 2) o.hourCycle = "h23";
    else if (h === 3) o.hour12 = chance(0.5);
    if (chance(0.25)) o.timeZoneName = pick(["short", "long"] as const);
  }
  return o;
}
function genDtf(): void {
  reseed(7);
  for (let i = 0; i < 900; i++) {
    const loc = pick(LOCALES);
    const o = canonOpts();
    const t = int(2208988800000);
    if (wanted("dtf.canon")) emit("dtf.canon", i, dtfDesc(loc, o, t), () => new Intl.DateTimeFormat(loc, o).format(t));
  }
  reseed(8);
  for (let i = 0; i < 300; i++) {
    const loc = pick(LOCALES);
    const o = canonOpts();
    const t = int(2208988800000);
    if (wanted("dtf.canonparts")) emit("dtf.canonparts", i, dtfDesc(loc, o, t), () => JSON.stringify(new Intl.DateTimeFormat(loc, o).formatToParts(t)));
  }
  reseed(1);
  for (let i = 0; i < 1000; i++) {
    const loc = pick(LOCALES);
    const o = componentOpts();
    const t = randTime();
    if (wanted("dtf.format")) emit("dtf.format", i, dtfDesc(loc, o, t), () => new Intl.DateTimeFormat(loc, o).format(t));
  }
  reseed(2);
  for (let i = 0; i < 700; i++) {
    const loc = pick(LOCALES);
    const o = componentOpts();
    const t = randTime();
    if (wanted("dtf.parts")) emit("dtf.parts", i, dtfDesc(loc, o, t), () => JSON.stringify(new Intl.DateTimeFormat(loc, o).formatToParts(t)));
  }
  reseed(3);
  for (let i = 0; i < 700; i++) {
    const loc = pick(LOCALES);
    const o = styleOpts();
    const t = randTime();
    if (wanted("dtf.style")) emit("dtf.style", i, dtfDesc(loc, o, t), () => new Intl.DateTimeFormat(loc, o).format(t));
  }
  reseed(4);
  for (let i = 0; i < 300; i++) {
    const loc = pick(LOCALES);
    const o = styleOpts();
    const t = randTime();
    if (wanted("dtf.styleparts")) emit("dtf.styleparts", i, dtfDesc(loc, o, t), () => JSON.stringify(new Intl.DateTimeFormat(loc, o).formatToParts(t)));
  }
  // era / timeZone / hourCycle focused: era over BC/AD edge years, one fixed field bag per locale
  reseed(5);
  for (let i = 0; i < 400; i++) {
    const loc = pick(LOCALES);
    const o: Intl.DateTimeFormatOptions = { timeZone: pick(TZ), era: pick(WD), year: pick(YR), month: pick(MO), day: pick(YR) };
    if (chance(0.4)) o.hourCycle = pick(HC);
    if (chance(0.4)) o.hour = "numeric";
    const t = chance(0.5) ? -62135596800000 + int(400000000000) - 200000000000 : randTime();
    if (wanted("dtf.era")) emit("dtf.era", i, dtfDesc(loc, o, t), () => new Intl.DateTimeFormat(loc, o).format(t));
  }
  reseed(6);
  for (let i = 0; i < 300; i++) {
    const loc = pick(LOCALES);
    const o: Intl.DateTimeFormatOptions = { timeZone: pick(TZ), hour: pick(YR), minute: pick(YR), timeZoneName: pick(TZN) };
    if (chance(0.5)) o.hourCycle = pick(HC);
    else if (chance(0.5)) o.hour12 = chance(0.5);
    const t = randTime();
    if (wanted("dtf.zone")) emit("dtf.zone", i, dtfDesc(loc, o, t), () => new Intl.DateTimeFormat(loc, o).format(t));
  }
  // Minute / second without an hour ("3", "4", "03:04"): never padded alone, padded next to each other
  reseed(9);
  for (let i = 0; i < 400; i++) {
    const loc = pick(LOCALES);
    const o: Intl.DateTimeFormatOptions = { timeZone: pick(TZ) };
    const k = int(3);
    if (k !== 1) o.minute = pick(YR);
    if (k !== 0) o.second = pick(YR);
    if (chance(0.15)) o.day = pick(YR);
    if (chance(0.15)) o.timeZoneName = pick(TZN);
    if (k !== 0 && chance(0.15)) o.fractionalSecondDigits = pick([1, 2, 3] as const);
    const t = randTime();
    if (wanted("dtf.hourless")) emit("dtf.hourless", i, dtfDesc(loc, o, t), () => new Intl.DateTimeFormat(loc, o).format(t));
  }
}

// ---- NumberFormat ----------------------------------------------------------------------------------------------------
const CUR = ["USD", "EUR", "JPY", "GBP", "CNY", "INR", "KRW", "BRL", "RUB", "TRY", "AED", "ILS", "CHF", "CAD", "MXN", "SAR", "EGP", "XYZ"] as const;
const CDISP = ["symbol", "narrowSymbol", "code", "name"] as const;
const UNITS = ["kilometer", "meter", "centimeter", "mile", "foot", "inch", "kilogram", "gram", "pound", "liter", "milliliter", "gallon", "second", "minute", "hour",
  "day", "week", "month", "year", "millisecond", "celsius", "fahrenheit", "percent", "byte", "kilobyte", "megabyte", "gigabyte", "kilometer-per-hour", "mile-per-hour",
  "meter-per-second", "liter-per-kilometer", "degree", "acre", "hectare"] as const;
const UDISP = ["short", "narrow", "long"] as const;
const NOTA = ["standard", "scientific", "engineering", "compact"] as const;
const SIGN = ["auto", "never", "always", "exceptZero", "negative"] as const;
const RMODE = ["ceil", "floor", "expand", "trunc", "halfCeil", "halfFloor", "halfExpand", "halfTrunc", "halfEven"] as const;
const RPRIO = ["auto", "morePrecision", "lessPrecision"] as const;
const RINC = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000] as const;
const GROUP = ["always", "auto", "min2", true, false] as const;
const SPECIAL = [0, -0, NaN, Infinity, -Infinity, 1, -1, 0.5, 1e21, 1e-7, 123456789.123456789, 0.000123, 999999.5, 1e15, 12345.6789];
function randNum(): number {
  const k = rnd();
  if (k < 0.12) return pick(SPECIAL);
  if (k < 0.45) return (int(2000000) - 1000000) / pick([1, 10, 100, 1000]);
  if (k < 0.6) return int(1000);
  const digits = 1 + int(9);
  let m = 0;
  for (let j = 0; j < digits; j++) m = m * 10 + int(10);
  const e = int(31) - 12;
  const v = Number(`${m}e${e - digits + 1}`);
  return chance(0.25) ? -v : v;
}
function digitsOpts(o: Intl.NumberFormatOptions, p: number): void {
  if (chance(p)) {
    const min = int(4);
    o.minimumFractionDigits = min;
    if (chance(0.7)) o.maximumFractionDigits = min + int(4);
  } else if (chance(p / 2)) o.maximumFractionDigits = int(6);
  if (chance(p / 2)) {
    const min = 1 + int(4);
    o.minimumSignificantDigits = min;
    if (chance(0.7)) o.maximumSignificantDigits = min + int(5);
  } else if (chance(p / 3)) o.maximumSignificantDigits = 1 + int(8);
  if (chance(p / 3)) o.minimumIntegerDigits = 1 + int(6);
}
function nfDesc(loc: string, o: Intl.NumberFormatOptions, v: number): string {
  return `${loc} ${JSON.stringify(o)} ${num(v)}`;
}
function genNf(): void {
  const defs: { api: string; n: number; make: () => Intl.NumberFormatOptions }[] = [
    { api: "nf.decimal", n: 400, make: () => {
      const o: Intl.NumberFormatOptions = {};
      digitsOpts(o, 0.3);
      if (chance(0.3)) o.useGrouping = pick(GROUP);
      return o;
    } },
    { api: "nf.currency", n: 900, make: () => {
      const o: Intl.NumberFormatOptions = { style: "currency", currency: pick(CUR) };
      if (chance(0.6)) o.currencyDisplay = pick(CDISP);
      if (chance(0.3)) o.currencySign = pick(["standard", "accounting"] as const);
      if (chance(0.3)) o.signDisplay = pick(SIGN);
      if (chance(0.2)) digitsOpts(o, 0.4);
      return o;
    } },
    { api: "nf.percent", n: 500, make: () => {
      const o: Intl.NumberFormatOptions = { style: "percent" };
      digitsOpts(o, 0.4);
      if (chance(0.3)) o.signDisplay = pick(SIGN);
      return o;
    } },
    { api: "nf.unit", n: 800, make: () => {
      const o: Intl.NumberFormatOptions = { style: "unit", unit: pick(UNITS) };
      if (chance(0.7)) o.unitDisplay = pick(UDISP);
      if (chance(0.3)) digitsOpts(o, 0.3);
      if (chance(0.2)) o.notation = "compact";
      return o;
    } },
    { api: "nf.notation", n: 800, make: () => {
      const o: Intl.NumberFormatOptions = { notation: pick(NOTA) };
      if (o.notation === "compact" && chance(0.6)) o.compactDisplay = pick(["short", "long"] as const);
      digitsOpts(o, 0.25);
      if (chance(0.15)) o.style = pick(["percent", "currency"] as const);
      if (o.style === "currency") o.currency = pick(CUR);
      return o;
    } },
    { api: "nf.sign", n: 400, make: () => {
      const o: Intl.NumberFormatOptions = { signDisplay: pick(SIGN) };
      if (chance(0.3)) o.style = "percent";
      return o;
    } },
    { api: "nf.rounding", n: 800, make: () => {
      const o: Intl.NumberFormatOptions = {};
      if (chance(0.8)) o.roundingMode = pick(RMODE);
      const k = rnd();
      if (k < 0.35) {
        const f = int(5);
        o.maximumFractionDigits = f;
        if (chance(0.5)) o.minimumFractionDigits = f;
        if (chance(0.4)) o.roundingIncrement = pick(RINC);
      } else if (k < 0.65) {
        o.minimumFractionDigits = int(3);
        o.maximumFractionDigits = 3 + int(3);
        o.minimumSignificantDigits = 1 + int(2);
        o.maximumSignificantDigits = 2 + int(5);
        o.roundingPriority = pick(RPRIO);
      } else digitsOpts(o, 0.8);
      if (chance(0.3)) o.trailingZeroDisplay = pick(["auto", "stripIfInteger"] as const);
      if (chance(0.15)) o.notation = "compact";
      return o;
    } },
  ];
  let tag = 10;
  for (const d of defs) {
    reseed(tag++);
    for (let i = 0; i < d.n; i++) {
      const loc = pick(LOCALES);
      const o = d.make();
      const v = randNum();
      if (wanted(d.api)) emit(d.api, i, nfDesc(loc, o, v), () => new Intl.NumberFormat(loc, o).format(v));
    }
  }
  reseed(30);
  for (let i = 0; i < 700; i++) {
    const loc = pick(LOCALES);
    const o: Intl.NumberFormatOptions = {};
    const k = rnd();
    if (k < 0.3) {
      o.style = "currency";
      o.currency = pick(CUR);
      if (chance(0.4)) o.currencyDisplay = pick(CDISP);
    } else if (k < 0.5) o.style = "percent";
    else if (k < 0.7) {
      o.style = "unit";
      o.unit = pick(UNITS);
      if (chance(0.5)) o.unitDisplay = pick(UDISP);
    }
    if (chance(0.3)) o.notation = pick(NOTA);
    if (chance(0.3)) o.signDisplay = pick(SIGN);
    if (chance(0.25)) digitsOpts(o, 0.5);
    const v = randNum();
    if (wanted("nf.parts")) emit("nf.parts", i, nfDesc(loc, o, v), () => JSON.stringify(new Intl.NumberFormat(loc, o).formatToParts(v)));
  }
}

// ---- Collator --------------------------------------------------------------------------------------------------------
const CTOK = ["a", "A", "b", "B", "c", "ç", "d", "e", "é", "E", "è", "ê", "f", "g", "ğ", "h", "i", "I", "ı", "İ", "j", "k", "l", "m", "n", "ñ", "o", "ö", "O", "p", "q", "r", "s", "ş", "ß", "ss",
  "t", "u", "ü", "v", "w", "x", "y", "z", "å", "ä", "ø", "æ", "1", "2", "10", "20", "100", "-", " ", ".", "_", "'", "а", "б", "я", "ё", "Я", "א", "ב", "ת", "أ", "ب", "ك", "ا", "अ", "क", "ह",
  "日", "本", "中", "文", "あ", "ア", "か", "ｱ", "ä", "̈", "é", "ǆ", "Dž", "ﬁ", "fi"] as const;
function randStr(): string {
  let s = "";
  const n = 1 + int(5);
  for (let i = 0; i < n; i++) s += pick(CTOK);
  return s;
}
function variantOf(s: string): string {
  const k = int(5);
  if (k === 0) return s.toUpperCase();
  if (k === 1) return s.replace(/é/g, "e\u0301").replace(/ä/g, "a\u0308");
  if (k === 2) return s.replace(/e/g, "é");
  if (k === 3) return s + pick(["", " ", "1", "-", "A"]);
  return s.toLowerCase();
}
function genCollator(): void {
  reseed(40);
  for (let i = 0; i < 1200; i++) {
    const loc = pick(LOCALES);
    const o: Intl.CollatorOptions = {};
    if (chance(0.6)) o.sensitivity = pick(["base", "accent", "case", "variant"] as const);
    if (chance(0.3)) o.numeric = chance(0.7);
    if (chance(0.3)) o.caseFirst = pick(["upper", "lower", "false"] as const);
    if (chance(0.15)) o.ignorePunctuation = chance(0.7);
    if (chance(0.1)) o.usage = pick(["sort", "search"] as const);
    const a = randStr();
    const b = chance(0.5) ? variantOf(a) : randStr();
    if (wanted("collator")) emit("collator", i, `${loc} ${JSON.stringify(o)} ${JSON.stringify(a)} ${JSON.stringify(b)}`, () => String(new Intl.Collator(loc, o).compare(a, b)));
  }
  // numeric strings (version-like, with leading zeros)
  reseed(41);
  for (let i = 0; i < 300; i++) {
    const loc = pick(LOCALES);
    const o: Intl.CollatorOptions = { numeric: true };
    if (chance(0.4)) o.sensitivity = pick(["base", "accent", "case", "variant"] as const);
    const mk = (): string => `${pick(["a", "item ", "v", ""])}${int(120)}${pick(["", ".", "-", " "])}${chance(0.5) ? String(int(30)) : ""}${pick(["", "b", "B", "é"])}`;
    const a = mk();
    const b = mk();
    if (wanted("collator.numeric")) emit("collator.numeric", i, `${loc} ${JSON.stringify(o)} ${JSON.stringify(a)} ${JSON.stringify(b)}`, () => String(new Intl.Collator(loc, o).compare(a, b)));
  }
  reseed(43);
  for (let i = 0; i < 400; i++) {
    const loc = pick(LOCALES);
    const o: Intl.CollatorOptions = { usage: "search" };
    if (chance(0.7)) o.sensitivity = pick(["base", "accent", "case", "variant"] as const);
    if (chance(0.2)) o.numeric = true;
    if (chance(0.2)) o.ignorePunctuation = true;
    const a = randStr();
    const b = chance(0.6) ? variantOf(a) : randStr();
    if (wanted("collator.search")) emit("collator.search", i, `${loc} ${JSON.stringify(o)} ${JSON.stringify(a)} ${JSON.stringify(b)}`, () => String(new Intl.Collator(loc, o).compare(a, b)));
  }
  // sort a list: full ordering
  reseed(42);
  for (let i = 0; i < 100; i++) {
    const loc = pick(LOCALES);
    const o: Intl.CollatorOptions = {};
    if (chance(0.5)) o.sensitivity = pick(["base", "accent", "case", "variant"] as const);
    if (chance(0.4)) o.numeric = true;
    if (chance(0.4)) o.caseFirst = pick(["upper", "lower"] as const);
    const list: string[] = [];
    for (let j = 0; j < 8; j++) list.push(randStr());
    if (wanted("collator.sort")) emit("collator.sort", i, `${loc} ${JSON.stringify(o)} ${JSON.stringify(list)}`, () => JSON.stringify(list.slice().sort(new Intl.Collator(loc, o).compare)));
  }
}

// ---- PluralRules ---------------------------------------------------------------------------------------------------------
function randPluralNum(): number {
  const k = rnd();
  if (k < 0.45) return int(30);
  if (k < 0.6) return pick([100, 101, 102, 111, 112, 121, 200, 1000, 1001, 1e6, 1e6 + 1, 2e6, 1e21]);
  if (k < 0.85) return int(300) / pick([10, 100]);
  return -int(30);
}
function genPlural(): void {
  reseed(50);
  for (let i = 0; i < 1000; i++) {
    const loc = pick(LOCALES);
    const o: Intl.PluralRulesOptions = { type: pick(["cardinal", "ordinal"] as const) };
    if (chance(0.25)) o.minimumFractionDigits = 1 + int(2);
    const v = randPluralNum();
    if (wanted("plural.select")) emit("plural.select", i, `${loc} ${JSON.stringify(o)} ${num(v)}`, () => new Intl.PluralRules(loc, o).select(v));
  }
  reseed(51);
  for (let i = 0; i < 300; i++) {
    const loc = pick(LOCALES);
    const o: Intl.PluralRulesOptions = {};
    if (chance(0.5)) o.type = pick(["cardinal", "ordinal"] as const);
    if (wanted("plural.range")) {
      const a = int(30);
      const b = a + int(30);
      emit("plural.range", i, `${loc} ${JSON.stringify(o)} ${a} ${b}`, () => new Intl.PluralRules(loc, o).selectRange(a, b));
    }
  }
  reseed(52);
  let kc = 0;
  for (const loc of LOCALES) {
    for (const type of ["cardinal", "ordinal"] as const) {
      if (wanted("plural.categories")) emit("plural.categories", kc++, `${loc} ${type}`, () => JSON.stringify(new Intl.PluralRules(loc, { type }).resolvedOptions().pluralCategories));
    }
  }
}

// ---- Segmenter ---------------------------------------------------------------------------------------------------------
const STOK = ["hello", "world", "Don't", "can't", "e.g.", "Mr.", "Dr.", "U.S.A.", "3.14", "1,000", "a-b", "foo_bar", "x@y.com", "http://a.b/c?d=e", "...", "!", "?", "?!", ".", ",", ";", ":", "\"", "(", ")", " ", "  ", "\n", "\r\n", "\t",
  " ", "été", "naïve", "Zürich", "İstanbul", "ığ", "😀", "👨‍👩‍👧‍👦", "🇯🇵", "🇺🇸🇬🇧", "👍🏽", "❤️", "é", "ä", "‍", "한국어", "ก็", "नमस्ते", "क्षि", "हिन्दी", "مرحبا", "اللغة العربية", "שלום", "עברית", "Привет", "мир", "ё",
  "日本語", "今日は", "天気", "中文", "你好", "カタカナ", "ひらがな", "。", "、", "「", "」", "１２３", "ＡＢＣ", "Hello.", "World!", "Yes?", "Fine.\"", "ok.)", "A. B.", " ", " ", "the end."] as const;
const SEG_LOC_NOCJK = ["en", "en-GB", "de", "fr", "ar", "he", "hi", "tr", "ru"] as const;
const CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\u0e00-\u0e7f\uff66-\uff9f]/;
function randSegStr(cjk: boolean): string {
  let s = "";
  const n = 1 + int(8);
  for (let i = 0; i < n; i++) {
    let t = pick(STOK);
    while (!cjk && CJK_RE.test(t)) t = pick(STOK);
    s += t;
    if (chance(0.5)) s += " ";
  }
  return cjk ? s : s;
}
function segmentsOf(loc: string, g: "grapheme" | "word" | "sentence", s: string): string {
  const out: string[] = [];
  const seg = new Intl.Segmenter(loc, { granularity: g });
  for (const x of seg.segment(s)) {
    out.push(g === "word" ? `${x.index}:${x.segment}:${x.isWordLike === true ? 1 : 0}` : `${x.index}:${x.segment}`);
  }
  return JSON.stringify(out);
}
function genSegmenter(): void {
  const GR = ["grapheme", "word", "sentence"] as const;
  for (let gi = 0; gi < 3; gi++) {
    const g = GR[gi]!;
    reseed(60 + gi);
    for (let i = 0; i < 700; i++) {
      const loc = pick(LOCALES);
      const s = randSegStr(true);
      if (wanted("seg." + g)) emit("seg." + g, i, `${loc} ${JSON.stringify(s)}`, () => segmentsOf(loc, g, s));
    }
  }
  reseed(64);
  for (let i = 0; i < 300; i++) {
    const loc = pick(LOCALES);
    const g = pick(["grapheme", "word", "sentence"] as const);
    const s = randSegStr(true);
    const idx = int(s.length + 2) - 1;
    if (wanted("seg.containing")) {
      emit("seg.containing", i, `${loc} ${g} ${JSON.stringify(s)} ${idx}`, () => {
        const c = new Intl.Segmenter(loc, { granularity: g }).segment(s).containing(idx);
        return c === undefined ? "undefined" : JSON.stringify([c.index, c.segment, c.isWordLike === true]);
      });
    }
  }
  // Hangul next to real Katakana, Latin, digits, ideographs and punctuation: Hangul joins only Hangul
  reseed(66);
  const HTOK = ["한", "아", "한국", "ア", "ｱ", "ー", "・", "a", "Hello", "1", "日", " ", ".", "'", "-", "!"] as const;
  for (let i = 0; i < 400; i++) {
    const loc = pick(SEG_LOC_NOCJK);
    let s = "";
    for (let j = 1 + int(5); j > 0; j--) {
      const t = pick(HTOK);
      if (t === "日" && s.endsWith("日")) continue; // two ideographs in a row need the CJK dictionary (dev-intl-text-data)
      s += t;
    }
    if (wanted("seg.word.hangul")) emit("seg.word.hangul", i, `${loc} ${JSON.stringify(s)}`, () => segmentsOf(loc, "word", s));
  }
  reseed(65);
  for (let i = 0; i < 200; i++) {
    const loc = pick(SEG_LOC_NOCJK);
    const s = randSegStr(false);
    if (wanted("seg.word.nocjk")) emit("seg.word.nocjk", i, `${loc} ${JSON.stringify(s)}`, () => segmentsOf(loc, "word", s));
  }
}

// ---- RelativeTimeFormat ----------------------------------------------------------------------------------------------------------
const RUNIT = ["second", "minute", "hour", "day", "week", "month", "quarter", "year", "seconds", "minutes", "hours", "days", "weeks", "months", "quarters", "years"] as const;
function genRtf(): void {
  reseed(70);
  for (let i = 0; i < 700; i++) {
    const loc = pick(LOCALES);
    const o: Intl.RelativeTimeFormatOptions = {};
    if (chance(0.7)) o.numeric = pick(["always", "auto"] as const);
    if (chance(0.7)) o.style = pick(["long", "short", "narrow"] as const);
    const k = rnd();
    const v = k < 0.5 ? int(5) - 2 : k < 0.7 ? int(2000) - 1000 : k < 0.85 ? (int(2000) - 1000) / 10 : pick([-0, 0, 1e6, -1e6, 1.5, -1.5]);
    const u = pick(RUNIT);
    if (wanted("rtf.format")) emit("rtf.format", i, `${loc} ${JSON.stringify(o)} ${num(v)} ${u}`, () => new Intl.RelativeTimeFormat(loc, o).format(v, u));
  }
  reseed(71);
  for (let i = 0; i < 300; i++) {
    const loc = pick(LOCALES);
    const o: Intl.RelativeTimeFormatOptions = {};
    if (chance(0.7)) o.numeric = pick(["always", "auto"] as const);
    if (chance(0.5)) o.style = pick(["long", "short", "narrow"] as const);
    const v = chance(0.5) ? int(5) - 2 : (int(200000) - 100000) / pick([1, 10, 100]);
    const u = pick(RUNIT);
    if (wanted("rtf.parts")) emit("rtf.parts", i, `${loc} ${JSON.stringify(o)} ${num(v)} ${u}`, () => JSON.stringify(new Intl.RelativeTimeFormat(loc, o).formatToParts(v, u)));
  }
}

// ---- ListFormat ---------------------------------------------------------------------------------------------------------------------
const LWORD = ["apple", "Banana", "x", "été", "Привет", "日本", "中文", "שלום", "مرحبا", "नमस्ते", "İstanbul", "A and B", "a, b", "1", "42", "😀", "Ünal", "", " "] as const;
function genList(): void {
  reseed(80);
  for (let i = 0; i < 700; i++) {
    const loc = pick(LOCALES);
    const o: Intl.ListFormatOptions = {};
    if (chance(0.8)) o.type = pick(["conjunction", "disjunction", "unit"] as const);
    if (chance(0.8)) o.style = pick(["long", "short", "narrow"] as const);
    const n = int(6);
    const list: string[] = [];
    for (let j = 0; j < n; j++) list.push(pick(LWORD));
    if (wanted("list.format")) emit("list.format", i, `${loc} ${JSON.stringify(o)} ${JSON.stringify(list)}`, () => new Intl.ListFormat(loc, o).format(list));
  }
  reseed(81);
  for (let i = 0; i < 300; i++) {
    const loc = pick(LOCALES);
    const o: Intl.ListFormatOptions = {};
    if (chance(0.8)) o.type = pick(["conjunction", "disjunction", "unit"] as const);
    if (chance(0.8)) o.style = pick(["long", "short", "narrow"] as const);
    const list: string[] = [];
    for (let j = 0; j < 1 + int(5); j++) list.push(pick(LWORD));
    if (wanted("list.parts")) emit("list.parts", i, `${loc} ${JSON.stringify(o)} ${JSON.stringify(list)}`, () => JSON.stringify(new Intl.ListFormat(loc, o).formatToParts(list)));
  }
}

genDtf();
genNf();
genCollator();
genPlural();
genSegmenter();
genRtf();
genList();
console.log(`# total ${produced}`);
