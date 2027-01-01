// Package entries and the final manifest use the same grammar. Merging can also expose conflicts between entries.
export function androidPermission(permission: string): RegExpExecArray {
  const match = /^([\w.]+)(?::(maxSdkVersion|usesPermissionFlags)=(\w+))?$/.exec(permission);
  if (!match || (match[2] === "maxSdkVersion" && !/^\d+$/.test(match[3]!))) throw new Error("invalid permission " + permission);
  return match;
}

export function androidQuery(q: string): { kind: string; name: string } {
  const [kind, name, extra] = q.split(":");
  if (!name || !name.trim() || extra !== undefined || (kind !== "action" && kind !== "package")) throw new Error("invalid query " + q);
  return { kind, name };
}

export function androidComponents(components: readonly string[]) {
  // Components: `kind:name` or `kind:name:attr=val;...` (kinds: service, activity, receiver, provider).
  // Entries sharing (kind, name) merge so subentries can add actions / exported without duplicate manifest tags.
  const comps = new Map<string, { kind: string; name: string; exported: boolean; authorities?: string; permission?: string; process?: string; backgroundTasks?: boolean; grantUriPermissions: boolean; actions: string[]; foregroundTypes: string[] }>();
  for (const component of components) {
    const first = component.indexOf(":");
    if (first <= 0) throw new Error("invalid component " + component);
    const kind = component.slice(0, first);
    if (!["service", "activity", "receiver", "provider"].includes(kind)) throw new Error("invalid component " + component);
    const rest = component.slice(first + 1);
    const second = rest.indexOf(":");
    const name = second < 0 ? rest : rest.slice(0, second);
    if (!name || !/^[\w.$]+$/.test(name)) throw new Error("invalid component " + component);
    const key = `${kind}:${name}`;
    const entry = comps.get(key) ?? { kind, name, exported: false, grantUriPermissions: false, actions: [], foregroundTypes: [] };
    if (second >= 0) {
      const opts = rest.slice(second + 1);
      if (!opts) throw new Error("invalid component " + component);
      for (const pair of opts.split(";")) {
        const eq = pair.indexOf("=");
        if (eq <= 0) throw new Error("invalid component " + component);
        const k = pair.slice(0, eq);
        const v = pair.slice(eq + 1);
        if (k === "exported" && (v === "true" || v === "false")) entry.exported = entry.exported || v === "true";
        else if (k === "authorities" && kind === "provider" && v) entry.authorities = v;
        else if (k === "permission" && v) entry.permission = v;
        else if (k === "process" && /^:?[A-Za-z_]\w*(\.\w+)*$/.test(v) && (!entry.process || entry.process === v)) entry.process = v;
        else if (k === "backgroundTasks" && kind === "service" && v === "true") entry.backgroundTasks = true;
        else if (k === "grantUriPermissions" && kind === "provider" && (v === "true" || v === "false")) entry.grantUriPermissions = entry.grantUriPermissions || v === "true";
        else if (k === "foregroundServiceType" && kind === "service" && /^\w+$/.test(v)) { if (!entry.foregroundTypes.includes(v)) entry.foregroundTypes.push(v); }
        else if (k === "action" && v) { if (!entry.actions.includes(v)) entry.actions.push(v); }
        else throw new Error("invalid component " + component);
      }
    }
    if (kind === "provider" && !entry.authorities) throw new Error("provider component requires authorities: " + component);
    comps.set(key, entry);
  }
  for (const c of comps.values()) if (c.backgroundTasks && (c.permission !== "android.permission.BIND_JOB_SERVICE" || c.process !== ":task")) {
    throw new Error("invalid background task service");
  }
  return comps.values();
}
