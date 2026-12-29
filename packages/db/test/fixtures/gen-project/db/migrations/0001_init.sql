create table users (
  id integer primary key,
  name text not null unique,
  email text,
  score real not null default 0,
  visits bigint not null default 0,
  active boolean not null default 1,
  created datetime not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  avatar blob,
  prefs json
);
