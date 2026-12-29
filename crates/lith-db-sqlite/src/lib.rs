#![forbid(unsafe_code)]

use lith_db::{batch, bind};
lith::native_module!(name = "db_sqlite", owner = "@typelith/db");

pub mod sqlite;

#[cfg(target_vendor = "apple")]
lith::manifest!(
    r#"{"k":"link","os":"macos","lib":"sqlite3"}"#,
    r#"{"k":"link","os":"ios","lib":"sqlite3"}"#
);
