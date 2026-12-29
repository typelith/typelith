// End-to-end over SQLite (e2e-sqlite.test.mjs): `lith db gen` writes .lith/gen/db/app.ts, this program imports it as #db/app.
import { open } from "@typelith/db/sqlite";
import {
  addPost, createUser, findByNames, getUser, listUsers, postsWithAuthors, schema, setEmail, touch, userStats, usersWithLatestPost,
} from "#db/app";
import type { UserId } from "./db-types.ts";

const db = await open(":memory:", { schema });
const ada = await db.single(createUser({ name: "ada", email: "ada@example.com", prefs: JSON.stringify({ theme: "dark", fontSize: 14 }) }));
const bob = await db.single(createUser({ name: "bob", email: null, prefs: null }));
const id: UserId = ada.id;
console.log("ids", id, bob.id);
await db.execute(setEmail({ email: "bob@example.com", id: bob.id }));
await db.execute(touch({ when: new Date("2026-01-02T03:04:05.000Z"), id: ada.id }));
const u = await db.single(getUser({ id: ada.id }));
console.log("user", u.id, u.name, u.email, u.score, u.visits, u.active, u.created.toISOString(), u.avatar, u.prefs?.theme, u.prefs?.fontSize);
const b = await db.first(getUser({ id: bob.id }));
console.log("bob", b?.email, b?.prefs);
console.log("missing", await db.first(getUser({ id: 99 })));
const toJson = (value: unknown): string => JSON.stringify(value, (_, v) => typeof v === "bigint" ? v.toString() : v);
console.log("page", toJson(await db.query(listUsers({ limit: 1, offset: 1 }))));
console.log("names", toJson(await db.query(findByNames({ a: "ADA", b: "bob" }))));
await db.execute(addPost({ userId: ada.id, title: "hello", body: null }));
await db.execute(addPost({ userId: ada.id, title: "again", body: "text" }));
console.log("posts", toJson(await db.query(postsWithAuthors())));
console.log("latest", toJson(await db.query(usersWithLatestPost({ active: true }))));
console.log("stats", toJson(await db.single(userStats())));
await db.close();
console.log("done");
