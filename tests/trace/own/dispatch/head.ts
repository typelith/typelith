let reader!: { readonly value: number };
for (const item of (reader = { get value(): number { return item; } }, [42])) {
  console.log(item);
}
try { console.log(reader.value); } catch (error) { console.log(error instanceof ReferenceError); }
