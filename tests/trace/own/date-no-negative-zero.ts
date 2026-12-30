// A time value and an offset are never -0.
const zero = (n: number): string => Object.is(n, -0) ? "-0" : String(n);
const d = new Date(-0);
console.log(zero(d.getTime()), zero(new Date(-0.5).getTime()), zero(new Date(-0.9999).valueOf()), zero(d.setTime(-0)), zero(d.setMilliseconds(-0)), zero(d.setUTCMilliseconds(-0.4)));
console.log(zero(new Date(1970, 0, 1, 0, 0, 0, -0).getTime()), zero(Date.UTC(1970, 0, 1, 0, 0, 0, -0)), zero(new Date(0).getTimezoneOffset()), zero(new Date(NaN).getTimezoneOffset()));
