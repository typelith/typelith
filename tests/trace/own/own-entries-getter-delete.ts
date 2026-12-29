type Source = { readonly first: number; staticKey?: number | undefined; extra?: number | undefined; tail?: number };

function source(mode: number): Source {
  const obj: Source = {
    get first(): number {
      if (mode === 0) delete obj.staticKey;
      else if (mode === 1) delete obj.extra;
      else obj.extra = undefined;
      return 1;
    },
    staticKey: 2 as number | undefined,
  };
  // Optional properties omitted from the literal are added to the ext table.
  obj.extra = 3;
  obj.tail = 4;
  return obj;
}

for (let mode = 0; mode < 3; mode++) {
  console.log(JSON.stringify(Object.entries(source(mode))));
  console.log(JSON.stringify(Object.values(source(mode))));
  const copy = { ...source(mode) };
  console.log(Object.keys(copy).join(","), JSON.stringify(copy));
  console.log(JSON.stringify(source(mode)));
}
