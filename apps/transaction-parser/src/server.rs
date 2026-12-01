//! HTTP transport: render the form, bound its POST body, and call the parser.
use crate::config::{apply_security_headers, request_is_allowed, security_headers, Config};
use crate::views::{build_identity, error_view, header, parser_form, report_view, STYLE};
use crate::{BUILD_DEPLOYMENT, DEFAULT_NETWORK};
use serde::Deserialize;
use topcoat::{
    context::{app_context, Cx, CxBuilder},
    router::{
        bad_request, content_type, forbidden, header as http_header, headers, layer, method, page,
        route, to_bytes, Body, Form, FromRequest, HeaderMap, HeaderValue, IntoResponse, Next,
        Response,
    },
    view::view,
    Result,
};
use transaction_parser::{
    parse_input_with_rpc, BundledIdlInfo, IdlRegistry, InputKind, Network, BUILD_VERSION,
    GIT_COMMIT, MAX_ENCODED_INPUT_BYTES, MAX_RPC_URL_BYTES,
};

// Form escaping can use three bytes per input byte, plus the other fields.
const MAX_FORM_BODY_BYTES: usize = 3 * (MAX_ENCODED_INPUT_BYTES + MAX_RPC_URL_BYTES) + 1024;

#[derive(Clone)]
pub(crate) struct AppState {
    pub(crate) idls: IdlRegistry,
    pub(crate) config: Config,
    pub(crate) idl_manifest: Vec<BundledIdlInfo>,
}

#[layer("/")]
async fn enforce_request_boundary(
    cx: &mut CxBuilder,
    body: Body,
    next: Next<'_>,
) -> Result<Response> {
    let allowed = request_is_allowed(&app_context::<AppState>(cx).config, method(cx), headers(cx));
    if !allowed {
        let mut response = forbidden().into_response(cx)?;
        apply_security_headers(response.headers_mut());
        return Ok(response);
    }

    let mut response = next.run(cx, body).await?;
    apply_security_headers(response.headers_mut());
    Ok(response)
}

#[derive(Deserialize)]
struct ParsedForm {
    input: String,
    network: Option<String>,
    lookup: Option<String>,
    rpc_url: Option<String>,
}

#[route(GET "/assets/form.js")]
async fn form_script(cx: &Cx) -> Result<Response> {
    asset_response(
        cx,
        "text/javascript; charset=utf-8",
        include_bytes!("form.js"),
    )
}

#[route(GET "/assets/corda-logo.svg")]
async fn corda_logo(cx: &Cx) -> Result<Response> {
    asset_response(
        cx,
        "image/svg+xml",
        include_bytes!("../assets/corda-logo.svg"),
    )
}

#[route(GET "/assets/corda-icon.svg")]
async fn corda_icon(cx: &Cx) -> Result<Response> {
    asset_response(
        cx,
        "image/svg+xml",
        include_bytes!("../assets/corda-icon.svg"),
    )
}

#[route(GET "/assets/delight-vf.ttf")]
async fn delight_font(cx: &Cx) -> Result<Response> {
    asset_response(cx, "font/ttf", include_bytes!("../assets/delight-vf.ttf"))
}

fn asset_response(cx: &Cx, content_type: &'static str, bytes: &'static [u8]) -> Result<Response> {
    let mut response_headers = HeaderMap::new();
    response_headers.insert(
        http_header::CONTENT_TYPE,
        HeaderValue::from_static(content_type),
    );
    (response_headers, bytes).into_response(cx)
}

#[route(GET "/healthz")]
async fn healthz(cx: &Cx) -> Result<Response> {
    let state = app_context::<AppState>(cx);
    let payload = serde_json::json!({
        "status": "ok",
        "service": "transaction-parser",
        "version": BUILD_VERSION,
        "commit": GIT_COMMIT,
        "rpcEnabled": state.config.rpc_enabled,
        "deployment": {"name": BUILD_DEPLOYMENT, "network": DEFAULT_NETWORK},
        "bundledIdls": state.idl_manifest,
    })
    .to_string();
    let mut response_headers = HeaderMap::new();
    response_headers.insert(
        http_header::CONTENT_TYPE,
        HeaderValue::from_static("application/json; charset=utf-8"),
    );
    (response_headers, payload).into_response(cx)
}

struct LimitedForm(ParsedForm);

impl FromRequest for LimitedForm {
    async fn from_request(cx: &Cx, body: Body) -> Result<Self> {
        let form_content_type = content_type(cx)
            .and_then(|value| value.split(';').next())
            .is_some_and(|value| {
                value
                    .trim()
                    .eq_ignore_ascii_case("application/x-www-form-urlencoded")
            });
        if !form_content_type {
            return Err(bad_request("Expected a URL-encoded transaction form").into());
        }

        let bytes = to_bytes(body, MAX_FORM_BODY_BYTES)
            .await
            .map_err(|error| bad_request(format!("Transaction form is too large: {error}")))?;
        let Form(form) = Form::<ParsedForm>::from_bytes(&bytes)?;
        Ok(Self(form))
    }
}

#[page("/")]
async fn home(cx: &Cx) -> Result {
    let state = app_context::<AppState>(cx);
    let network = Network::parse(DEFAULT_NETWORK).expect("build validates the network");
    view! {
        (security_headers())
        <!DOCTYPE html>
        <html lang="en">
            <head>
                <meta charset="utf-8">
                <meta name="viewport" content="width=device-width, initial-scale=1">
                <title>(format!("Transaction Inspector · {BUILD_DEPLOYMENT} | Corda"))</title>
                <link rel="icon" type="image/svg+xml" href="/assets/corda-icon.svg">
                <style>(STYLE)</style>
                <script src="/assets/form.js" defer=(true)></script>
            </head>
            <body>
                header()
                <main class="shell">
                    parser_form(network: network, input: "", rpc_url: "", rpc_enabled: state.config.rpc_enabled, airgap: true)
                    build_identity(state: state)
                </main>
            </body>
        </html>
    }
}

#[route(POST "/parse")]
async fn parse(cx: &Cx, LimitedForm(query): LimitedForm) -> Result<topcoat::view::View> {
    let state = app_context::<AppState>(cx);
    let network = Network::parse(query.network.as_deref().unwrap_or(DEFAULT_NETWORK));
    let airgap = !state.config.rpc_enabled || query.lookup.as_deref() != Some("1");
    let rpc_url = query.rpc_url.as_deref().unwrap_or("").trim();

    let result = match &network {
        Ok(network) => {
            let endpoint = if rpc_url.is_empty() {
                network.endpoint()
            } else {
                rpc_url
            };
            parse_input_with_rpc(
                &query.input,
                InputKind::Auto,
                *network,
                &state.idls,
                (!airgap).then_some(endpoint),
            )
            .await
        }
        Err(error) => Err(error.clone()),
    };
    let network = network.unwrap_or_else(|_| Network::parse(DEFAULT_NETWORK).unwrap());

    view! {
        (security_headers())
        <!DOCTYPE html>
        <html lang="en">
            <head>
                <meta charset="utf-8">
                <meta name="viewport" content="width=device-width, initial-scale=1">
                <title>(format!("Transaction Inspector · {BUILD_DEPLOYMENT} | Corda"))</title>
                <link rel="icon" type="image/svg+xml" href="/assets/corda-icon.svg">
                <style>(STYLE)</style>
                <script src="/assets/form.js" defer=(true)></script>
            </head>
            <body>
                header()
                <main class="shell results-shell">
                    parser_form(network: network, input: &query.input, rpc_url: rpc_url, rpc_enabled: state.config.rpc_enabled, airgap: airgap)
                    <div id="transaction-report">
                        match result {
                            Ok(report) => report_view(report: &report),
                            Err(error) => error_view(error: &error),
                        }
                    </div>
                    build_identity(state: state)
                </main>
            </body>
        </html>
    }
}
