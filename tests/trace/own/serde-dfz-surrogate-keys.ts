// Typed JSON.parse<T> key matching on unescaped lone surrogates, escaped lone surrogates,
// and concatenated surrogate pairs (WTF-8 / UTF-16 equivalence).
interface SurrogateKeys {
  "\ud800": number;
  "\udc00": number;
  "😀": number;
  "π": number;
}

const escaped = JSON.parse<SurrogateKeys>('{"\\ud800":1,"\\udc00":2,"\\ud83d\\ude00":3,"\\u03c0":4}');
console.log("escaped:", escaped["\ud800"], escaped["\udc00"], escaped["😀"], escaped["π"]);

const raw = '{"\ud800":10,"\udc00":20,"' + "\ud83d" + "\ude00" + '":30,"π":40}';
const literal = JSON.parse<SurrogateKeys>(raw);
console.log("literal:", literal["\ud800"], literal["\udc00"], literal["😀"], literal["π"]);

const joined = "\ud83d" + "\ude00";
console.log("concat-str:", JSON.stringify(joined) === JSON.stringify("😀"));
console.log("concat-obj:", JSON.stringify({ a: joined }) === JSON.stringify({ a: "😀" }));
