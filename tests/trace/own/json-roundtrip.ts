// Round trips: stringify(parse(s)) and parse(stringify(v)) for typed and untyped values.
interface Rec {
  id: number;
  title: string;
  done: boolean;
  scores: number[];
  meta: { created: string; prio: number | null };
}
const recs: Rec[] = [
  { id: 1, title: "first \"one\"", done: false, scores: [1, 2.5], meta: { created: "2024-01-01", prio: null } },
  { id: 2, title: "zwei\n", done: true, scores: [], meta: { created: "x", prio: 3 } },
];
const s = JSON.stringify(recs);
console.log(s);
const back: Rec[] = JSON.parse(s);
console.log(JSON.stringify(back) === s, back[0]!.title, back[1]!.meta.prio);
console.log(back);
const pretty = JSON.stringify(recs, null, 2);
console.log(JSON.stringify(JSON.parse(pretty)) === s);
const texts = ['{"a":[1,{"b":null}],"c":"\\u00e9"}', "[[[]]]", '{"":{"":""}}', "-0", "1e21"];
for (const t of texts) console.log(t, "->", JSON.stringify(JSON.parse(t)));
