// A key that a program computes never reaches a member that the library keeps for itself, whatever its text is.
type Loose = Record<string, unknown>;
const T = "@\x02table";
const t = (name: string, f: () => unknown): void => { console.log(name, JSON.stringify(f())); };
const map = (): Map<number, number> => new Map([[1, 2]]);
t("read", () => (map() as unknown as Loose)[T] === undefined);
t("in", () => T in map());
t("in, a literal", () => "@\x02table" in map());
t("has", () => Reflect.has(map(), "@\x02table"));
t("get", () => (Reflect.get(map(), "@\x02table") as unknown) === undefined);
t("hasOwn", () => Object.hasOwn(map(), "@\x02table"));
t("write", () => { const m = map(); (m as unknown as Loose)[T] = 1; return [m.size, m.get(1), (m as unknown as Loose)[T]]; });
t("delete", () => { const m = map(); delete (m as unknown as Loose)[T]; return m.get(1); });
t("symbol", () => { const a = [1, 2]; (a as unknown as Loose)["@\x01" + "iterator"] = 1; return [...a].length; });
t("spread", () => { const d: Loose = {}; d[T] = 1; return { ...d }; });
