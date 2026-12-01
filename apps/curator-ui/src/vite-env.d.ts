/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly PUBLIC_PRIVY_APP_ID?: string;
  readonly PUBLIC_PRIVY_CLIENT_ID?: string;
  readonly PUBLIC_SOLANA_RPC_URL?: string;
  readonly PUBLIC_VAULT_PROGRAM_ID?: string;
  readonly PUBLIC_RBAC_PROGRAM_ID?: string;
  readonly PUBLIC_VAULT_ADDRESS?: string;
  readonly PUBLIC_VAULT_ID?: string;
  readonly PUBLIC_ORACLE_WRAPPER_PROGRAM_ID?: string;
  readonly VITE_PRIVY_APP_ID?: string;
  readonly VITE_PRIVY_CLIENT_ID?: string;
  readonly VITE_ENABLE_REACT_STRICT_MODE?: string;
  readonly VITE_CURATOR_BACKEND_URL?: string;
  readonly VITE_SOLANA_RPC_URL?: string;
  readonly VITE_VAULT_PROGRAM_ID?: string;
  readonly VITE_RBAC_PROGRAM_ID?: string;
  readonly VITE_VAULT_ADDRESS?: string;
  readonly VITE_VAULT_ID?: string;
  readonly VITE_CURATOR_AUTHORITY?: string;
  readonly VITE_RBAC_ADMIN_ADDRESS?: string;
  readonly VITE_RBAC_PERMISSION_AUTHORITY?: string;
  readonly VITE_RBAC_AUTHORITY_PDA?: string;
  readonly VITE_PROTOCOL_MANAGER_ADDRESS?: string;
  readonly VITE_OPERATOR_ADDRESS?: string;
  readonly VITE_KYC_MANAGER_ADDRESS?: string;
  readonly VITE_FREEZE_AUTHORITY_ADDRESS?: string;
  readonly VITE_SAMPLE_INVESTOR?: string;
  readonly VITE_USDC_MINT?: string;
  readonly VITE_VTOKEN_MINT?: string;
  readonly VITE_USDC_VAULT?: string;
  readonly VITE_VTOKEN_VAULT?: string;
  readonly VITE_FEE_RECIPIENT?: string;
  readonly VITE_OFFBOARD_DESTINATION?: string;
  readonly VITE_COMPLIANCE_AUTHORITY?: string;
  readonly VITE_ORACLE_WRAPPER_PROGRAM_ID?: string;
  readonly VITE_VTOKEN_ORACLE_WRAPPER_CONFIG?: string;
  readonly VITE_VTOKEN_PRICE_FEED?: string;
  readonly VITE_USDC_ORACLE_WRAPPER_CONFIG?: string;
  readonly VITE_USDC_PRICE_FEED?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
