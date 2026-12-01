// Every IDL under `idls/` (except the vendored Squads one) is a symlink into `target/idl`, so
// `scripts/build-idls.sh` has to have run before this crate builds.
pub mod oracle_wrapper;
pub mod oracle_wrapper_local;
pub mod rbac;
pub mod squads;
pub mod vault;

use anchor_lang::error::ErrorCode;
use anchor_lang::ZeroCopy;

/// Reads and writes the data of a zero-copy account, whether generated here or defined in a
/// program crate. Use it instead of the generated `try_deserialize`, which panics unless the data
/// is exactly the account's size.
pub trait ZeroCopyAccountExt: ZeroCopy {
    /// Decodes the account the way the program's `AccountLoader` reads it, so bytes past the
    /// account's size are ignored and too few bytes are an error.
    fn try_decode(data: &[u8]) -> anchor_lang::Result<Self> {
        let body = data
            .strip_prefix(Self::DISCRIMINATOR)
            .ok_or(ErrorCode::AccountDiscriminatorMismatch)?;
        let body = body
            .get(..size_of::<Self>())
            .ok_or(ErrorCode::AccountDidNotDeserialize)?;
        Ok(bytemuck::pod_read_unaligned(body))
    }

    fn to_account_data(&self) -> Vec<u8> {
        [Self::DISCRIMINATOR, bytemuck::bytes_of(self)].concat()
    }
}

impl<T: ZeroCopy> ZeroCopyAccountExt for T {}

#[cfg(test)]
mod tests {
    use super::rbac::accounts::VaultAuthority;
    use super::*;
    use anchor_lang::prelude::Pubkey;
    use bytemuck::Zeroable;
    use vault::accounts::Vault;

    #[test]
    fn too_short_a_zero_copy_account_is_an_error() {
        let data = VaultAuthority::zeroed().to_account_data();

        assert!(VaultAuthority::try_decode(&data[..data.len() - 1]).is_err());
    }

    #[test]
    fn a_zero_copy_account_of_another_type_is_an_error() {
        let data = VaultAuthority::zeroed().to_account_data();

        assert!(Vault::try_decode(&data).is_err());
    }

    #[test]
    fn bytes_past_a_zero_copy_account_are_ignored() {
        let authority = VaultAuthority {
            rent_destination: Pubkey::new_from_array([7; 32]),
            ..VaultAuthority::zeroed()
        };
        let mut data = authority.to_account_data();
        data.extend([1; 16]);

        let decoded = VaultAuthority::try_decode(&data).unwrap();

        assert_eq!(decoded.rent_destination, Pubkey::new_from_array([7; 32]));
    }
}
