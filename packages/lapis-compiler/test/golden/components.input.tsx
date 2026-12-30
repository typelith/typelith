import { View, Text, Button } from '@lapisui/core';
import { Show, For } from '@lapisui/core';
function Item({ title: label, count = 1, ...rest }: Props) {
  const snapshot = {label};
  return <View {...rest} class="flex-row"><Text>{label}: {count}</Text><Button onClick={save}>Go &amp; stop</Button></View>;
}
const App = () => <><Show when={state.open}><Item title={state.title}/></Show><For each={items}>{(item: Item) => <Text>{item.name}</Text>}</For></>;
