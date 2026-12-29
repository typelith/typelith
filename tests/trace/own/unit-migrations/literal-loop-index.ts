const a:unknown[]=[1,2,3,4];const alias=a;
function run():void {
 for(let i=0;i<4;i++){if(i===1)continue;console.log('direct',i,a[i]);if(i===2)a.length=1;}
 for(let i=0;i<3;i++){for(let j=0;j<2;j++)console.log('nested',i,j,a[i],a[j]);}
 const i=0.5;for(let i=0;i<2;i++)console.log('shadow',a[i]);console.log('outer',a[i]);
 for(let i=0;i<2;i++){console.log('write',a[i]);i=0.5;console.log(a[i]);break;}
 for(let i=0;i<2;i++){const f=()=>{i=0.5;};f();console.log('capture',a[i]);break;}
 for(let i=0;i<0;i++)console.log('zero',a[i]);
 for(let i=0;i<2147483647;i++){console.log('max',a[i]);break;}
 for(let i=0;i<2147483648;i++){i=2147483647.5;console.log('wide',a[i]);break;}
 for(let i=0;i<2;i++){try{console.log('try',a[i]);}finally{i=0.5;}break;}
 outer:for(let i=0;i<2;i++){for(let j=0;j<2;j++){console.log('cross',a[i],a[j]);continue outer;}}
 console.log('alias',a===alias,a.length);
}
run();
