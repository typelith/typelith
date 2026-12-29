// A type parameter intersected with one object type in a generic body: the
// values are the object type's (Lapis `{ exitMode?: ExitMode; component: … } & P`); members of the object side are read
// through the intersection, the whole value flows on to code that expects P.
type Mode = "sync" | "async";

interface Labelled {
  readonly label: string;
}

function modeOf<P extends object>(props: { mode?: Mode } & P): Mode {
  return props.mode ?? "sync";
}

function render<P extends Labelled>(props: { mode?: Mode; count: number } & P, show: (p: P) => string): string {
  const inner: P = props;
  return `${modeOf(props)}:${props.count}:${show(inner)}:${props.label}`;
}

const a = { mode: "async" as Mode, count: 2, label: "A" };
console.log(render(a, (p) => p.label.toLowerCase()));
console.log(render({ count: 0, label: "B" }, (p) => p.label + "!"));

function keysOf<P extends object>(props: { id: number } & P): string {
  return Object.keys(props).join(",") + "/" + props.id;
}
console.log(keysOf({ id: 7, x: 1, y: true }));

class Widget<P extends Labelled> {
  readonly props: { visible: boolean } & P;
  constructor(props: { visible: boolean } & P) {
    this.props = props;
  }
  describe(): string {
    return (this.props.visible ? "shown " : "hidden ") + this.props.label;
  }
}
console.log(new Widget({ visible: true, label: "w1" }).describe(), new Widget({ visible: false, label: "w2", extra: 3 }).describe());
