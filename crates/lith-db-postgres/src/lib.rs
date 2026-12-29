#![forbid(unsafe_code)]

lith::native_module!(name = "db_postgres", owner = "@typelith/db");

mod pg;
mod pg_conn;
mod error;
mod transport;
use transport::{Backend, Conn, Described, stream_rows};

lith_db::server!();
