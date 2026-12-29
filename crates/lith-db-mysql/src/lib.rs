#![forbid(unsafe_code)]

lith::native_module!(name = "db_mysql", owner = "@typelith/db");

mod mysql;
mod error;
mod transport;
use transport::{Backend, Conn, Described, stream_rows};

lith_db::server!();
