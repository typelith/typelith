// The classes that `lith bindgen android --ffi` writes (java.gen.ts from the class files of the JDK, words.gen.ts from the jar of the small
// library), used as a program does.
import { jni } from "lith:ffi";
import { argv } from "lith:process";
import { ArrayList, Comparator, StringBuilder } from "./java.gen.js";
import { Words, Words_Listener } from "./words.gen.js";

jni.start({ classPath: [argv[2]!] });

using text = StringBuilder.createString("So pi is ");
text.appendDouble(3.14)?.appendBoolean(true)?.append("!");
console.log(text.toString(), text.length(), text.charAt(1));

const fruit = ArrayList.create();
for (const name of ["cherry", "fig", "banana"]) fruit.add(name);
using byLength = Comparator.implement({ compare: (a, b) => a!.as("java.lang.String").length - b!.as("java.lang.String").length });
fruit.sort(byLength);
console.log(fruit.toString(), fruit.size(), fruit.get(0)?.as("java.lang.String"));
// an interface default of Java over our function, and a function of Java as an object
fruit.sort(new Comparator(byLength.as("java.util.Comparator")).reversed());
console.log(fruit.toString());

using words = Words.create(",");
using listener = Words_Listener.implement({
  more(word, length) {
    console.log("joined", word, length);
    return length < 8n;
  },
});
console.log(words.joinStringListener("a,bcd,efg,h", listener), words.found, words.separator, Words.LIMIT);
Words.read = 10;
console.log(words.join("x"), Words.read);
