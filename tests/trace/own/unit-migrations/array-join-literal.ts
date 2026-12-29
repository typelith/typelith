let a=[1,2];const read=a['join'];const ro:ReadonlyArray<number>=a;
console.log('literal',a['join']('|'),ro['join']('/'),read.call([3,4],':'),read===ro['join']);
let receivers=0,args=0;function receiver(v:unknown):number[]{receivers++;return v as number[];}function arg():string{args++;return ':';}
for(const v of [null,undefined]){try{receiver(v)['join'](arg());}catch(e){console.log('null literal',(e as Error).name,receivers,args);}}
console.log('saved literal',a['join']((a=[9],'|')),a['join']());
let b=[5,6];console.log('saved dot',b.join((b=[8],'-')),b.join());
