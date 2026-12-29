// Checker diagnostics remain visible on these operations.
class NoJoin extends Int8Array{
 // @ts-ignore Intentional noncallable join override; only the TS member compatibility diagnostic is ignored.
 override get join():undefined{return undefined;}
}
console.log('tag', new NoJoin([255]).toString());
