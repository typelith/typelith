// A regex with more than 192 cases (flat dispatch layout of the matcher): 100 alternatives with
// captures inside a loop, then a lookahead.
const re = /(?:aa(y)?|ba(x)?|ca(x)?|da(y)?|ea(x)?|fa(x)?|ga(y)?|ha(x)?|ia(x)?|ja(y)?|ka(x)?|la(x)?|ma(y)?|na(x)?|oa(x)?|pa(y)?|qa(x)?|ra(x)?|sa(y)?|ta(x)?|ua(x)?|va(y)?|wa(x)?|xa(x)?|ya(y)?|za(x)?|ab(x)?|bb(y)?|cb(x)?|db(x)?|eb(y)?|fb(x)?|gb(x)?|hb(y)?|ib(x)?|jb(x)?|kb(y)?|lb(x)?|mb(x)?|nb(y)?|ob(x)?|pb(x)?|qb(y)?|rb(x)?|sb(x)?|tb(y)?|ub(x)?|vb(x)?|wb(y)?|xb(x)?|yb(x)?|zb(y)?|ac(x)?|bc(x)?|cc(y)?|dc(x)?|ec(x)?|fc(y)?|gc(x)?|hc(x)?|ic(y)?|jc(x)?|kc(x)?|lc(y)?|mc(x)?|nc(x)?|oc(y)?|pc(x)?|qc(x)?|rc(y)?|sc(x)?|tc(x)?|uc(y)?|vc(x)?|wc(x)?|xc(y)?|yc(x)?|zc(x)?|ad(y)?|bd(x)?|cd(x)?|dd(y)?|ed(x)?|fd(x)?|gd(y)?|hd(x)?|id(x)?|jd(y)?|kd(x)?|ld(x)?|md(y)?|nd(x)?|od(x)?|pd(y)?|qd(x)?|rd(x)?|sd(y)?|td(x)?|ud(x)?|vd(y)?)+(?=c|$)/g;
for (const s of ["zzzqbc", "aaybaxcax!", "qbqbyqbxc", "zbyaay", "nope", "adydbx"]) {
  re.lastIndex = 0;
  const m = re.exec(s);
  console.log(m === null ? "null" : JSON.stringify(m), re.lastIndex);
}
