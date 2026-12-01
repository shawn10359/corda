//! Listener configuration and HTTP request/response boundaries.
use std::{env, net::IpAddr};
use topcoat::router::{header as http_header, HeaderMap, HeaderName, HeaderValue, Method, Uri};

#[derive(Clone, Debug)]
pub(crate) struct Config {
    pub(crate) bind_host: IpAddr,
    pub(crate) http_port: u16,
    pub(crate) allowed_hosts: Vec<String>,
    pub(crate) allowed_origins: Vec<String>,
    pub(crate) rpc_enabled: bool,
}

const DEFAULT_HTTP_PORT: u16 = 3000;

impl Config {
    pub(crate) fn from_env() -> std::result::Result<Self, String> {
        let bind_host = env_value("TRANSACTION_PARSER_BIND_HOST")
            .unwrap_or_else(|| "127.0.0.1".to_owned())
            .parse::<IpAddr>()
            .map_err(|error| {
                format!("TRANSACTION_PARSER_BIND_HOST must be an IP address: {error}")
            })?;
        let http_port = env_value("TRANSACTION_PARSER_HTTP_PORT")
            .map(|value| {
                value.parse::<u16>().map_err(|error| {
                    format!("TRANSACTION_PARSER_HTTP_PORT must be a valid port: {error}")
                })
            })
            .transpose()?
            .unwrap_or(DEFAULT_HTTP_PORT);
        let allow_non_loopback = env_bool("TRANSACTION_PARSER_ALLOW_NON_LOOPBACK_BIND", false)?;
        if !bind_host.is_loopback() && !allow_non_loopback {
            return Err(
                "non-loopback binding requires TRANSACTION_PARSER_ALLOW_NON_LOOPBACK_BIND=true"
                    .to_owned(),
            );
        }

        let allowed_hosts = parse_csv_env("TRANSACTION_PARSER_ALLOWED_HOSTS")
            .into_iter()
            .map(|host| normalize_host(&host).ok_or_else(|| invalid_host_message(&host)))
            .collect::<std::result::Result<Vec<_>, _>>()?;
        if allowed_hosts.is_empty() && !bind_host.is_loopback() {
            return Err(
                "TRANSACTION_PARSER_ALLOWED_HOSTS is required for non-loopback binding".to_owned(),
            );
        }

        let allowed_origins = parse_csv_env("TRANSACTION_PARSER_ALLOWED_ORIGINS")
            .into_iter()
            .map(|origin| normalize_origin(&origin))
            .collect::<std::result::Result<Vec<_>, _>>()?;
        if allowed_origins.is_empty() && !bind_host.is_loopback() {
            return Err(
                "TRANSACTION_PARSER_ALLOWED_ORIGINS is required for non-loopback binding"
                    .to_owned(),
            );
        }

        Ok(Self {
            bind_host,
            http_port,
            allowed_hosts,
            allowed_origins,
            rpc_enabled: env_bool("TRANSACTION_PARSER_RPC_ENABLED", false)?,
        })
    }

    /// Records the port the listener bound. When no Host or Origin lists were configured, which
    /// only a loopback bind permits, it allows the loopback forms of that port. These defaults
    /// wait for the bind because `TRANSACTION_PARSER_HTTP_PORT=0` leaves the port unknown until
    /// then, so a loopback config that skips this call rejects every request.
    pub(crate) fn listening_on(mut self, port: u16) -> Self {
        self.http_port = port;
        if self.allowed_hosts.is_empty() {
            self.allowed_hosts = vec![
                std::net::SocketAddr::new(self.bind_host, port).to_string(),
                format!("127.0.0.1:{port}"),
                format!("localhost:{port}"),
            ];
        }
        if self.allowed_origins.is_empty() {
            self.allowed_origins = self
                .allowed_hosts
                .iter()
                .map(|host| format!("http://{host}"))
                .collect();
        }
        self
    }
}

fn env_value(name: &str) -> Option<String> {
    env::var(name)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn env_bool(name: &str, default: bool) -> std::result::Result<bool, String> {
    match env_value(name).as_deref() {
        None => Ok(default),
        Some("true" | "1") => Ok(true),
        Some("false" | "0") => Ok(false),
        Some(value) => Err(format!("{name} must be true or false, got {value}")),
    }
}

fn parse_csv_env(name: &str) -> Vec<String> {
    env_value(name)
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}

fn invalid_host_message(host: &str) -> String {
    format!(
        "TRANSACTION_PARSER_ALLOWED_HOSTS entry {host:?} must be an exact host[:port], not a wildcard or URL"
    )
}

fn normalize_host(host: &str) -> Option<String> {
    let host = host.trim();
    if host.is_empty()
        || host.contains('*')
        || host.chars().any(char::is_whitespace)
        || host.contains(['/', ',', '@', '#', '?'])
    {
        return None;
    }
    Some(host.to_ascii_lowercase())
}

fn normalize_origin(origin: &str) -> std::result::Result<String, String> {
    let uri = origin.parse::<Uri>().map_err(|error| {
        format!("TRANSACTION_PARSER_ALLOWED_ORIGINS entry {origin:?} is invalid: {error}")
    })?;
    let scheme = uri
        .scheme_str()
        .filter(|scheme| matches!(*scheme, "http" | "https"));
    let authority = uri.authority();
    let path = uri.path();
    if scheme.is_none()
        || authority.is_none()
        || !matches!(path, "" | "/")
        || uri.query().is_some()
        || authority.is_some_and(|authority| normalize_host(authority.as_str()).is_none())
    {
        return Err(format!(
            "TRANSACTION_PARSER_ALLOWED_ORIGINS entry {origin:?} must be an exact http(s) origin"
        ));
    }
    Ok(format!(
        "{}://{}",
        scheme.unwrap(),
        authority.unwrap().as_str().to_ascii_lowercase()
    ))
}

pub(crate) fn request_is_allowed(
    config: &Config,
    request_method: &Method,
    request_headers: &HeaderMap,
) -> bool {
    let host_allowed = request_headers
        .get(http_header::HOST)
        .and_then(|value| value.to_str().ok())
        .and_then(normalize_host)
        .is_some_and(|host| config.allowed_hosts.contains(&host));
    if !host_allowed {
        return false;
    }

    if let Some(origin) = request_headers.get(http_header::ORIGIN) {
        return origin
            .to_str()
            .ok()
            .and_then(|origin| normalize_origin(origin).ok())
            .is_some_and(|origin| config.allowed_origins.contains(&origin));
    }

    matches!(*request_method, Method::GET | Method::HEAD)
}

pub(crate) fn security_headers() -> HeaderMap {
    let mut headers = HeaderMap::new();
    apply_security_headers(&mut headers);
    headers
}

pub(crate) fn apply_security_headers(headers: &mut HeaderMap) {
    headers.insert(
        http_header::CACHE_CONTROL,
        HeaderValue::from_static("no-store"),
    );
    headers.insert(
        HeaderName::from_static("content-security-policy"),
        HeaderValue::from_static(
            "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        ),
    );
    headers.insert(
        HeaderName::from_static("referrer-policy"),
        // Native form POSTs serialize Origin as "null" under no-referrer.
        // Keep the origin for our own form while withholding external referrers.
        HeaderValue::from_static("same-origin"),
    );
    headers.insert(
        HeaderName::from_static("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        HeaderName::from_static("x-frame-options"),
        HeaderValue::from_static("DENY"),
    );
    headers.insert(
        HeaderName::from_static("cross-origin-opener-policy"),
        HeaderValue::from_static("same-origin"),
    );
    headers.insert(
        HeaderName::from_static("cross-origin-resource-policy"),
        HeaderValue::from_static("same-origin"),
    );
    headers.insert(
        HeaderName::from_static("permissions-policy"),
        HeaderValue::from_static("camera=(), microphone=(), geolocation=()"),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locks_down_transaction_pages() {
        let headers = security_headers();
        assert_eq!(headers[http_header::CACHE_CONTROL], "no-store");
        assert_eq!(headers["referrer-policy"], "same-origin");
        assert!(headers["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("frame-ancestors 'none'"));
    }

    fn boundary_config() -> Config {
        Config {
            bind_host: "0.0.0.0".parse().unwrap(),
            http_port: 3000,
            allowed_hosts: vec!["parser.internal.example:443".to_owned()],
            allowed_origins: vec!["https://parser.internal.example".to_owned()],
            rpc_enabled: false,
        }
    }

    #[test]
    fn enforces_exact_host_and_origin_boundaries() {
        let config = boundary_config();
        let mut request_headers = HeaderMap::new();
        request_headers.insert(
            http_header::HOST,
            HeaderValue::from_static("parser.internal.example:443"),
        );

        assert!(request_is_allowed(&config, &Method::GET, &request_headers));
        assert!(!request_is_allowed(
            &config,
            &Method::POST,
            &request_headers
        ));

        request_headers.insert(
            http_header::ORIGIN,
            HeaderValue::from_static("https://parser.internal.example"),
        );
        assert!(request_is_allowed(&config, &Method::POST, &request_headers));

        request_headers.insert(
            http_header::ORIGIN,
            HeaderValue::from_static("https://attacker.example"),
        );
        assert!(!request_is_allowed(
            &config,
            &Method::POST,
            &request_headers
        ));

        request_headers.insert(
            http_header::HOST,
            HeaderValue::from_static("attacker.example"),
        );
        assert!(!request_is_allowed(&config, &Method::GET, &request_headers));
    }

    #[test]
    fn rejects_wildcard_hosts_and_non_origin_urls() {
        assert!(normalize_host("*").is_none());
        assert!(normalize_host("*.internal.example").is_none());
        assert!(normalize_host("https://parser.internal.example").is_none());
        assert_eq!(
            normalize_origin("https://PARSER.internal.example/").unwrap(),
            "https://parser.internal.example"
        );
        assert!(normalize_origin("https://parser.internal.example/path").is_err());
        assert!(normalize_origin("*").is_err());
        assert!(normalize_origin("https://*.internal.example").is_err());
    }
}
