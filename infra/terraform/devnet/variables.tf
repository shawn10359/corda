variable "location" {
  description = "Azure region"
  type        = string
  default     = "uksouth"
}

variable "environment" {
  description = "The name this stack's resources and its namespace carry. Not an environment name — devnet-demo is the environment that runs on it; see docs/ENVIRONMENTS.md."
  type        = string
  default     = "devnet"
}

variable "aks_node_count" {
  description = "Number of AKS nodes"
  type        = number
  default     = 2
}

variable "aks_node_vm_size" {
  description = "AKS node VM size"
  type        = string
  default     = "Standard_D2s_v3"
}

variable "postgres_sku" {
  description = "Azure Database for PostgreSQL Flexible Server SKU"
  type        = string
  default     = "B_Standard_B1ms"
}

variable "postgres_storage_mb" {
  description = "PostgreSQL storage in MB"
  type        = number
  default     = 32768 # 32 GB
}

variable "postgres_admin_login" {
  description = "PostgreSQL admin username"
  type        = string
  default     = "indexeradmin"
}

variable "postgres_admin_password" {
  description = "PostgreSQL admin password — passed via TF_VAR_postgres_admin_password env var, never hardcoded"
  type        = string
  sensitive   = true
}

variable "artifactory_username" {
  description = "Artifactory username (email) for image pull — passed via TF_VAR_artifactory_username"
  type        = string
  sensitive   = true
}

variable "artifactory_password" {
  description = "Artifactory API key/token for image pull — passed via TF_VAR_artifactory_password"
  type        = string
  sensitive   = true
}

variable "helius_rpc_url" {
  description = "Full Helius HTTP RPC URL including API key — passed via -var flag, never hardcoded"
  type        = string
  sensitive   = true
}

variable "helius_websocket_url" {
  description = "Full Helius WebSocket URL including API key — passed via -var flag, never hardcoded"
  type        = string
  sensitive   = true
}

variable "hypernative_client_secret" {
  description = "Hypernative x-client-secret for investor-gateway — passed via TF_VAR_hypernative_client_secret, never hardcoded"
  type        = string
  sensitive   = true
}

variable "tenant_id" {
  description = "Azure tenant ID — used for Key Vault access policy"
  type        = string
  default     = "a4be1f2e-2d10-4195-87cd-736aca9b672c"
}

variable "subscription_id" {
  description = "Azure subscription ID"
  type        = string
  default     = "bd59957a-b057-4540-a4c5-f696f47d0d46" # R3-Labs-Engineering
}
