const samples = [[], [0], [127,128,191,192,193,194,128], [225,128,65], [224,128,128], [237,160,128], [244,144,128,128], [240,144,128,128], [239,187,191,65,239,187,191], [244,143,191,191], [225,128], [240,144,128]];
for (const data of samples) for (const fatal of [false,true]) for (const ignoreBOM of [false,true]) for (let cut=0;cut<=data.length;cut++) {
  const decoder = new TextDecoder("utf8", {fatal, ignoreBOM});
  const parts = [data.slice(0,cut), data.slice(cut), [], [239,187,191,66]];
  for (let i=0;i<parts.length;i++) {
    try {
      const output = decoder.decode(new Uint8Array(parts[i] as number[]), {stream:i<2});
      let codes = "";
      for(let j=0;j<output.length;j++) codes += ","+output.charCodeAt(j);
      console.log("ok",codes);
    } catch(error) { console.log("error"); }
  }
}
for (const label of ["UTF-8", "unicode-1-1-utf-8", "unicode11utf8", "unicode20utf8", "x-unicode20utf8", "\t utf8\r"]) console.log(new TextDecoder(label).encoding);
for (const label of ["utf_8", "", "\u00a0utf8\u00a0"]) {try {new TextDecoder(label);console.log("unexpected");}catch(error){console.log("label error");}}
class PoisonSource extends Uint8Array { override get length():number {throw new Error("poison");} override get buffer():ArrayBuffer {throw new Error("poison");} }
const buffer=new ArrayBuffer(8); const view=new DataView(buffer);
view.setUint8(2,65);view.setUint8(3,194);view.setUint8(4,162);view.setUint8(5,66);
const decoder=new TextDecoder();console.log(decoder.decode(new PoisonSource(buffer,2,4)),decoder.decode(new Int8Array(buffer,2,4)),decoder.decode(new DataView(buffer,2,4)));
const first=new Uint8Array([226]);console.log(decoder.decode(first,{stream:true}));first[0]=65;console.log(decoder.decode(new Uint8Array([130,172])));
for (const prior of [false,true]) {
 const d=new TextDecoder("utf8",{fatal:true});if(prior)console.log(d.decode(new Uint8Array([65]),{stream:true}));
 try{d.decode(new Uint8Array([65,255,66,225]),{stream:true});}catch(error){console.log("fatal");}
 console.log(d.decode(new Uint8Array([239,187,191,67]),{stream:true}).length,d.decode(),d.decode(new Uint8Array([239,187,191,68])));
}
