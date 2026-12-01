//! Server-rendered HTML. The CSS is compiled into the same executable.
use crate::server::AppState;
use crate::BUILD_DEPLOYMENT;
use topcoat::{view::view, Result};
use transaction_parser::{
    Network, TransactionReport, BUILD_VERSION, GIT_COMMIT, MAX_ENCODED_INPUT_BYTES,
    MAX_RPC_URL_BYTES,
};

pub(crate) const STYLE: &str = include_str!("style.css");

#[topcoat::view::component]
pub(crate) async fn header() -> Result {
    view! {
        <header class="topbar">
            <div class="topbar-inner">
                <a class="brand" href="/">
                    <img src="/assets/corda-logo.svg" alt="Corda" width="86" height="20">
                    <h1 class="brand-title">"Transaction Inspector"</h1>
                    <span class="environment-badge" title=(format!("Build deployment: {BUILD_DEPLOYMENT}"))>(BUILD_DEPLOYMENT)</span>
                </a>
            </div>
        </header>
    }
}

#[topcoat::view::component]
pub(crate) async fn parser_form(
    network: Network,
    input: &str,
    rpc_url: &str,
    rpc_enabled: bool,
    airgap: bool,
) -> Result {
    view! {
        <section class="parser-card">
            <form id="transaction-form" action="/parse" method="post" autocomplete="off">
                <label for="input">"Transaction"</label>
                <p id="input-help" class="muted">"Base64, base58 or hex"</p>
                <textarea id="input" name="input" required=(true) maxlength=(MAX_ENCODED_INPUT_BYTES.to_string()) aria-describedby="input-help" spellcheck="false">(input)</textarea>
                <div class="controls controls-offline">
                    if rpc_enabled {
                        <label class="rpc-toggle"><input type="checkbox" role="switch" name="lookup" value="1" checked=(!airgap) aria-controls="rpc-settings">"Look up transaction signature"</label>
                    } else {
                        <span class="muted">"Offline"</span>
                    }
                    <button type="submit">"Inspect transaction"</button>
                </div>
                // Offline builds use the build network for Explorer links; there is nothing to choose.
                if rpc_enabled {
                    <div class="rpc-fields">
                        <label>"Network"
                            <select name="network">
                                <option value="devnet" data-rpc=(Network::Devnet.endpoint()) selected=(network == Network::Devnet)>"Devnet"</option>
                                <option value="testnet" data-rpc=(Network::Testnet.endpoint()) selected=(network == Network::Testnet)>"Testnet"</option>
                                <option value="mainnet" data-rpc=(Network::Mainnet.endpoint()) selected=(network == Network::Mainnet)>"Mainnet"</option>
                            </select>
                        </label>
                        <div id="rpc-settings" hidden=(airgap)>
                            <label>"RPC URL (optional)"
                                <input type="text" inputmode="url" name="rpc_url" value=(rpc_url) placeholder=(network.endpoint()) maxlength=(MAX_RPC_URL_BYTES.to_string()) spellcheck="false" autocomplete="off" autocapitalize="off" aria-describedby="rpc-help">
                            </label>
                            <p id="rpc-help" class="muted">"Paste a transaction signature to fetch its recorded data. Leave the URL blank to use the network's public RPC."</p>
                        </div>
                    </div>
                }
            </form>
        </section>
    }
}

#[topcoat::view::component]
pub(crate) async fn build_identity(state: &AppState) -> Result {
    view! {
        <footer class="build-identity">
            <p><strong>(format!("Transaction Inspector {BUILD_VERSION}"))</strong><span>(format!("commit {GIT_COMMIT}"))</span></p>
            <details><summary>"Bundled IDLs"</summary><ul>
                for idl in &state.idl_manifest {
                    <li><strong>(idl.program)</strong><code>(format!("sha256:{}", idl.sha256))</code></li>
                }
            </ul></details>
        </footer>
    }
}

#[topcoat::view::component]
pub(crate) async fn error_view(error: &str) -> Result {
    view! {
        <section class="error-card">
            <h1>"Could not read this transaction"</h1>
            <p>(error)</p>
        </section>
    }
}

#[topcoat::view::component]
pub(crate) async fn report_view(report: &TransactionReport) -> Result {
    let contract_instruction_count = report
        .instructions
        .iter()
        .filter(|instruction| instruction.contract_instruction)
        .count();
    let supporting_instruction_count = report.instructions.len() - contract_instruction_count;
    let instruction_count = report.instructions.len().to_string();
    view! {
        <section class="report-heading">
            <span class="status-chip"><span>"Status"</span><strong>(&report.status)</strong></span>
            <div class="network-chip">(format!("Selected network: {}", report.network))</div>
        </section>
        if !report.validation_errors.is_empty() {
            <section class="validation-error-card" role="alert">
                <h2>"Some transaction details could not be read"</h2>
                <ul>for error in &report.validation_errors { <li>address_text(text: error, network: report.network)</li> }</ul>
                <p>"Resolve the missing details before signing."</p>
            </section>
        }
        <p class="review-note">"Schemas matched by instruction data. Program identity, signatures and execution not verified. Token amounts are shown in base units."</p>
        if !report.transaction_config.is_empty() {
            <section class="side-card transaction-config"><h2>"Transaction fees and limits"</h2>
                <p class="muted">"Version 1 sets these in the transaction header. Its priority fee is a total in lamports; compute-budget instructions do not change these settings."</p>
                <dl class="values">for field in &report.transaction_config { <dt>(&field.name)</dt><dd>address_text(text: &field.value, network: report.network)</dd> }</dl>
            </section>
        }
        <section class="report-grid">
            <div class="main-column">
                <h1 class="section-title">"Requested actions"</h1>
                for instruction in &report.instructions { if instruction.contract_instruction { instruction_view(instruction: instruction, network: report.network) } }
                if supporting_instruction_count > 0 {
                    <details class="supporting-instructions" open=(true)><summary>(format!("Other instructions ({supporting_instruction_count})"))</summary>
                        for instruction in &report.instructions { if !instruction.contract_instruction { instruction_view(instruction: instruction, network: report.network) } }
                    </details>
                }
            </div>
        </section>
        <section class="transaction-details">
            <h2>"Transaction details"</h2>
            <section class="metrics">
                metric(label: "Input", value: &report.source)
                metric(label: "Format", value: &report.version)
                metric(label: "Instructions", value: &instruction_count)
                if let Some(fee) = &report.fee { metric(label: "Recorded network fee", value: fee) }
            </section>
            if let Some(id) = &report.transaction_id {
                <section class="detail-strip"><span>"Transaction signature"</span><a class="address-link" href=(explorer_transaction_url(id, report.network)) target="_blank" rel="noopener noreferrer" title="Open transaction in Solana Explorer (opens in a new tab)"><code>(id)</code></a></section>
            }
            <div class="transaction-detail-grid">
                <section class="side-card"><h2>"Required signers"</h2>
                    if report.signers.is_empty() { <p class="muted">"No static signer was found."</p> }
                    else { <ol class="address-list">for signer in &report.signers { <li>address_link(address: signer, abbreviated: false, network: report.network)</li> }</ol> }
                </section>
                if report.slot.is_some() || report.timestamp.is_some() {
                <section class="side-card"><h2>"Recorded on Solana"</h2>
                    <dl>
                    if let Some(slot) = &report.slot { <dt>"Slot"</dt><dd>(slot)</dd> }
                    if let Some(timestamp) = &report.timestamp { <dt>"Recorded"</dt><dd>(timestamp)</dd> }
                    </dl>
                </section>
                }
                if !report.balance_changes.is_empty() {
                    <section class="side-card"><h2>"SOL balance changes"</h2><ul class="balance-list">for change in &report.balance_changes { <li>address_link(address: &change.address, abbreviated: false, network: report.network)<strong>(&change.change)</strong></li> }</ul></section>
                }
                if !report.warnings.is_empty() {
                    <section class="warning-card"><h2>"Review notes"</h2><ul>for warning in &report.warnings { <li>address_text(text: warning, network: report.network)</li> }</ul></section>
                }
            </div>
        </section>
    }
}

#[topcoat::view::component]
async fn metric(label: &str, value: &str) -> Result {
    view! { <div class="metric"><span>(label)</span><strong>(value)</strong></div> }
}

#[topcoat::view::component]
async fn instruction_view(
    instruction: &transaction_parser::InstructionReport,
    network: Network,
) -> Result {
    let proposed = flatten_proposed(instruction);
    let heading = proposed_heading(instruction.proposed_instructions.len(), proposed.len());
    view! {
        <article class="instruction-card">
            <div class="instruction-number">(format!("{:02}", instruction.ordinal))</div>
            <div class="instruction-body">
                instruction_details(instruction: instruction, network: network)
                if !proposed.is_empty() {
                    <details class="proposed-instructions" open=(true)><summary>(heading)</summary>
                        <p class="muted">"These run as the multisig vault only after the proposal is approved and executed. Approving the proposal approves them."</p>
                        for (position, inner) in &proposed {
                            <article class="instruction-card proposed-instruction">
                                <div class="instruction-number">(position)</div>
                                <div class="instruction-body">instruction_details(instruction: inner, network: network)</div>
                            </article>
                        }
                    </details>
                }
            </div>
        </article>
    }
}

/// Counts a proposal's own instructions, and every instruction listed when
/// some of them propose more.
fn proposed_heading(direct: usize, listed: usize) -> String {
    if listed == direct {
        format!("Proposed instructions ({direct})")
    } else {
        format!("Proposed instructions ({direct}, {listed} including nested proposals)")
    }
}

/// A proposal's instructions, and those of any proposal inside it, numbered by
/// position: `2.1` is the first instruction proposed by instruction 2. Listing
/// them flat keeps the view non-recursive.
fn flatten_proposed(
    instruction: &transaction_parser::InstructionReport,
) -> Vec<(String, &transaction_parser::InstructionReport)> {
    fn visit<'a>(
        instruction: &'a transaction_parser::InstructionReport,
        prefix: &str,
        output: &mut Vec<(String, &'a transaction_parser::InstructionReport)>,
    ) {
        for inner in &instruction.proposed_instructions {
            let position = format!("{prefix}.{}", inner.ordinal);
            output.push((position.clone(), inner));
            visit(inner, &position, output);
        }
    }
    let mut output = Vec::new();
    visit(instruction, &instruction.ordinal.to_string(), &mut output);
    output
}

#[topcoat::view::component]
async fn instruction_details(
    instruction: &transaction_parser::InstructionReport,
    network: Network,
) -> Result {
    let program_url = explorer_address_url(&instruction.program_id, network);
    view! {
        <div class="instruction-meta"><span class="field-label">"Program"</span>if is_solana_address(&instruction.program_id) { <a class="program-link" href=(program_url) target="_blank" rel="noopener noreferrer" title=(format!("Open {} in Solana Explorer (opens in a new tab)", instruction.program_id))><strong>(&instruction.program)</strong><code>(short_address(&instruction.program_id))</code></a> } else { <span class="program-link"><strong>(&instruction.program)</strong><code>(short_address(&instruction.program_id))</code></span> }</div>
        if !instruction.decoded { <span class="invalid-instruction">"Details incomplete"</span> }
        if let Some(brief) = &instruction.brief {
            <section class="decision-card">
                <div class="decision-heading"><div><p class="field-label">"Instruction"</p><h3>(&brief.headline)</h3><code>(&instruction.instruction_name)</code></div>
                </div>
                if !brief.facts.is_empty() {
                    <dl class="decision-facts">for fact in &brief.facts {
                        <dt>(&fact.label)</dt>
                        <dd>
                            <span class="change-value proposed"><small>"Requested"</small><strong>address_text(text: &fact.value, network: network)</strong></span>
                        </dd>
                    }</dl>
                }
            </section>
        }
        else { <p class="field-label">"Instruction"</p><h3>(&instruction.title)</h3> }
        if !instruction.arguments.is_empty() {
            <details class="subsection" open=(true)><summary>"All instruction values"</summary><dl class="values">for argument in &instruction.arguments { <dt><code>(&argument.name)</code></dt><dd>address_text(text: &argument.value, network: network)</dd> }</dl></details>
        }
        <details class="participants" open=(true)><summary>"Accounts"</summary>
            if instruction.accounts.is_empty() { <p class="muted">"This instruction supplies no account addresses."</p> }
            else { <ul class="accounts">for account in &instruction.accounts { <li><span><strong>(&account.name)</strong>address_link(address: &account.address, abbreviated: false, network: network)</span><span class="account-flags">if account.omitted { <em>"Optional · not supplied"</em> } if account.signer { <em>"Signer"</em> } if account.writable { <em>"Writable"</em> }</span></li> }</ul> }
        </details>
        <details><summary>"Raw instruction data"</summary><p><span>"Instruction: "</span><code>(&instruction.instruction_name)</code></p><p><span>"Program: "</span>address_link(address: &instruction.program_id, abbreviated: false, network: network)</p><p><span>"Data (hex): "</span><code class="wrap">(&instruction.raw_data)</code></p></details>
    }
}

#[topcoat::view::component]
async fn address_link(address: &str, abbreviated: bool, network: Network) -> Result {
    let display = if abbreviated {
        short_address(address)
    } else {
        address.to_owned()
    };
    if is_solana_address(address) {
        view! { <a class="address-link" href=(explorer_address_url(address, network)) target="_blank" rel="noopener noreferrer" title=(format!("Open {address} in Solana Explorer (opens in a new tab)"))><code>(display)</code></a> }
    } else {
        view! { <code>(display)</code> }
    }
}

#[topcoat::view::component]
async fn address_text(text: &str, network: Network) -> Result {
    // Values can contain nested fields or lists. Preserve their text and separators.
    let parts = text
        .split_inclusive(|character: char| !character.is_ascii_alphanumeric())
        .map(|part| {
            let word = part.trim_end_matches(|character: char| !character.is_ascii_alphanumeric());
            (word, &part[word.len()..])
        });
    view! {
        for (word, separator) in parts {
            if is_solana_address(word) { address_link(address: word, abbreviated: false, network: network) }
            else { (word) }
            (separator)
        }
    }
}

fn is_solana_address(address: &str) -> bool {
    (32..=44).contains(&address.len())
        && bs58::decode(address)
            .into_vec()
            .is_ok_and(|bytes| bytes.len() == 32)
}

fn short_address(address: &str) -> String {
    if address.len() <= 12 {
        return address.to_owned();
    }
    format!("{}…{}", &address[..5], &address[address.len() - 4..])
}

fn explorer_address_url(address: &str, network: Network) -> String {
    format!(
        "https://explorer.solana.com/address/{address}?cluster={}",
        explorer_cluster(network)
    )
}

fn explorer_transaction_url(signature: &str, network: Network) -> String {
    format!(
        "https://explorer.solana.com/tx/{signature}?cluster={}",
        explorer_cluster(network)
    )
}

const fn explorer_cluster(network: Network) -> &'static str {
    match network {
        Network::Devnet => "devnet",
        Network::Testnet => "testnet",
        Network::Mainnet => "mainnet-beta",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proposed_heading_counts_nested_proposals_separately() {
        assert_eq!(proposed_heading(2, 2), "Proposed instructions (2)");
        assert_eq!(
            proposed_heading(2, 4),
            "Proposed instructions (2, 4 including nested proposals)"
        );
    }

    #[test]
    fn builds_explorer_links_for_the_selected_network() {
        assert_eq!(
            explorer_address_url("ExampleAddress", Network::Devnet),
            "https://explorer.solana.com/address/ExampleAddress?cluster=devnet"
        );
        assert_eq!(
            explorer_transaction_url("ExampleSignature", Network::Mainnet),
            "https://explorer.solana.com/tx/ExampleSignature?cluster=mainnet-beta"
        );
    }
}
