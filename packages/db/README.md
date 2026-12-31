# @typelith/db

Typed SQL: `.sql` queries become TypeScript functions, with built-in SQLite and pluggable server drivers.

## Install

```sh
npm install @typelith/db@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

```ts
// src/main.ts
import { defineSchema } from "@typelith/db";
import { openSync } from "@typelith/db/sqlite";

const schema = defineSchema({ dialect: "sqlite", migrations: [{ version: 1, name: "init", sql: "create table notes (id integer primary key, body text not null);\n" }] });
const db = openSync("./notes.sqlite", { schema });
db.close();
console.log("opened");
```

It prints `opened`. [Databases](https://github.com/typelith/typelith/blob/main/docs/standard-library/db.md) describes query files and `lith db gen`.

## Platforms

SQLite from npm is built and run on Linux and macOS. The Web has no SQLite. Android, iOS and Windows are not tested from npm.
