import { View, Text, Input, Scroll, For, Show } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal, computed, type Signal } from "@lapisui/core/signals";

export class TodoItem {
  readonly id: number;
  readonly title: string;
  readonly done: Signal<boolean>;

  constructor(id: number, title: string, done: boolean) {
    this.id = id;
    this.title = title;
    this.done = signal(done);
  }
}

function sanitizeField(s: string): string {
  return s.replaceAll("\t", " ").replaceAll("\n", " ").replaceAll("\r", " ").trim();
}

export function serializeTodos(items: readonly TodoItem[]): string {
  const lines: string[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    lines.push((it.done.value ? "1" : "0") + "\t" + String(it.id) + "\t" + sanitizeField(it.title));
  }
  return lines.join("\n");
}

export function deserializeTodos(raw: string): TodoItem[] {
  const out: TodoItem[] = [];
  if (raw === "") return out;
  const lines = raw.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line === "") continue;
    const t1 = line.indexOf("\t");
    if (t1 < 0) continue;
    const t2 = line.indexOf("\t", t1 + 1);
    if (t2 < 0) continue;
    const done = line.slice(0, t1) === "1";
    const id = Number(line.slice(t1 + 1, t2));
    const title = line.slice(t2 + 1);
    if (title !== "") {
      out.push(new TodoItem(Number.isFinite(id) && id > 0 ? id : i + 1, title, done));
    }
  }
  return out;
}

export class TodoController {
  readonly items = signal<readonly TodoItem[]>([]);
  readonly filter = signal<string>("all");
  readonly hapticsTriggered = signal<number>(0);

  readonly remainingCount = computed((): number => {
    const list = this.items.value;
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      if (!list[i]!.done.value) n++;
    }
    return n;
  });

  readonly completedCount = computed((): number => {
    const list = this.items.value;
    return list.length - this.remainingCount.value;
  });

  readonly visibleItems = computed((): readonly TodoItem[] => {
    const list = this.items.value;
    const f = this.filter.value;
    if (f === "all") return list;
    const wantDone = f === "done";
    const out: TodoItem[] = [];
    for (let i = 0; i < list.length; i++) {
      const it = list[i]!;
      if (it.done.value === wantDone) out.push(it);
    }
    return out;
  });

  #nextId = 1;
  readonly draft = signal("");
  readonly save: (data: string) => void;
  readonly feedback: ((style: number) => void) | null;

  constructor(raw: string | null, save: (data: string) => void, feedback: ((style: number) => void) | null) {
    this.save = save;
    this.feedback = feedback;
    // null: there is no file yet. An empty list that was saved stays empty.
    const saved = deserializeTodos(raw ?? "");
    if (raw !== null) {
      let maxId = 0;
      for (let i = 0; i < saved.length; i++) {
        if (saved[i]!.id > maxId) maxId = saved[i]!.id;
      }
      this.#nextId = maxId + 1;
      this.items.value = saved;
    } else {
      this.items.value = [
        new TodoItem(1, "Wire up Lapis v2 + Metal rendering", true),
        new TodoItem(2, "Save the todo list", false),
        new TodoItem(3, "Add todos through a Lapis input", false),
      ];
      this.#nextId = 4;
      this.save(serializeTodos(this.items.value));
    }
  }

  notify(style: number): void {
    if (this.feedback !== null) {
      this.feedback(style);
      this.hapticsTriggered.value++;
    }
  }

  persist(): void {
    this.save(serializeTodos(this.items.value));
  }

  add(title: string): void {
    const clean = sanitizeField(title);
    if (clean === "") return;
    const next = [...this.items.value, new TodoItem(this.#nextId++, clean, false)];
    this.items.value = next;
    this.persist();
    this.notify(0);
  }

  toggle(id: number): void {
    const cur = this.items.value;
    for (let i = 0; i < cur.length; i++) {
      const it = cur[i]!;
      if (it.id === id) {
        it.done.value = !it.done.value;
        break;
      }
    }
    this.persist();
    this.notify(1);
  }

  remove(id: number): void {
    const cur = this.items.value;
    const next: TodoItem[] = [];
    for (let i = 0; i < cur.length; i++) {
      const it = cur[i]!;
      if (it.id !== id) next.push(it);
    }
    this.items.value = next;
    this.persist();
    this.notify(0);
  }

  clearCompleted(): void {
    const cur = this.items.value;
    const next: TodoItem[] = [];
    for (let i = 0; i < cur.length; i++) {
      const it = cur[i]!;
      if (!it.done.value) next.push(it);
    }
    this.items.value = next;
    this.persist();
    this.notify(2);
  }
}

function TodoRow(props: {
  item: TodoItem;
  ctrl: TodoController;
}) {
  const item = props.item;
  const ctrl = props.ctrl;
  return (
    <View class="flex flex-row items-center gap-3 px-4 py-3 bg-white rounded-xl border border-slate-200">
      <Button
        onClick={() => ctrl.toggle(item.id)}
        class={item.done.value
          ? "w-7 h-7 rounded-full bg-indigo-600 items-center justify-center"
          : "w-7 h-7 rounded-full border-2 border-slate-300 bg-white items-center justify-center"}
      >
        <Text class={item.done.value ? "text-xs font-bold text-white" : "text-xs text-slate-300"}>
          {item.done.value ? "✓" : "○"}
        </Text>
      </Button>
      <Text class={item.done.value ? "grow text-base text-slate-400" : "grow text-base text-slate-900"}>
        {item.title}
      </Text>
      <Button
        onClick={() => ctrl.remove(item.id)}
        class="px-2 py-1 rounded bg-slate-100"
      >
        <Text class="text-xs text-slate-500">Delete</Text>
      </Button>
    </View>
  );
}

export function TodoApp(ctrl: TodoController) {
  return (
    <View
      class="flex flex-col w-full h-full bg-slate-50 pt-safe pb-safe"
    >
      <View class="flex flex-row items-center justify-between px-4 pb-3 bg-white border border-slate-200">
        <View class="flex flex-col gap-1">
          <Text class="text-2xl font-bold text-slate-900">TodoList</Text>
          <Text class="text-xs text-slate-500">
            {ctrl.remainingCount.value + " left · " + ctrl.items.value.length + " total"}
          </Text>
        </View>
        <View class="flex flex-row gap-2">
          <Button
            onClick={() => ctrl.add("Quick todo #" + (ctrl.items.value.length + 1))}
            class="px-3 py-1.5 rounded-lg bg-indigo-600"
          >
            <Text class="text-xs font-semibold text-white">+ Quick</Text>
          </Button>
          <Button
            onClick={() => ctrl.clearCompleted()}
            class="px-3 py-1.5 rounded-lg bg-slate-100"
          >
            <Text class="text-xs text-slate-700">Clear done</Text>
          </Button>
        </View>
      </View>

      <View class="flex flex-row gap-2 px-4 py-2.5 bg-white border border-slate-100">
        <Button
          onClick={() => (ctrl.filter.value = "all")}
          class={ctrl.filter.value === "all"
            ? "px-3 py-1.5 rounded-full bg-indigo-600"
            : "px-3 py-1.5 rounded-full bg-slate-100"}
        >
          <Text class={ctrl.filter.value === "all" ? "text-xs font-semibold text-white" : "text-xs text-slate-700"}>
            All
          </Text>
        </Button>
        <Button
          onClick={() => (ctrl.filter.value = "active")}
          class={ctrl.filter.value === "active"
            ? "px-3 py-1.5 rounded-full bg-indigo-600"
            : "px-3 py-1.5 rounded-full bg-slate-100"}
        >
          <Text class={ctrl.filter.value === "active" ? "text-xs font-semibold text-white" : "text-xs text-slate-700"}>
            Active
          </Text>
        </Button>
        <Button
          onClick={() => (ctrl.filter.value = "done")}
          class={ctrl.filter.value === "done"
            ? "px-3 py-1.5 rounded-full bg-indigo-600"
            : "px-3 py-1.5 rounded-full bg-slate-100"}
        >
          <Text class={ctrl.filter.value === "done" ? "text-xs font-semibold text-white" : "text-xs text-slate-700"}>
            Done
          </Text>
        </Button>
      </View>

      <Scroll class="grow px-4 py-3">
        <View class="flex flex-col gap-2.5 pb-6">
          <For each={ctrl.visibleItems.value}>
            {(item) => <TodoRow item={item} ctrl={ctrl} />}
          </For>
          <Show when={ctrl.visibleItems.value.length === 0}>
            {() => (
              <View class="flex py-12 items-center justify-center">
                <Text class="text-sm text-slate-400">No todos yet, add one in the input below</Text>
              </View>
            )}
          </Show>
        </View>
      </Scroll>
      <View class="flex flex-row gap-2 p-4 bg-white">
        <Input class="grow h-12 rounded-lg bg-slate-100 px-3" value={ctrl.draft.value}
          placeholder="New todo" onInput={e => (ctrl.draft.value = e.currentTarget.value)} />
        <Button class="flex px-4 rounded-lg bg-indigo-600 justify-center" onClick={() => {
          ctrl.add(ctrl.draft.value);
          ctrl.draft.value = "";
        }}><Text class="text-white">Add</Text></Button>
      </View>
    </View>
  );
}
