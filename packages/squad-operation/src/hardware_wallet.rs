use retry_prompt::{retry, wait_for_enter, Error};
use solana_derivation_path::DerivationPath;
use solana_keypair::Signer;
use solana_remote_wallet::{
    remote_keypair::RemoteKeypair,
    remote_wallet::{maybe_wallet_manager, RemoteWalletType},
};
use solana_transaction::versioned::VersionedTransaction;

use crate::{display, transaction::signer_index, types::NamedSigner};

pub fn sign_with_hardware_wallet(
    transaction: &mut VersionedTransaction,
    signer: &NamedSigner,
) -> Result<(), Error> {
    let index = signer_index(transaction, signer.key)
        .ok_or_else(|| format!("{} is not among the transaction's signers", signer.name))?;
    let remote_keypair = retry(
        &format!("connecting {}'s hardware wallet", signer.name),
        || try_connect_hardware_wallet(signer).map_err(Error::Failed),
    )?;
    display::print_approve_on_device(&signer.name);
    transaction.signatures[index] = remote_keypair
        .try_sign_message(&transaction.message.serialize())
        .map_err(|e| format!("sign with {}'s device: {e}", signer.name))?;
    Ok(())
}

fn try_connect_hardware_wallet(signer: &NamedSigner) -> Result<RemoteKeypair, String> {
    wait_for_enter(&format!(
        "Connect {}'s Ledger or Trezor (pubkey {}) and unlock it; on a Ledger, \
         also open the Solana app. Then press Enter",
        signer.name, signer.key
    ))
    .map_err(|e| format!("read operator input: {e}"))?;
    let manager = maybe_wallet_manager()
        .map_err(|e| format!("initialize USB wallet manager: {e}"))?
        .ok_or_else(|| {
            "no USB wallet detected; is the device connected and unlocked?".to_string()
        })?;
    let (wallet_type, manufacturer, derivation_path) = manager
        .list_devices()
        .into_iter()
        .find_map(|device| {
            let (manufacturer, derivation_path) = resolve_wallet_details(&device.wallet_type)?;
            let pubkey = device
                .wallet_type
                .get_pubkey(&derivation_path, false)
                .ok()?;
            (pubkey == signer.key).then_some((device.wallet_type, manufacturer, derivation_path))
        })
        .ok_or_else(|| {
            format!(
                "no connected wallet holds {}'s pubkey {} at Solana account 1 \
                 (m/44'/501'/0' on a Ledger, m/44'/501'/0'/0' on a Trezor); is it the \
                 right device, unlocked, and (for a Ledger) with the Solana app open?",
                signer.name, signer.key
            )
        })?;
    let path = format!("usb://{manufacturer}{}", derivation_path.get_query());
    let remote_keypair = RemoteKeypair::new(wallet_type, derivation_path, true, path)
        .map_err(|e| format!("connect to {}'s hardware wallet: {e}", signer.name))?;
    if remote_keypair.pubkey != signer.key {
        return Err(format!(
            "connected device reports pubkey {}, expected {} to have pubkey {}",
            remote_keypair.pubkey, signer.name, signer.key
        ));
    }
    Ok(remote_keypair)
}

/// Returns the manufacturer name required for a `usb://` keypair URL, and
/// where Solana account 1 sits in the hardware wallet's app: `m/44'/501'/0'`
/// in Ledger Live and `m/44'/501'/0'/0'` in Trezor Suite. `None` for any other
/// wallet.
fn resolve_wallet_details(
    wallet_type: &RemoteWalletType,
) -> Option<(&'static str, DerivationPath)> {
    match wallet_type {
        RemoteWalletType::Ledger(_) => Some(("ledger", DerivationPath::new_bip44(Some(0), None))),
        RemoteWalletType::Trezor(_) => {
            Some(("trezor", DerivationPath::new_bip44(Some(0), Some(0))))
        }
        // Covers variants behind solana-remote-wallet features we don't enable
        // (e.g. `keystone`), which feature unification can enable implicitly.
        #[allow(unreachable_patterns)]
        _ => None,
    }
}
