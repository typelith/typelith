interface NavigationEventMap {
  focus: { route: string };
  blur: { elapsed: number };
}
function dispatch<K extends keyof NavigationEventMap>(
  key: K, event: NavigationEventMap[K], listener: (e: NavigationEventMap[K]) => void,
): void {
  console.log(key);
  listener(event);
}
dispatch("focus", { route: "home" }, e => console.log(e.route));
dispatch("blur", { elapsed: 7 }, e => console.log(e.elapsed));
