#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage:
  scripts/new-program.sh <program-name>
  scripts/new-program.sh --program <program-name>
  scripts/new-program.sh [--template <program-name>]

Notes:
  - program name becomes the folder under programs/
  - program name becomes the Anchor program crate name
  - template defaults to programs/liquidity if it exists
USAGE
}

PROGRAM_NAME=""
TEMPLATE_NAME=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --program)
      PROGRAM_NAME="${2:-}"
      shift 2
      ;;
    --template)
      TEMPLATE_NAME="${2:-}"
      shift 2
      ;;
    *)
      if [[ -z "$PROGRAM_NAME" ]]; then
        PROGRAM_NAME="$1"
      else
        echo "Unexpected argument: $1" >&2
        usage >&2
        exit 1
      fi
      shift
      ;;
  esac
done

if [[ -z "$PROGRAM_NAME" ]]; then
  read -r -p "Program name: " PROGRAM_NAME
fi

if [[ -z "$PROGRAM_NAME" ]]; then
  echo "Program name is required." >&2
  exit 1
fi

if [[ "$PROGRAM_NAME" =~ - ]]; then
  program_normalized="${PROGRAM_NAME//-/_}"
  echo "Program name contains '-', normalizing to '$program_normalized'." >&2
  PROGRAM_NAME="$program_normalized"
fi

if [[ ! "$PROGRAM_NAME" =~ ^[a-z][a-z0-9_]*$ ]]; then
  echo "Program name must be snake_case and start with a letter." >&2
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 is required to rename files. Install Python 3 and retry." >&2
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROGRAMS_DIR="$ROOT_DIR/programs"
DEST_DIR="$PROGRAMS_DIR/$PROGRAM_NAME"

mkdir -p "$PROGRAMS_DIR"

if [[ -e "$DEST_DIR" ]]; then
  echo "Destination already exists: $DEST_DIR" >&2
  exit 1
fi

TEMPLATE_DIR=""
if [[ -n "$TEMPLATE_NAME" ]]; then
  TEMPLATE_DIR="$PROGRAMS_DIR/$TEMPLATE_NAME"
elif [[ -d "$PROGRAMS_DIR/liquidity" ]]; then
  TEMPLATE_DIR="$PROGRAMS_DIR/liquidity"
else
  program_dirs=()
  while IFS= read -r -d '' dir; do
    program_dirs+=("$dir")
  done < <(find "$PROGRAMS_DIR" -mindepth 1 -maxdepth 1 -type d -print0)
  if [[ ${#program_dirs[@]} -eq 1 ]]; then
    TEMPLATE_DIR="${program_dirs[0]}"
  fi
fi

if [[ -n "$TEMPLATE_DIR" && ! -d "$TEMPLATE_DIR" ]]; then
  echo "Template program not found: $TEMPLATE_DIR" >&2
  exit 1
fi

mkdir -p "$DEST_DIR"
if [[ -n "$TEMPLATE_DIR" ]]; then
  if command -v rsync >/dev/null 2>&1; then
    rsync -a --exclude target --exclude .anchor "$TEMPLATE_DIR/" "$DEST_DIR/"
  else
    cp -R "$TEMPLATE_DIR/." "$DEST_DIR"
    rm -rf "$DEST_DIR/target" "$DEST_DIR/.anchor"
  fi
else
  mkdir -p "$DEST_DIR/src"
fi

ANCHOR_VERSION="$(ROOT_DIR="$ROOT_DIR" python3 - <<'PY'
import os
import re
from pathlib import Path

root = Path(os.environ["ROOT_DIR"])
path = root / "Anchor.toml"
version = "0.32.1"
if path.exists():
    text = path.read_text()
    match = re.search(r'anchor_version\s*=\s*"([^"]+)"', text)
    if match:
        version = match.group(1)
print(version)
PY
)"

if [[ ! -f "$DEST_DIR/Cargo.toml" ]]; then
  cat > "$DEST_DIR/Cargo.toml" <<EOF
[package]
name = "$PROGRAM_NAME"
version = "0.1.0"
description = "Created with Anchor"
edition = "2021"

[lib]
crate-type = ["cdylib", "lib"]
name = "$PROGRAM_NAME"

[features]
no-entrypoint = []
no-idl = []
no-log-ix-name = []
cpi = ["no-entrypoint"]
default = []

[dependencies]
anchor-lang = "$ANCHOR_VERSION"
anchor-spl = "$ANCHOR_VERSION"
EOF
fi

if [[ ! -f "$DEST_DIR/src/lib.rs" ]]; then
  cat > "$DEST_DIR/src/lib.rs" <<EOF
use anchor_lang::prelude::*;
use anchor_lang::solana_program::program_option::COption;
use anchor_spl::token::{self, Mint, MintTo, Token, TokenAccount};

declare_id!("11111111111111111111111111111111");

#[program]
pub mod $PROGRAM_NAME {
    use super::*;

    pub fn initialize_mint(_ctx: Context<InitializeMint>, _decimals: u8) -> Result<()> {
        Ok(())
    }

    pub fn mint_to_user(ctx: Context<MintToUser>, amount: u64) -> Result<()> {
        let cpi_ctx = CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            MintTo {
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.destination.to_account_info(),
                authority: ctx.accounts.authority.to_account_info(),
            },
        );
        token::mint_to(cpi_ctx, amount)
    }
}

#[derive(Accounts)]
#[instruction(decimals: u8)]
pub struct InitializeMint<'info> {
    #[account(
        init,
        payer = payer,
        mint::decimals = decimals,
        mint::authority = payer,
        mint::freeze_authority = payer
    )]
    pub mint: Account<'info, Mint>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct MintToUser<'info> {
    #[account(
        mut,
        constraint = mint.mint_authority == COption::Some(authority.key())
    )]
    pub mint: Account<'info, Mint>,
    #[account(
        mut,
        constraint = destination.mint == mint.key()
    )]
    pub destination: Account<'info, TokenAccount>,
    pub authority: Signer<'info>,
    pub token_program: Program<'info, Token>,
}
EOF
fi

PROGRAM_NAME="$PROGRAM_NAME" DEST_DIR="$DEST_DIR" python3 - <<'PY'
import os
import re
from pathlib import Path

dest_dir = Path(os.environ["DEST_DIR"])
new_name = os.environ["PROGRAM_NAME"]
placeholder = "11111111111111111111111111111111"

def pascal(name: str) -> str:
    parts = re.split(r"[-_]+", name)
    return "".join(p.capitalize() for p in parts if p)

# Update Cargo.toml package/lib names if present
cargo_toml = dest_dir / "Cargo.toml"
if cargo_toml.exists():
    text = cargo_toml.read_text()
    text = re.sub(r'(?ms)(\[package\].*?^name\s*=\s*")([^"]+)(")', rf'\1{new_name}\3', text, count=1)
    text = re.sub(r'(?ms)(\[lib\].*?^name\s*=\s*")([^"]+)(")', rf'\1{new_name}\3', text, count=1)
    cargo_toml.write_text(text)

# Update lib.rs module name + placeholder program id
lib_rs = dest_dir / "src" / "lib.rs"
if lib_rs.exists():
    text = lib_rs.read_text()
    text = re.sub(r'pub mod\s+[A-Za-z0-9_]+', f'pub mod {new_name}', text, count=1)
    if re.search(r'declare_id!\("([^"]*)"\)', text):
        text = re.sub(r'declare_id!\("([^"]*)"\)', f'declare_id!("{placeholder}")', text, count=1)
    else:
        anchor_use = re.search(r'^(use anchor_lang::prelude::\*;\s*)$', text, re.M)
        if anchor_use:
            start, end = anchor_use.span(1)
            text = text[:end] + f'\n\ndeclare_id!("{placeholder}");' + text[end:]
        else:
            text = f'declare_id!("{placeholder}");\n\n' + text
    lib_rs.write_text(text)
PY

ANCHOR_TOML="$ROOT_DIR/Anchor.toml"
if [[ -f "$ANCHOR_TOML" ]]; then
  PROGRAM_NAME="$PROGRAM_NAME" ANCHOR_TOML="$ANCHOR_TOML" python3 - <<'PY'
import os
import re
from pathlib import Path

program_name = os.environ["PROGRAM_NAME"]
path = Path(os.environ["ANCHOR_TOML"])
text = path.read_text()
placeholder = "11111111111111111111111111111111"

header_re = re.compile(r'^\[programs\.localnet\]\s*$', re.M)
entry_re = re.compile(rf'^\s*{re.escape(program_name)}\s*=\s*".*"$', re.M)

if not entry_re.search(text):
    if header_re.search(text):
        text = header_re.sub(lambda m: m.group(0) + f'\n{program_name} = "{placeholder}"', text, count=1)
    else:
        text = text.rstrip() + f'\n\n[programs.localnet]\n{program_name} = "{placeholder}"\n'
    path.write_text(text)
PY
fi

TESTS_DIR="$ROOT_DIR/tests"
mkdir -p "$TESTS_DIR"
TEMPLATE_TEST="$TESTS_DIR/liquidity.test.ts"
NEW_TEST="$TESTS_DIR/$PROGRAM_NAME.test.ts"

if [[ -f "$TEMPLATE_TEST" && ! -f "$NEW_TEST" ]]; then
  cp "$TEMPLATE_TEST" "$NEW_TEST"
  PROGRAM_NAME="$PROGRAM_NAME" TEST_PATH="$NEW_TEST" python3 - <<'PY'
import os
import re
from pathlib import Path

program_name = os.environ["PROGRAM_NAME"]
test_path = Path(os.environ["TEST_PATH"])

def pascal(name: str) -> str:
    parts = re.split(r"[-_]+", name)
    return "".join(p.capitalize() for p in parts if p)

text = test_path.read_text()
text = re.sub(r'anchor\.workspace\.\w+', f'anchor.workspace.{pascal(program_name)}', text)
text = re.sub(r'describe\("[^"]+"', f'describe("{program_name}"', text, count=1)
test_path.write_text(text)
PY
fi

# The new program's id. Minted here, then written into both places that have to agree
# with the keypair: Anchor.toml's [programs.localnet] and the declare_id! in lib.rs.
KEYPAIR_PATH="$ROOT_DIR/target/deploy/${PROGRAM_NAME}-keypair.json"
mkdir -p "$(dirname "$KEYPAIR_PATH")"
[[ -f "$KEYPAIR_PATH" ]] \
  || solana-keygen new --no-bip39-passphrase --silent --outfile "$KEYPAIR_PATH"
PROGRAM_ID="$(solana-keygen pubkey "$KEYPAIR_PATH")"

PROGRAM_NAME="$PROGRAM_NAME" PROGRAM_ID="$PROGRAM_ID" ROOT_DIR="$ROOT_DIR" python3 - <<'PATCH'
import os
import re
from pathlib import Path

name = os.environ["PROGRAM_NAME"]
program_id = os.environ["PROGRAM_ID"]
root = Path(os.environ["ROOT_DIR"])

anchor_toml = root / "Anchor.toml"
text = anchor_toml.read_text()
pattern = re.compile(rf"^(\s*{re.escape(name)}\s*=\s*)\"[^\"]*\"", re.M)
text, count = pattern.subn(lambda m: f'{m.group(1)}"{program_id}"', text)
if count == 0:
    raise SystemExit(f"No [programs.localnet] entry for {name} in {anchor_toml}")
anchor_toml.write_text(text)

lib_rs = root / "programs" / name / "src" / "lib.rs"
text = lib_rs.read_text()
text, count = re.subn(r'declare_id!\("[^"]*"\)', f'declare_id!("{program_id}")', text)
if count == 0:
    raise SystemExit(f"declare_id! not found in {lib_rs}")
lib_rs.write_text(text)
PATCH

echo "Program ID: $PROGRAM_ID"

echo "Created program: $DEST_DIR"
echo "Program name: $PROGRAM_NAME"
echo ""
echo "Next steps:"
echo "  anchor test"
echo "  # or"
echo "  npm run test"
