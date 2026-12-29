// Temporal toLocaleString, Intl.DateTimeFormat with Temporal, Date.prototype.toTemporalInstant, Symbol.toStringTag, Now.instant().
const inst = Temporal.Instant.from("2024-02-29T12:34:56.789Z");
const pd = new Temporal.PlainDate(2024, 2, 29);
const pt = new Temporal.PlainTime(12, 34, 56);
const pdt = new Temporal.PlainDateTime(2024, 2, 29, 12, 34, 56);
const pym = new Temporal.PlainYearMonth(2024, 2, "gregory");
const pmd = new Temporal.PlainMonthDay(2, 29, "gregory");
const zdt = Temporal.ZonedDateTime.from("2024-02-29T12:34:56-05:00[America/New_York]");
const dur = Temporal.Duration.from("P1DT2H");

console.log("inst loc:", inst.toLocaleString("en-US", { timeZone: "UTC" }));
console.log("inst dateStyle:", inst.toLocaleString("en-US", { timeZone: "UTC", dateStyle: "medium" }));
console.log("pd loc:", pd.toLocaleString("en-US"));
console.log("pd full:", pd.toLocaleString("en-US", { dateStyle: "full" }));
console.log("pd ym:", pd.toLocaleString("en-US", { year: "numeric", month: "long" }));
try { pd.toLocaleString("en-US", { timeStyle: "short" }); } catch (e) { console.log("pd timeStyle:", e instanceof TypeError); }
console.log("pt loc:", pt.toLocaleString("en-US"));
console.log("pt 24h:", pt.toLocaleString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false }));
try { pt.toLocaleString("en-US", { dateStyle: "short" }); } catch (e) { console.log("pt dateStyle:", e instanceof TypeError); }
console.log("pdt loc:", pdt.toLocaleString("en-US"));
console.log("pdt styles:", pdt.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }));
console.log("pym loc:", pym.toLocaleString("en-US"));
console.log("pym long:", pym.toLocaleString("en-US", { year: "numeric", month: "long" }));
try { new Temporal.PlainYearMonth(2024, 2).toLocaleString("en-US"); } catch (e) { console.log("pym iso err:", e instanceof RangeError); }
console.log("pmd loc:", pmd.toLocaleString("en-US"));
console.log("pmd long:", pmd.toLocaleString("en-US", { month: "long", day: "numeric" }));
try { new Temporal.PlainMonthDay(2, 29).toLocaleString("en-US"); } catch (e) { console.log("pmd iso err:", e instanceof RangeError); }
console.log("zdt loc:", zdt.toLocaleString("en-US"));
console.log("zdt dateStyle:", zdt.toLocaleString("en-US", { dateStyle: "long" }));
console.log("zdt timeStyle:", zdt.toLocaleString("en-US", { timeStyle: "long" }));
try { zdt.toLocaleString("en-US", { timeZone: "UTC" }); } catch (e) { console.log("zdt tz err:", e instanceof TypeError); }
console.log("dur loc:", dur.toLocaleString("en-US"), "|", dur.toLocaleString("en-US", { style: "long" }));

const dtf = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
console.log("dtf inst:", dtf.format(inst));
console.log("dtf pd:", dtf.format(pd));
console.log("dtf pt:", dtf.format(pt));
console.log("dtf pdt:", dtf.format(pdt));
console.log("dtf pym:", dtf.format(pym));
console.log("dtf pmd:", dtf.format(pmd));
console.log("dtf parts pd:", JSON.stringify(dtf.formatToParts(pd)));
try { (dtf.format as (v: unknown) => string)(zdt); } catch (e) { console.log("dtf zdt err:", e instanceof TypeError); }
try { (dtf.format as (v: unknown) => string)(dur); } catch (e) { console.log("dtf dur err:", e instanceof TypeError); }

const dValid = new Date(1709210096123);
const dNeg = new Date(-12345);
console.log("date.toTemporalInstant:", dValid.toTemporalInstant().toString(), dNeg.toTemporalInstant().toString());
try { new Date(NaN).toTemporalInstant(); } catch (e) { console.log("date NaN:", e instanceof RangeError); }

console.log("tags:",
  inst[Symbol.toStringTag],
  dur[Symbol.toStringTag],
  pd[Symbol.toStringTag],
  pt[Symbol.toStringTag],
  pdt[Symbol.toStringTag],
  pym[Symbol.toStringTag],
  pmd[Symbol.toStringTag],
  zdt[Symbol.toStringTag],
);

const beforeMs = Date.now();
const nowInst = Temporal.Now.instant();
const afterMs = Date.now();
console.log("now ok:", nowInst instanceof Temporal.Instant,
  typeof nowInst.epochNanoseconds === "bigint",
  nowInst.epochMilliseconds >= beforeMs - 1000 && nowInst.epochMilliseconds <= afterMs + 1000);
