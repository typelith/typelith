for (const id of ["buddhist", "chinese", "coptic", "ethiopic", "hebrew", "indian", "japanese", "persian", "roc"]) {
  const date = new Temporal.PlainDate(2024, 2, 29, id);
  const next = date.add({ months: 1 });
  console.log(id, date.year, date.monthCode, date.day, date.daysInMonth, next.toString(), next.monthCode);
}
