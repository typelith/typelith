# @typelith/bindgen-dbus

Shared helpers for Linux modules that call D-Bus over `dbus` of `lith:ffi`: lazy shared connections, signal loops, `PlatformError` mapping, XDG desktop portal requests and service identity.

## Install

```sh
npm install @typelith/bindgen-dbus@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

The generated module imports `lith:ffi`, which a project opens in `compilerOptions.lib`. Add to the options of `lith init`:

```json
// tsconfig.json
{
  "compilerOptions": { "lib": ["esnext", "lith.web", "lith", "lith.ffi"] }
}
```

A package that other projects install has `"lith": { "ffi": true }` in its `package.json` instead.

Describe the interface:

```xml
<!-- peer.xml -->
<node>
  <interface name="org.freedesktop.DBus.Peer">
    <method name="GetMachineId">
      <arg name="machine_uuid" type="s" direction="out"/>
    </method>
  </interface>
</node>
```

Generate the module, and import it:

```sh
lith bindgen dbus peer.xml --roots Peer -o src/peer
```

```ts
// src/main.ts
import { sessionBus } from "@typelith/bindgen-dbus/bus";
import { Peer } from "./peer/linux.gen.js";

const bus = await sessionBus();
const peer = new Peer(bus, "org.freedesktop.DBus", "/org/freedesktop/DBus");
console.log((await peer.getMachineId()).length > 0);
```

It asks the session bus for the ID of the machine and prints `true`.

## Platforms

Linux. More: [FFI and bindgen](https://github.com/typelith/typelith/blob/main/docs/toolchain/ffi-and-bindgen.md#lith-bindgen).
