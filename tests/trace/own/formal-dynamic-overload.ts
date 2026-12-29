type Overloaded = { (x: number): number; (x: string): string };
const source: unknown = (x: number | string): number | string => x;
const dynamic = source as Overloaded;
console.log(dynamic(1));
