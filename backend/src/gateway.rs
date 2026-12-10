use axum::{
    extract::ConnectInfo,
    http::StatusCode,
    middleware::{self, Next},
    response::IntoResponse,
    Router,
};
use axum_reverse_proxy::{HostBehaviour, ProxyPolicy, ReverseProxy};
use std::{env, io, net::SocketAddr};
use tokio::net::TcpListener;

pub async fn bind(kind: &str) -> io::Result<Option<(TcpListener, Router)>> {
    let Ok(address) = env::var(format!("BOTMC_{kind}_LISTEN")) else {
        return Ok(None);
    };
    let address: SocketAddr = address.parse().map_err(io::Error::other)?;
    if !address.ip().is_loopback() {
        return Err(io::Error::other("dashboard listener requires loopback"));
    }
    let port: u16 = env::var(format!("BOTMC_{kind}_WORKER"))
        .map_err(io::Error::other)?
        .parse()
        .map_err(io::Error::other)?;
    let proxy = ReverseProxy::new("/", &format!("http://127.0.0.1:{port}"))
        .with_policy(ProxyPolicy::new().with_host_behaviour(HostBehaviour::Preserve));
    let mut app = Router::new().fallback_service(proxy);
    let gateway_key = axum::http::HeaderValue::from_str(
        &env::var("BOTMC_BACKEND_TOKEN").map_err(io::Error::other)?,
    )
    .map_err(io::Error::other)?;
    app = app.layer(middleware::from_fn(
        move |mut req: axum::extract::Request, next: Next| {
            req.headers_mut()
                .insert("x-botmc-gateway", gateway_key.clone());
            async move { next.run(req).await }
        },
    ));
    if kind == "ADMIN" {
        let allow: Vec<String> =
            serde_json::from_str(&env::var("BOTMC_ADMIN_IPS").unwrap_or_else(|_| "[]".into()))
                .map_err(io::Error::other)?;
        app = app.layer(middleware::from_fn(
            move |ConnectInfo(peer): ConnectInfo<SocketAddr>,
                  req: axum::extract::Request,
                  next: Next| {
                let allowed = allow.is_empty() || allow.iter().any(|v| v == &peer.ip().to_string());
                async move {
                    if !allowed {
                        return StatusCode::FORBIDDEN.into_response();
                    }
                    next.run(req).await
                }
            },
        ));
    }
    Ok(Some((TcpListener::bind(address).await?, app)))
}
