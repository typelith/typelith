// Classes as values, Preact / React shaped: `h(type, props)` takes a component class or a function component;
// render tells them apart at run time with a static marker (`"isComponent" in type`, structural discrimination),
// constructs class components through the value (`new type(props)`), and keeps instances keyed by their class.

type Props = { title: string; n: number };
type VNode = { tag: string; text: string; kids: VNode[] };

class Component {
  static isComponent = true;
  static instances = 0;
  props: Props;
  constructor(props: Props) {
    this.props = props;
    Component.instances++;
  }
  render(): VNode {
    return { tag: "div", text: this.props.title, kids: [] };
  }
}

class Counter extends Component {
  static override isComponent = true;
  count: number;
  constructor(props: Props) {
    super(props);
    this.count = props.n * 2;
  }
  override render(): VNode {
    return { tag: "span", text: `${this.props.title}=${this.count}`, kids: [] };
  }
}

class List extends Component {
  override render(): VNode {
    const kids: VNode[] = [];
    for (let i = 0; i < this.props.n; i++) kids.push(h(i % 2 === 0 ? Counter : Label, { title: `item${i}`, n: i }));
    return { tag: "ul", text: this.props.title, kids };
  }
}

type FunctionComponent = (props: Props) => VNode;
type ComponentType = typeof Component | FunctionComponent;

const Label: FunctionComponent = (props) => ({ tag: "b", text: props.title.toUpperCase(), kids: [] });

const mounted = new Map<typeof Component, number>();

function h(type: ComponentType, props: Props): VNode {
  if ("isComponent" in type) {
    mounted.set(type, (mounted.get(type) ?? 0) + 1);
    const inst = new type(props);
    return inst.render();
  }
  return type(props);
}

function show(v: VNode, depth: number): string {
  let s = `${" ".repeat(depth)}<${v.tag}>${v.text}\n`;
  for (const k of v.kids) s += show(k, depth + 1);
  return s;
}

function render(type: ComponentType, title: string, n: number): string {
  return show(h(type, { title, n }), 0);
}

console.log(render(List, "list", 4));
console.log(render(Counter, "solo", 21));
console.log(render(Label, "fn", 0));
console.log(render(Component, "plain", 0));
console.log(Component.instances);
const names: string[] = [];
for (const [k, v] of mounted) names.push(`${k.name}:${v}:${k === Counter}`);
console.log(names.join(" "));
console.log(typeof Counter, typeof Label, "isComponent" in Counter, Counter.isComponent);
