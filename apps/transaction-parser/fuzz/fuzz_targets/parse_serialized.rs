#![no_main]

use std::sync::OnceLock;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use libfuzzer_sys::fuzz_target;
use transaction_parser::{parse_serialized, IdlRegistry, Network, MAX_TRANSACTION_BYTES};

static IDLS: OnceLock<IdlRegistry> = OnceLock::new();

fuzz_target!(|data: &[u8]| {
    // V1 supports 4096 bytes; the parser applies the smaller legacy/v0 limit.
    if data.len() > MAX_TRANSACTION_BYTES {
        return;
    }

    let registry = IDLS.get_or_init(|| IdlRegistry::bundled().expect("bundled IDLs must load"));
    if let Ok(report) = parse_serialized(&BASE64.encode(data), Network::Devnet, registry, None) {
        for instruction in report
            .instructions
            .iter()
            .filter(|instruction| instruction.contract_instruction && !instruction.decoded)
        {
            assert!(instruction.brief.is_none());
        }
    }
});
