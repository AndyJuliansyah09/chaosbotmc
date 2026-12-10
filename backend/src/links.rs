use crate::Config;
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    Json,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Deserialize)]
pub struct Link {
    digest: String,
    member: Option<String>,
    menu: Option<String>,
    revision: Option<i64>,
}

pub async fn issue(
    State(config): State<Arc<Config>>,
    headers: HeaderMap,
    Json(link): Json<Link>,
) -> Result<StatusCode, StatusCode> {
    config.authorize(&headers)?;
    let member = link.member.ok_or(StatusCode::BAD_REQUEST)?;
    let menu = link.menu.ok_or(StatusCode::BAD_REQUEST)?;
    let revision = link.revision.ok_or(StatusCode::BAD_REQUEST)?;
    if link.digest.len() != 64
        || !link.digest.bytes().all(|b| b.is_ascii_hexdigit())
        || !matches!(menu.as_str(), "dashboard" | "alt")
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    tokio::task::spawn_blocking(move || -> rusqlite::Result<()> {
        let mut db = Connection::open(&config.database)?;
        let tx = db.transaction()?;
        tx.execute("DELETE FROM login_links WHERE expires<=unixepoch()", [])?;
        tx.execute("INSERT INTO login_links VALUES (?1,?2,?3,?4,unixepoch()+600)
                    ON CONFLICT(member,menu) DO UPDATE SET digest=excluded.digest,revision=excluded.revision,expires=excluded.expires",
                   params![link.digest,member,menu,revision])?;
        tx.commit()
    }).await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn take(
    State(config): State<Arc<Config>>,
    headers: HeaderMap,
    Json(link): Json<Link>,
) -> Result<Json<Option<Value>>, StatusCode> {
    config.authorize(&headers)?;
    tokio::task::spawn_blocking(move || {
        let db = Connection::open(&config.database)?;
        db.query_row("DELETE FROM login_links WHERE digest=?1 AND expires>unixepoch() RETURNING member,menu,revision",
            [link.digest], |r| Ok(json!({"id":r.get::<_,String>(0)?,"menu":r.get::<_,String>(1)?,"revision":r.get::<_,i64>(2)?}))).optional()
    }).await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?.map(Json).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}
