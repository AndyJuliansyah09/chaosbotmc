mod gateway;
mod links;
mod sessions;
use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::VecDeque,
    env,
    fs::File,
    io::{self, BufRead, BufReader},
    path::PathBuf,
    sync::Arc,
};

struct Config {
    directory: PathBuf,
    token: String,
    database: PathBuf,
}

impl Config {
    fn authorize(&self, headers: &HeaderMap) -> Result<(), StatusCode> {
        if headers.get("x-botmc-token").and_then(|v| v.to_str().ok()) == Some(self.token.as_str()) {
            Ok(())
        } else {
            Err(StatusCode::UNAUTHORIZED)
        }
    }
}

#[derive(Deserialize)]
struct Filter {
    date: String,
    limit: usize,
    bot: Option<String>,
    #[serde(rename = "type")]
    types: Option<String>,
    q: Option<String>,
}

fn valid_date(date: &str) -> bool {
    date.len() == 10
        && date.bytes().enumerate().all(|(i, b)| match i {
            4 | 7 => b == b'-',
            _ => b.is_ascii_digit(),
        })
}

fn read_events(config: &Config, filter: Filter) -> io::Result<Vec<Value>> {
    let file = match File::open(config.directory.join(format!("{}.jsonl", filter.date))) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let limit = filter.limit.clamp(1, 500);
    let mut events = VecDeque::with_capacity(limit);
    let query = filter.q.unwrap_or_default().to_lowercase();
    for line in BufReader::new(file).lines() {
        let line = line?;
        if !query.is_empty() && !line.to_lowercase().contains(&query) {
            continue;
        }
        let Ok(event) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if let Some(bot) = &filter.bot {
            if !bot.is_empty() && event["bot"].as_str() != Some(bot.as_str()) {
                continue;
            }
        }
        if let Some(types) = &filter.types {
            if !types.is_empty() && !types.split(',').any(|t| event["type"].as_str() == Some(t)) {
                continue;
            }
        }
        if events.len() == limit {
            events.pop_front();
        }
        events.push_back(event);
    }
    Ok(events.into_iter().rev().collect())
}

async fn logs(
    State(config): State<Arc<Config>>,
    headers: HeaderMap,
    Query(filter): Query<Filter>,
) -> Result<Json<Vec<Value>>, StatusCode> {
    config.authorize(&headers)?;
    if !valid_date(&filter.date) {
        return Err(StatusCode::BAD_REQUEST);
    }
    tokio::task::spawn_blocking(move || read_events(&config, filter))
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .map(Json)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    if env::var_os("BOTMC_PARENT_PIPE").is_some() {
        std::thread::spawn(|| {
            let _ = std::io::copy(&mut std::io::stdin().lock(), &mut std::io::sink());
            std::process::exit(0);
        });
    }
    let token = env::var("BOTMC_BACKEND_TOKEN")?;
    if token.trim().is_empty() {
        return Err("BOTMC_BACKEND_TOKEN kosong".into());
    }
    let directory =
        PathBuf::from(env::var_os("BOTMC_LOG_DIR").unwrap_or_else(|| "data/logs".into()));
    let database = PathBuf::from(
        env::var_os("BOTMC_SESSION_DB").unwrap_or_else(|| "data/web-sessions.sqlite".into()),
    );
    if let Some(parent) = database.parent() {
        std::fs::create_dir_all(parent)?;
    }
    sessions::initialize(&database)?;
    let app = Router::new()
        .route(
            "/ready",
            get(
                |State(config): State<Arc<Config>>, headers: HeaderMap| async move {
                    config.authorize(&headers).map(|_| StatusCode::NO_CONTENT)
                },
            ),
        )
        .route(
            "/sessions",
            axum::routing::post(sessions::create).delete(sessions::revoke),
        )
        .route(
            "/links",
            axum::routing::post(links::issue).delete(links::take),
        )
        .route("/logs", get(logs))
        .with_state(Arc::new(Config {
            directory,
            token,
            database,
        }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:3017").await?;
    let gateways = [
        gateway::bind("ADMIN").await?,
        gateway::bind("MEMBER").await?,
    ];
    for (socket, router) in gateways.into_iter().flatten() {
        tokio::spawn(async move {
            if let Err(error) = axum::serve(
                socket,
                router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
            )
            .await
            {
                eprintln!("Gateway berhenti: {error}");
                std::process::exit(1);
            }
        });
    }
    axum::serve(listener, app).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_matches_legacy_filters_and_order() {
        let directory =
            std::env::temp_dir().join(format!("botmc-history-test-{}", std::process::id()));
        std::fs::create_dir(&directory).unwrap();
        let file = directory.join("2026-12-10.jsonl");
        std::fs::write(
            &file,
            concat!(
                "{\"bot\":\"A\",\"type\":\"watch\",\"msg\":\"Fish\",\"ts\":1}\n",
                "malformed\n",
                "{\"bot\":\"B\",\"type\":\"watch\",\"msg\":\"fish\",\"ts\":2}\n",
                "{\"bot\":\"A\",\"type\":\"watch\",\"msg\":\"FISH\",\"ts\":3}\n"
            ),
        )
        .unwrap();
        let config = Config {
            directory: directory.clone(),
            token: "fixture".into(),
            database: PathBuf::new(),
        };
        let filter = Filter {
            date: "2026-12-10".into(),
            limit: 2,
            bot: Some("A".into()),
            types: Some("enter,watch".into()),
            q: Some("fish".into()),
        };
        let result = read_events(&config, filter).unwrap();
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(directory).unwrap();
        assert_eq!(result.len(), 2);
        assert_eq!(result[0]["ts"], 3);
        assert_eq!(result[1]["ts"], 1);
        assert!(!valid_date("../secrets"));
    }
}
