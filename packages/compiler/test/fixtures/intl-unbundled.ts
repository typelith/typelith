const format = (locale: string | string[]): string => new Intl.NumberFormat(locale).format(1234.5);
console.log(format("en-US"), format([]), format(["de", "en"]), Intl.NumberFormat.supportedLocalesOf("fr").length);
console.error("--");
console.log(format("de-DE"), format("de-AT"), new Date(0).toLocaleDateString("de-DE", { timeZone: "UTC" }), format(["fr", "it"]));
