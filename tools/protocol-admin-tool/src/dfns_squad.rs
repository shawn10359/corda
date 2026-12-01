use program_clients::squads::accounts::Multisig;
use solana_rpc_client::rpc_client::RpcClient;
use squad_operation::types::{NamedSigner, SignerKind};
use squads_file::SquadsFileEntry;

pub fn dfns_child_squad_solo_member(
    rpc_client: &RpcClient,
    child: &SquadsFileEntry,
) -> Result<NamedSigner, String> {
    let multisig = Multisig::fetch(rpc_client, *child.multisig)?;
    let [member] = multisig.members.as_slice() else {
        return Err(format!(
            "{} {} has {} members; expected exactly one",
            child.name,
            child.multisig,
            multisig.members.len()
        ));
    };
    Ok(NamedSigner {
        name: format!("{} member", child.name),
        key: member.key,
        kind: SignerKind::DFNS,
    })
}
