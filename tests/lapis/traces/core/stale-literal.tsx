import { Text, View } from "@lapisui/core";
import { renderNativeTest } from "@lapisui/core/native-test";
// A field that TypeScript takes for "idle" after the assignment, although `go` has changed it, reaches components as it is: through a
// declared prop, an inferred type argument, a callback of the same component, and an inferred result.
type S = "idle" | "busy";
class Task {
    state: S = "idle";
    go(): void { this.state = "busy"; }
    status() { this.state = "idle"; this.go(); return this.state; }
}
const seen: string[] = [];
function Plain(props: { state: S; }) {
    seen.push("plain " + props.state);
    return <Text>{props.state}</Text>;
}
function Generic<T>(props: { value: T; text: (value: T) => string; }) {
    seen.push("generic " + props.text(props.value));
    return <Text>{props.text(props.value)}</Text>;
}
function App() {
    const task = new Task();
    task.state = "idle";
    task.go();
    return <View>
        <Plain state={task.state} />
        <Generic value={task.state} text={(v) => v + "!"} />
        <Generic value={task.status()} text={(v) => v + "?"} />
        <Text>{task.state}</Text>
    </View>;
}
renderNativeTest(App);
for (const line of seen) console.log(line);
