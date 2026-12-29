type P={x:number;y:number};let trace="";const a={x:1,y:2};
class Use{echo(x:number):number{trace+="e";a.x+=1;return x;}}const u=new Use();
function combined(p:P,n:number):number{const x=p.x;const y=p.y;if(n<7)return u.echo(n+1)+x+y;return u.echo(n+1)+p.x+p.y;}
console.log(combined(a,2),trace,a.x);a.x=9;console.log(combined(a,2147483647),trace,a.x);
