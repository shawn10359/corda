//! Contract-specific summaries of the values encoded in each instruction.
use crate::formatting::display_json;
use crate::squads::{format_permissions, vault_address, SQUADS_IDL_NAME};
use crate::{AccountReport, BriefFact, FieldReport, InstructionBrief, InstructionReport};
use serde_json::Value;

type Formatter = fn(&Value) -> String;
struct ConfigField {
    key: &'static str,
    label: &'static str,
    format: Formatter,
}

const CONFIG_ARGUMENTS: &[ConfigField] = &[
    ConfigField {
        key: "compliance_authority",
        label: "Compliance authority",
        format: display_json,
    },
    ConfigField {
        key: "min_investment",
        label: "Minimum investment",
        format: format_base_units,
    },
    ConfigField {
        key: "entry_fee_bps",
        label: "Entry fee",
        format: format_basis_points,
    },
    ConfigField {
        key: "exit_fee_bps",
        label: "Exit fee",
        format: format_basis_points,
    },
    ConfigField {
        key: "price_tolerance_bps",
        label: "Price tolerance",
        format: format_basis_points,
    },
];
const CONFIG_ACCOUNTS: &[ConfigField] = &[
    ConfigField {
        key: "fee_recipient",
        label: "Fee recipient",
        format: display_json,
    },
    ConfigField {
        key: "offramp_destination",
        label: "Offramp destination",
        format: display_json,
    },
];

/// Summaries augment the full argument/account report; they never replace it.
pub(crate) fn instruction_brief(instruction: &InstructionReport) -> Option<InstructionBrief> {
    match instruction.schema_name.as_deref()? {
        "rbac" | "vault" => protocol_brief(
            &instruction.instruction_name,
            &instruction.arguments,
            &instruction.accounts,
        ),
        SQUADS_IDL_NAME => squads_brief(instruction),
        _ => None,
    }
}

pub(crate) fn protocol_brief(
    instruction_name: &str,
    arguments: &[FieldReport],
    accounts: &[AccountReport],
) -> Option<InstructionBrief> {
    let brief = match instruction_name {
        "create_deposit_snapshot" => headline("Create an empty deposit snapshot"),
        "create_redemption_snapshot" => headline("Create an empty redemption snapshot"),
        "add_to_deposit_snapshot" => {
            snapshot_add_brief("Add proposals to deposit snapshot", accounts)
        }
        "add_to_redemption_snapshot" => {
            snapshot_add_brief("Add proposals to redemption snapshot", accounts)
        }
        "seal_deposit_snapshot" => headline("Seal deposit snapshot"),
        "seal_snapshot" => headline("Seal redemption snapshot"),
        "update_vault_config" => vault_config_brief(arguments, accounts),
        "pause" => flow_control_brief(arguments, "Pause"),
        "resume" => flow_control_brief(arguments, "Resume"),
        "engage_emergency_stop" => headline("Enable the emergency stop"),
        "lift_emergency_stop" => headline("Release the emergency stop"),
        "create_investment_proposal" => proposal_brief(
            arguments,
            "Record a proposed investment",
            "stablecoin_amount",
            "Requested investment",
        ),
        "create_redemption_proposal" => proposal_brief(
            arguments,
            "Record a proposed redemption",
            "vtoken_amount",
            "Vault tokens requested",
        ),
        "settle_investment" => settlement_brief(
            arguments,
            "Complete an investment settlement",
            "investor_vtokens",
            "Vault tokens to issue",
        ),
        "settle_redemption" => settlement_brief(
            arguments,
            "Complete a redemption settlement",
            "gross_stablecoin",
            "Gross stablecoin payout",
        ),
        "offset_deposit_redemption" => headline("Offset a deposit against a redemption"),
        "set_authority" => {
            let mut brief = headline("Rotate the Vault authority");
            add_optional_fact(
                &mut brief,
                "new_authority",
                "New authority",
                argument_value(arguments, "new_authority"),
                display_json,
            );
            brief
        }
        _ => return None,
    };
    Some(brief)
}

/// Squads arguments are a single `args` struct. Account facts use the exact
/// IDL account names, so the same address appears in the account list below.
fn squads_brief(instruction: &InstructionReport) -> Option<InstructionBrief> {
    let args = argument_value(&instruction.arguments, "args");
    let arg = |key: &str| args.and_then(|args| args.get(key));
    let account = |key: &str| {
        instruction
            .accounts
            .iter()
            .find(|account| account.key == key && !account.omitted)
            .map(|account| Value::String(account.address.clone()))
    };
    let mut brief = match instruction.instruction_name.as_str() {
        "multisig_create" | "multisig_create_v2" => {
            let mut brief = headline("Create a Squads multisig");
            let members = arg("members").and_then(Value::as_array);
            if let (Some(threshold), Some(members)) = (arg("threshold"), members) {
                brief.facts.push(fact(
                    "threshold",
                    "Approval threshold",
                    format!("{} of {} members", display_json(threshold), members.len()),
                ));
                brief.facts.push(fact(
                    "members",
                    "Members",
                    members
                        .iter()
                        .map(format_member)
                        .collect::<Vec<_>>()
                        .join("\n"),
                ));
            }
            add_optional_fact(
                &mut brief,
                "time_lock",
                "Time lock",
                arg("time_lock"),
                format_seconds,
            );
            if let Some(authority) = arg("config_authority") {
                brief.facts.push(fact(
                    "config_authority",
                    "Config authority",
                    if authority.is_null() {
                        "None (changes need a member vote)".to_owned()
                    } else {
                        display_json(authority)
                    },
                ));
            }
            add_optional_fact(
                &mut brief,
                "rent_collector",
                "Rent collector",
                arg("rent_collector"),
                display_json,
            );
            add_optional_fact(
                &mut brief,
                "create_key",
                "Create key",
                account("create_key").as_ref(),
                display_json,
            );
            brief
        }
        "multisig_add_member" => {
            let mut brief = headline("Add a multisig member");
            add_optional_fact(
                &mut brief,
                "new_member",
                "New member",
                arg("new_member"),
                format_member,
            );
            brief
        }
        "multisig_remove_member" => {
            let mut brief = headline("Remove a multisig member");
            add_optional_fact(
                &mut brief,
                "old_member",
                "Member to remove",
                arg("old_member"),
                display_json,
            );
            brief
        }
        "multisig_change_threshold" => {
            let mut brief = headline("Change the approval threshold");
            add_optional_fact(
                &mut brief,
                "new_threshold",
                "New threshold",
                arg("new_threshold"),
                display_json,
            );
            brief
        }
        "multisig_set_time_lock" => {
            let mut brief = headline("Change the time lock");
            add_optional_fact(
                &mut brief,
                "time_lock",
                "New time lock",
                arg("time_lock"),
                format_seconds,
            );
            brief
        }
        "multisig_set_config_authority" => {
            let mut brief = headline("Change the multisig config authority");
            add_optional_fact(
                &mut brief,
                "new_config_authority",
                "New config authority",
                arg("config_authority"),
                display_json,
            );
            brief
        }
        "multisig_set_rent_collector" => {
            let mut brief = headline("Change the rent collector");
            if let Some(collector) = arg("rent_collector") {
                brief.facts.push(fact(
                    "rent_collector",
                    "New rent collector",
                    if collector.is_null() {
                        "None".to_owned()
                    } else {
                        display_json(collector)
                    },
                ));
            }
            brief
        }
        "multisig_add_spending_limit" => {
            let mut brief = headline("Add a spending limit");
            if let Some(args) = args {
                add_spending_limit_facts(&mut brief, args);
            }
            brief
        }
        "multisig_remove_spending_limit" => {
            let mut brief = headline("Remove a spending limit");
            add_optional_fact(
                &mut brief,
                "spending_limit",
                "Spending limit",
                account("spending_limit").as_ref(),
                display_json,
            );
            brief
        }
        "config_transaction_create" => {
            let mut brief = headline("Propose a multisig configuration change");
            let actions = arg("actions")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            for (index, action) in actions.iter().enumerate() {
                brief.facts.push(fact(
                    &format!("action_{}", index + 1),
                    &format!("Change {}", index + 1),
                    format_config_action(action),
                ));
            }
            brief
        }
        "config_transaction_execute" => headline("Execute an approved configuration change"),
        "vault_transaction_create" | "batch_add_transaction" => {
            let mut brief = headline(if instruction.instruction_name == "batch_add_transaction" {
                "Add a transaction to a batch proposal"
            } else {
                "Propose a vault transaction"
            });
            add_vault_fact(&mut brief, instruction, arg("vault_index"));
            brief.facts.push(fact(
                "proposed_instructions",
                "Proposed instructions",
                instruction.proposed_instructions.len().to_string(),
            ));
            add_ephemeral_signer_fact(&mut brief, arg("ephemeral_signers"));
            add_extra_signer_fact(&mut brief, instruction, arg("vault_index"));
            brief
        }
        "vault_transaction_create_from_buffer" => {
            let mut brief = headline("Propose a vault transaction from a buffer");
            add_vault_fact(&mut brief, instruction, arg("vault_index"));
            brief.facts.push(fact(
                "proposed_instructions",
                "Proposed instructions",
                "Stored in the transaction buffer account; inspect the transactions that wrote it"
                    .to_owned(),
            ));
            add_ephemeral_signer_fact(&mut brief, arg("ephemeral_signers"));
            brief
        }
        "transaction_buffer_create" => {
            let mut brief = headline("Start a transaction buffer");
            add_vault_fact(&mut brief, instruction, arg("vault_index"));
            let written = arg("buffer")
                .and_then(Value::as_str)
                .map(|hex| hex.len() / 2);
            if let (Some(written), Some(size)) =
                (written, arg("final_buffer_size").and_then(Value::as_u64))
            {
                brief.facts.push(fact(
                    "buffer_size",
                    "Buffer contents",
                    format!("{written} of {size} bytes"),
                ));
                brief.facts.push(fact(
                    "proposed_instructions",
                    "Proposed instructions",
                    if written as u64 == size {
                        instruction.proposed_instructions.len().to_string()
                    } else {
                        "Not shown until the buffer is complete".to_owned()
                    },
                ));
            }
            add_extra_signer_fact(&mut brief, instruction, arg("vault_index"));
            brief
        }
        "transaction_buffer_extend" => {
            let mut brief = headline("Extend a transaction buffer");
            if let Some(written) = arg("buffer").and_then(Value::as_str) {
                brief.facts.push(fact(
                    "bytes_added",
                    "Bytes added",
                    (written.len() / 2).to_string(),
                ));
            }
            brief
        }
        "transaction_buffer_close" => headline("Close a transaction buffer"),
        "vault_transaction_execute" | "batch_execute_transaction" => {
            let mut brief = headline(
                if instruction.instruction_name == "batch_execute_transaction" {
                    "Execute the next transaction of an approved batch"
                } else {
                    "Execute an approved vault transaction"
                },
            );
            brief.facts.push(fact(
                "executed_instructions",
                "Instructions to execute",
                "Stored on-chain when the proposal was created; inspect that transaction to review them".to_owned(),
            ));
            brief
        }
        "batch_create" => {
            let mut brief = headline("Create a batch proposal");
            add_vault_fact(&mut brief, instruction, arg("vault_index"));
            brief
        }
        "proposal_create" => {
            let draft = arg("draft").and_then(Value::as_bool).unwrap_or(false);
            let mut brief = headline(if draft {
                "Create a draft proposal"
            } else {
                "Open a proposal for voting"
            });
            add_optional_fact(
                &mut brief,
                "transaction_index",
                "Transaction index",
                arg("transaction_index"),
                display_json,
            );
            brief
        }
        "proposal_activate" => headline("Open a draft proposal for voting"),
        "proposal_approve" => headline("Approve a proposal"),
        "proposal_reject" => headline("Reject a proposal"),
        "proposal_cancel" | "proposal_cancel_v2" => headline("Cancel an approved proposal"),
        "spending_limit_use" => {
            let mut brief = headline("Spend from a spending limit");
            add_optional_fact(
                &mut brief,
                "amount",
                "Amount",
                arg("amount"),
                format_base_units,
            );
            add_optional_fact(
                &mut brief,
                "decimals",
                "Mint decimals",
                arg("decimals"),
                display_json,
            );
            add_optional_fact(
                &mut brief,
                "destination",
                "Destination",
                account("destination").as_ref(),
                display_json,
            );
            add_optional_fact(
                &mut brief,
                "mint",
                "Mint",
                account("mint").as_ref(),
                display_json,
            );
            brief
        }
        "config_transaction_accounts_close"
        | "vault_transaction_accounts_close"
        | "vault_batch_transaction_account_close"
        | "batch_accounts_close" => {
            let mut brief = headline("Close finished proposal accounts and reclaim rent");
            add_optional_fact(
                &mut brief,
                "rent_collector",
                "Rent goes to",
                account("rent_collector").as_ref(),
                display_json,
            );
            brief
        }
        "program_config_init" => headline("Initialize the Squads program configuration"),
        "program_config_set_authority" => headline("Change the Squads program config authority"),
        "program_config_set_multisig_creation_fee" => {
            headline("Change the Squads multisig creation fee")
        }
        "program_config_set_treasury" => headline("Change the Squads treasury"),
        _ => return None,
    };
    // Who acts, on which multisig and proposal, leads every summary.
    let mut context = Vec::new();
    for (key, label) in [
        ("multisig", "Multisig"),
        ("proposal", "Proposal"),
        ("member", "Member"),
        ("creator", "Proposer"),
        ("config_authority", "Config authority"),
    ] {
        if brief.facts.iter().any(|fact| fact.key == key) {
            continue;
        }
        if let Some(Value::String(address)) = account(key) {
            context.push(fact(key, label, address));
        }
    }
    brief.facts.splice(0..0, context);
    add_optional_fact(&mut brief, "memo", "Memo", arg("memo"), display_json);
    Some(brief)
}

/// The proposal's `vault_index`, and that vault's address when the
/// instruction names a valid multisig account.
fn proposal_vault(
    instruction: &InstructionReport,
    index: Option<&Value>,
) -> Option<(u8, Option<String>)> {
    let index = u8::try_from(index?.as_u64()?).ok()?;
    let vault = instruction
        .accounts
        .iter()
        .find(|account| account.key == "multisig")
        .and_then(|multisig| vault_address(&multisig.address, index));
    Some((index, vault))
}

fn add_vault_fact(
    brief: &mut InstructionBrief,
    instruction: &InstructionReport,
    index: Option<&Value>,
) {
    let Some((index, vault)) = proposal_vault(instruction, index) else {
        return;
    };
    brief.facts.push(fact(
        "vault",
        "Executes as",
        match vault {
            Some(vault) => format!("{vault} (vault {index})"),
            None => format!("Vault {index}"),
        },
    ));
}

fn add_ephemeral_signer_fact(brief: &mut InstructionBrief, count: Option<&Value>) {
    if let Some(count) = count.and_then(Value::as_u64).filter(|count| *count > 0) {
        brief.facts.push(fact(
            "ephemeral_signers",
            "Ephemeral signers",
            format!("{count} program-derived signer(s) created at execution"),
        ));
    }
}

/// The vault signs proposed instructions at execution. Any other signer must
/// be an ephemeral signer or a wallet that co-signs the execution.
fn add_extra_signer_fact(
    brief: &mut InstructionBrief,
    instruction: &InstructionReport,
    index: Option<&Value>,
) {
    let vault = proposal_vault(instruction, index).and_then(|(_, vault)| vault);
    let mut signers: Vec<&str> = instruction
        .proposed_instructions
        .iter()
        .flat_map(|inner| &inner.accounts)
        .filter(|account| account.signer && Some(&account.address) != vault.as_ref())
        .map(|account| account.address.as_str())
        .collect();
    signers.sort_unstable();
    signers.dedup();
    if !signers.is_empty() {
        brief.facts.push(fact(
            "other_signers",
            "Signers other than the vault",
            signers.join("\n"),
        ));
    }
}

fn add_spending_limit_facts(brief: &mut InstructionBrief, limit: &Value) {
    add_optional_fact(
        brief,
        "amount",
        "Amount per period",
        limit.get("amount"),
        format_base_units,
    );
    add_optional_fact(brief, "mint", "Mint", limit.get("mint"), display_json);
    add_optional_fact(
        brief,
        "period",
        "Period",
        limit.get("period").and_then(|period| period.get("variant")),
        display_json,
    );
    add_optional_fact(
        brief,
        "vault_index",
        "Vault index",
        limit.get("vault_index"),
        display_json,
    );
    add_optional_fact(
        brief,
        "members",
        "Members who may spend",
        limit.get("members"),
        display_json,
    );
    if let Some(destinations) = limit.get("destinations").and_then(Value::as_array) {
        brief.facts.push(fact(
            "destinations",
            "Allowed destinations",
            if destinations.is_empty() {
                "Any destination".to_owned()
            } else {
                display_json(&Value::Array(destinations.clone()))
            },
        ));
    }
}

fn format_member(member: &Value) -> String {
    let permissions = member
        .get("permissions")
        .and_then(|permissions| permissions.get("mask"))
        .and_then(Value::as_u64)
        .and_then(|mask| u8::try_from(mask).ok())
        .map(format_permissions)
        .unwrap_or_else(|| "unknown permissions".to_owned());
    match member.get("key") {
        Some(key) => format!("{} ({permissions})", display_json(key)),
        None => display_json(member),
    }
}

fn format_config_action(action: &Value) -> String {
    let fields = action.get("value");
    let field = |key: &str| fields.and_then(|fields| fields.get(key));
    let text = |key: &str| field(key).map(display_json).unwrap_or_default();
    match action.get("variant").and_then(Value::as_str) {
        Some("AddMember") => format!(
            "Add member {}",
            field("new_member").map(format_member).unwrap_or_default()
        ),
        Some("RemoveMember") => format!("Remove member {}", text("old_member")),
        Some("ChangeThreshold") => format!("Change threshold to {}", text("new_threshold")),
        Some("SetTimeLock") => format!(
            "Set time lock to {}",
            field("new_time_lock")
                .map(format_seconds)
                .unwrap_or_default()
        ),
        Some("AddSpendingLimit") => format!(
            "Add a spending limit of {} of mint {} per {} from vault {}",
            field("amount").map(format_base_units).unwrap_or_default(),
            text("mint"),
            field("period")
                .and_then(|period| period.get("variant"))
                .map(display_json)
                .unwrap_or_default(),
            text("vault_index"),
        ),
        Some("RemoveSpendingLimit") => format!("Remove spending limit {}", text("spending_limit")),
        Some("SetRentCollector") => match field("new_rent_collector") {
            Some(Value::Null) | None => "Remove the rent collector".to_owned(),
            Some(collector) => format!("Set rent collector to {}", display_json(collector)),
        },
        _ => display_json(action),
    }
}

fn format_seconds(value: &Value) -> String {
    value_to_u64(value)
        .map(|seconds| format!("{seconds} seconds"))
        .unwrap_or_else(|| display_json(value))
}

fn headline(text: &str) -> InstructionBrief {
    InstructionBrief {
        headline: text.to_owned(),
        facts: Vec::new(),
    }
}

fn fact(key: &str, label: &str, value: String) -> BriefFact {
    BriefFact {
        key: key.to_owned(),
        label: label.to_owned(),
        value,
    }
}

fn snapshot_add_brief(text: &str, accounts: &[AccountReport]) -> InstructionBrief {
    InstructionBrief {
        headline: text.to_owned(),
        facts: vec![fact(
            "proposal_count",
            "Proposals to add",
            accounts
                .iter()
                .filter(|account| account.key.is_empty())
                .count()
                .to_string(),
        )],
    }
}

fn vault_config_brief(arguments: &[FieldReport], accounts: &[AccountReport]) -> InstructionBrief {
    let params = argument_value(arguments, "params");
    let mut brief = headline("Change Vault settings");
    for field in CONFIG_ARGUMENTS {
        add_optional_fact(
            &mut brief,
            field.key,
            field.label,
            params.and_then(|params| params.get(field.key)),
            field.format,
        );
    }
    add_optional_fact(
        &mut brief,
        "oracle_wrapper",
        "Oracle configuration",
        params.and_then(|params| params.get("oracle_wrapper")),
        display_json,
    );
    // These changes are encoded as optional accounts rather than arguments.
    for field in CONFIG_ACCOUNTS {
        if let Some(account) = accounts
            .iter()
            .find(|account| account.key == field.key && !account.omitted)
        {
            brief
                .facts
                .push(fact(field.key, field.label, account.address.clone()));
        }
    }
    brief
}

fn flow_control_brief(arguments: &[FieldReport], action: &str) -> InstructionBrief {
    let params = argument_value(arguments, "params");
    InstructionBrief {
        headline: format!("{action} selected Vault flows"),
        facts: [("deposits", "Deposits"), ("redemptions", "Redemptions")]
            .into_iter()
            .map(|(flow, label)| {
                let selected = params
                    .and_then(|params| params.get(flow))
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                fact(
                    flow,
                    label,
                    if selected { action } else { "No change" }.to_owned(),
                )
            })
            .collect(),
    }
}

fn proposal_brief(
    arguments: &[FieldReport],
    text: &str,
    amount_key: &str,
    amount_label: &str,
) -> InstructionBrief {
    let params = argument_value(arguments, "params");
    let mut brief = headline(text);
    add_optional_fact(
        &mut brief,
        amount_key,
        amount_label,
        params.and_then(|params| params.get(amount_key)),
        format_base_units,
    );
    add_optional_fact(
        &mut brief,
        "proposal_id",
        "Proposal reference",
        params.and_then(|params| params.get("proposal_id")),
        display_json,
    );
    brief
}

fn settlement_brief(
    arguments: &[FieldReport],
    text: &str,
    amount_key: &str,
    amount_label: &str,
) -> InstructionBrief {
    InstructionBrief {
        headline: text.to_owned(),
        facts: vec![fact(
            amount_key,
            amount_label,
            argument_value(arguments, amount_key)
                .map(format_base_units)
                .unwrap_or_else(|| "Not decoded".to_owned()),
        )],
    }
}

fn add_optional_fact(
    brief: &mut InstructionBrief,
    key: &str,
    label: &str,
    value: Option<&Value>,
    format: Formatter,
) {
    if let Some(value) = value.filter(|value| !value.is_null()) {
        brief.facts.push(fact(key, label, format(value)));
    }
}

fn argument_value<'a>(arguments: &'a [FieldReport], key: &str) -> Option<&'a Value> {
    arguments
        .iter()
        .find(|argument| argument.key == key)
        .map(|argument| &argument.raw_value)
}

fn format_basis_points(value: &Value) -> String {
    value_to_u64(value)
        .map(|points| format!("{points} bps ({}.{:02}%)", points / 100, points % 100))
        .unwrap_or_else(|| display_json(value))
}

fn format_base_units(value: &Value) -> String {
    value_to_u64(value)
        .map(|amount| format!("{amount} base units"))
        .unwrap_or_else(|| display_json(value))
}

fn value_to_u64(value: &Value) -> Option<u64> {
    value
        .as_u64()
        .or_else(|| value.as_str().and_then(|value| value.parse().ok()))
}
