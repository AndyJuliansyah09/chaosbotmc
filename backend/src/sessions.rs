use crate::Config;
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    Json,
};
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

pub fn initialize(path: &Path) -> rusqlite::Result<()> {
    Connection::open(path)?.execute_batch(
        "PRAGMA journal_mode=WAL;
         CREATE TABLE IF NOT EXISTS sessions (
           id TEXT PRIMARY KEY, actor TEXT NOT NULL, expires INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS login_links (digest TEXT PRIMARY KEY, member TEXT NOT NULL, menu TEXT NOT NULL, revision INTEGER NOT NULL, expires INTEGER NOT NULL, UNIQUE(member,menu));
         CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);",
    )
}

#[derive(Deserialize)]
pub struct Session {
    id: String,
    actor: Option<Value>,
}

async fn update(
    config: Arc<Config>,
    headers: HeaderMap,
    session: Session,
    create: bool,
) -> Result<StatusCode, StatusCode> {
    config.authorize(&headers)?;
    if session.id.len() != 48 || !session.id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(StatusCode::BAD_REQUEST);
    }
    if create && !session.actor.as_ref().is_some_and(Value::is_object) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let path: PathBuf = config.database.clone();
    tokio::task::spawn_blocking(move || -> rusqlite::Result<()> {
        let mut db = Connection::open(path)?;
        let tx = db.transaction()?;
        if let Some(actor) = session.actor.filter(|_| create) {
            tx.execute("DELETE FROM sessions WHERE expires <= unixepoch()", [])?;
            tx.execute(
                "INSERT INTO sessions VALUES (?1, ?2, unixepoch()+43200)",
                params![session.id, actor.to_string()],
            )?;
        } else {
            tx.execute("DELETE FROM sessions WHERE id=?1", [session.id])?;
        }
        tx.commit()
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn create(
    State(config): State<Arc<Config>>,
    headers: HeaderMap,
    Json(body): Json<Session>,
) -> Result<StatusCode, StatusCode> {
    update(config, headers, body, true).await
}
pub async fn revoke(
    State(config): State<Arc<Config>>,
    headers: HeaderMap,
    Json(body): Json<Session>,
) -> Result<StatusCode, StatusCode> {
    update(config, headers, body, false).await
}
