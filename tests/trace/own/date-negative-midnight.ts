for (const t of [-86400000, -2208988800000, -8640000000000000]) {
  const d = new Date(t);
  console.log(d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
  console.log(Object.is(d.getUTCHours(), -0), Object.is(d.getUTCMilliseconds(), -0));
}
const sunday = new Date(-345600000);
console.log(sunday.getUTCDay(), Object.is(sunday.getUTCDay(), -0));
