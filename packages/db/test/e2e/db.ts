// Hand-written stand-in for a generated `.lith/gen/db/app.ts` (the generated form is covered by gen.test.mjs and by the gen-project run in e2e-sqlite.test.mjs).
import { defineSchema, query, type Cell, type RowReader } from "@typelith/db";

export const schema = defineSchema({
  dialect: "sqlite",
  migrations: [
    {
      version: 1, name: "init",
      sql: "create table users (\n  id integer primary key,\n  name text not null unique,\n  email text unique,\n  score real not null default 0,\n" +
        "  active integer not null default 1 check (active in (0, 1)),\n  born text,\n  avatar blob\n);\n",
    },
    { version: 2, name: "posts", sql: "create table posts (id integer primary key, user_id integer not null references users (id), title text not null check (length(title) > 0));\n" },
    { version: 3, name: "loose", sql: "create table loose (k integer primary key, v);\ncreate table nums (n integer);\n" },
  ],
});

export interface UserRow { id: number; name: string; email: string | null; score: number; active: boolean; born: Date | null; avatar: Uint8Array | null }
const decodeUser = (r: RowReader): UserRow => ({
  id: r.int(0), name: r.text(1), email: r.textOrNull(2), score: r.real(3), active: r.bool(4), born: r.dateOrNull(5), avatar: r.blobOrNull(6),
});

export const getUser = query<{ id: number }, UserRow>("getUser",
  { sqlite: "select id, name, email, score, active, born, avatar from users where id = ?" }, ["id"], decodeUser);

export interface NameRow { id: number; name: string }
const decodeName = (r: RowReader): NameRow => ({ id: r.int(0), name: r.text(1) });

export const allUsers = query<void, NameRow>("allUsers", { sqlite: "select id, name from users order by id" }, [], decodeName);

export const usersAbove = query<{ min: number }, NameRow>("usersAbove",
  { named: "select id, name from users where score > :min order by id" }, ["min"], decodeName);

export interface IdRow { id: number }
export const createUser = query<{ name: string; email: string | null }, IdRow>("createUser",
  { named: "insert into users (name, email) values (:name, :email) returning id" }, ["name", "email"], (r) => ({ id: r.int(0) }));

export const createFull = query<{ name: string; email: string | null; score: number; active: boolean; born: Date | null; avatar: Uint8Array | null }, IdRow>("createFull",
  { named: "insert into users (name, email, score, active, born, avatar) values (:name, :email, :score, :active, :born, :avatar) returning id" },
  ["name", "email", "score", "active", "born", "avatar"], (r) => ({ id: r.int(0) }));

export const setScore = query<{ id: number; score: number }, never>("setScore",
  { sqlite: "update users set score = ? where id = ?" }, ["score", "id"], null);

export const setActive = query<{ id: number; active: number }, never>("setActive",
  { sqlite: "update users set active = ? where id = ?" }, ["active", "id"], null);

export const addPost = query<{ userId: number; title: string }, never>("addPost",
  { sqlite: "insert into posts (user_id, title) values (?, ?)" }, ["userId", "title"], null);

export interface CountRow { n: number }
export const countUsers = query<void, CountRow>("countUsers", { sqlite: "select count(*) from users" }, [], (r) => ({ n: r.int(0) }));

export interface LooseRow { k: number; v: Cell }
export const allLoose = query<void, LooseRow>("allLoose", { sqlite: "select k, v from loose order by k" }, [], (r) => ({ k: r.int(0), v: r.cell(1) }));

export const addLoose = query<{ v: string | number | Uint8Array | null }, never>("addLoose", { sqlite: "insert into loose (v) values (?)" }, ["v"], null);

export interface NumRow { n: number }
export const allNums = query<void, NumRow>("allNums", { sqlite: "select n from nums order by rowid" }, [], (r) => ({ n: r.int(0) }));

export const series = query<{ count: number }, NumRow>("series",
  { sqlite: "with recursive s(n) as (select 1 union all select n + 1 from s where n < ?) select n from s" }, ["count"], (r) => ({ n: r.int(0) }));
