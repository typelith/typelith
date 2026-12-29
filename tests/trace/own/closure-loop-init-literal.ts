// Object literal members (class expressions that capture locals are rejected by the subset, TSS1010) created in a `for (let ...)` initializer capture the INITIAL binding
// (CreatePerIterationEnvironment copies after the initializer, before the first test), so later writes to the
// iteration binding must not be visible through them.
function objectGetter(): void {
  let o: { get(): number } | undefined;
  for (let i = 0, h = (o = { get() { return i; } }); (i += 1) < 2;) {}
  console.log("obj-method", o!.get());
}

function objectAccessor(): void {
  let o: { readonly v: number } | undefined;
  for (let i = 0, h = (o = { get v() { return i; } }); (i += 1) < 3;) {}
  console.log("obj-getter", o!.v);
}

// A literal member in the test clause sees the iteration binding of that iteration.
function testClause(): void {
  const objs: { get(): number }[] = [];
  for (let i = 0; (objs.push({ get() { return i; } }), i < 2); i++) {}
  console.log("test-literal", objs[0]!.get(), objs[1]!.get(), objs[2]!.get());
}

// A literal member in the update clause lives in the NEW environment: the increment that follows is visible.
function updateClause(): void {
  const objs: { get(): number }[] = [];
  for (let i = 0; i < 3; objs.push({ get() { return i; } }), i++) {}
  console.log("update-literal", objs[0]!.get(), objs[1]!.get(), objs[2]!.get());
}

// Body-level literal members, written in the body after creation.
function bodyClause(): void {
  const objs: { get(): number }[] = [];
  for (let i = 0; i < 3; i++) {
    objs.push({ get() { return i; } });
    i += 0;
  }
  console.log("body-literal", objs[0]!.get(), objs[1]!.get(), objs[2]!.get());
}
objectGetter();
objectAccessor();
testClause();
updateClause();
bodyClause();
