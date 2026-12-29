const m=new Map<number,number>();m.set(1,7);
const keys=m.keys, values=m.values;
console.log(typeof keys,typeof values,m.size);
console.log(keys.call(m).next().value,values.call(m).next().value,m.size);
const s=new Set<number>();s.add(9);
const sk=s.keys,sv=s.values;
console.log(typeof sk,typeof sv,sk.call(s).next().value,sv.call(s).next().value,s.size);
