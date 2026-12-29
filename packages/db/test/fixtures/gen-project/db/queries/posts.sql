-- name: addPost
insert into posts (user_id, title, body) values (:userId, :title, :body);

-- name: postsWithAuthors
select p.id, p.title, u.name as author, u.email
from posts p join users u on u.id = p.user_id
order by p.id;

-- name: usersWithLatestPost
select u.name, p.title as "title?", p.id as post
from users u left join posts p on p.user_id = u.id
where u.active = :active
order by u.id, p.id;
