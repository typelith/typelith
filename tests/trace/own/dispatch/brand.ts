class Brand {
  static before = #token in Brand;
  static #token: number | undefined;
  static after = #token in Brand;
}
console.log(Brand.before, Brand.after);
