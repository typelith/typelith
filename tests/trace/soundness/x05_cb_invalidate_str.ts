// Soundness probe x05_cb_invalidate_str. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
interface FunFact { fact: string; author?: string | undefined }
function processFact(fact: FunFact, processor: (fact: FunFact) => void): void {
  if (fact.author) {
    processor(fact);
    try { console.log(fact.author.length); } catch (e) { console.log("threw"); }
  }
}
processFact({ fact: "p", author: "Botanists" }, (f) => { f.author = undefined; });
