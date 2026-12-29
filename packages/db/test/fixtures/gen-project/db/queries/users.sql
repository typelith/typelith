-- Users.

-- name: getUser
select id as "id: UserId", name, email, score, visits, active, created, avatar, prefs as "prefs: Settings"
from users where id = :id;

-- name: listUsers
select id as "id: UserId", name from users order by id limit :limit offset :offset;

-- name: createUser
insert into users (name, email, prefs) values (:name, :email, :prefs) returning id as "id: UserId";

-- name: setEmail
update users set email = :email where id = :id;

-- name: findByNames
select id, name from users where name in (:a, :b) or lower(name) = lower(:a) order by id;

-- name: userStats
select count(*) as users, max(score) as best, sum(visits) as "visits!", group_concat(name, ',') as names from users;

-- name: touch
-- param: when Date
update users set visits = visits + 1, created = :when where id = :id;

-- name: rawPrefs
select prefs from users where id = :id;
