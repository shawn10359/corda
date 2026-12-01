locals {
  rg_name   = "rg-${var.environment}-corda-protocol" # matches convention: rg-devnet-vault, rg-devnet-corda-protocol
  prefix    = "corda-protocol-${var.environment}"
  namespace = "corda-protocol-${var.environment}"
  common_tags = {
    environment = var.environment
    project     = "corda-protocol"
    managed_by  = "terraform"
  }
}

# ─── Resource Group ───────────────────────────────────────────────────────────

resource "azurerm_resource_group" "main" {
  name     = local.rg_name
  location = var.location
  tags     = local.common_tags
}

# ─── AKS Cluster ──────────────────────────────────────────────────────────────

resource "azurerm_kubernetes_cluster" "main" {
  name                = "${local.prefix}-aks"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  dns_prefix          = "${local.prefix}-aks"

  default_node_pool {
    name       = "system"
    node_count = var.aks_node_count
    vm_size    = var.aks_node_vm_size
  }

  oidc_issuer_enabled = true

  identity {
    type = "SystemAssigned"
  }

  tags = local.common_tags
}

# ─── ACR data source (used for outputs only) ──────────────────────────────────

data "azurerm_container_registry" "devnet" {
  name                = "devnetvaultregistry"
  resource_group_name = "rg-devnet-vault"
}

# ─── Key Vault ────────────────────────────────────────────────────────────────

resource "azurerm_key_vault" "main" {
  name                          = "${local.prefix}-kv"
  location                      = azurerm_resource_group.main.location
  resource_group_name           = azurerm_resource_group.main.name
  tenant_id                     = var.tenant_id
  sku_name                      = "standard"
  soft_delete_retention_days    = 7
  purge_protection_enabled      = false
  public_network_access_enabled = false
  tags                          = local.common_tags
}

# Allow the pipeline (current caller) to manage secrets
data "azurerm_client_config" "current" {}

resource "azurerm_key_vault_access_policy" "pipeline" {
  key_vault_id = azurerm_key_vault.main.id
  tenant_id    = var.tenant_id
  object_id    = data.azurerm_client_config.current.object_id

  secret_permissions = ["Get", "List", "Set", "Delete"]
}

# ─── Azure Database for PostgreSQL Flexible Server ────────────────────────────

resource "azurerm_postgresql_flexible_server" "main" {
  name                          = "${local.prefix}-postgres"
  resource_group_name           = azurerm_resource_group.main.name
  location                      = azurerm_resource_group.main.location
  version                       = "16"
  administrator_login           = var.postgres_admin_login
  administrator_password        = var.postgres_admin_password
  storage_mb                    = var.postgres_storage_mb
  sku_name                      = var.postgres_sku
  zone                          = "1"
  public_network_access_enabled = true

  tags = local.common_tags
}

resource "azurerm_postgresql_flexible_server_firewall_rule" "allow_aks_outbound" {
  name             = "allow-aks-outbound"
  server_id        = azurerm_postgresql_flexible_server.main.id
  start_ip_address = "4.234.65.102"
  end_ip_address   = "4.234.65.102"
}

resource "azurerm_postgresql_flexible_server_database" "indexer" {
  name      = "corda_indexer"
  server_id = azurerm_postgresql_flexible_server.main.id
  collation = "en_US.utf8"
  charset   = "utf8"
}

# ─── Kubernetes Namespace ─────────────────────────────────────────────────────

resource "kubernetes_namespace" "main" {
  metadata {
    name = local.namespace
    labels = {
      environment = var.environment
      managed_by  = "terraform"
    }
  }
  depends_on = [azurerm_kubernetes_cluster.main]
}

# ─── Image Pull Secret (Artifactory via public software.r3.com) ───────────────

resource "kubernetes_secret" "artifactory_pull" {
  metadata {
    name      = "artifactory-pull"
    namespace = kubernetes_namespace.main.metadata[0].name
  }

  type = "kubernetes.io/dockerconfigjson"

  data = {
    ".dockerconfigjson" = jsonencode({
      auths = {
        "protocol-deployment-devnet.software.r3.com" = {
          username = var.artifactory_username
          password = var.artifactory_password
          auth     = base64encode("${var.artifactory_username}:${var.artifactory_password}")
        }
      }
    })
  }

  depends_on = [kubernetes_namespace.main]
}

# ─── DB Password Secret in Kubernetes ────────────────────────────────────────

resource "kubernetes_secret" "indexer_database" {
  metadata {
    name      = "indexer-database"
    namespace = kubernetes_namespace.main.metadata[0].name
  }

  data = {
    password = var.postgres_admin_password
  }

  depends_on = [kubernetes_namespace.main]
}

# ─── Helius WebSocket Secret ──────────────────────────────────────────────────

resource "kubernetes_secret" "helius" {
  metadata {
    name      = "helius-credentials"
    namespace = kubernetes_namespace.main.metadata[0].name
  }

  data = {
    rpc-url       = var.helius_rpc_url
    websocket-url = var.helius_websocket_url
  }

  depends_on = [kubernetes_namespace.main]
}

# ─── Investor Gateway Secrets ─────────────────────────────────────────────────

# The gateway's Hypernative API client secret. Its client id is not a secret and comes from
# the chart's values-devnet-demo.yaml overlay, so it must be the one paired with this secret.
resource "kubernetes_secret" "investor_gateway_hypernative" {
  metadata {
    name      = "investor-gateway-hypernative"
    namespace = kubernetes_namespace.main.metadata[0].name
  }

  data = {
    clientSecret = var.hypernative_client_secret
  }

  depends_on = [kubernetes_namespace.main]
}

# The on-chain keypair secrets are deliberately absent here. Every one of them is generated
# inside this namespace by protocol-init's keygen phase, which deploy-all runs as a
# Kubernetes Job, so no private key reaches Terraform, this stack's state, or the build agent.
# tools/protocol-init/src/keys.rs is the list of what gets created; the phase creates each
# secret when absent and can neither read nor overwrite one, and deleting the namespace
# removes them.

# ─── Ingress Public IPs ───────────────────────────────────────────────────────

resource "azurerm_public_ip" "curator_ingress" {
  name                = "curator-devnet-ingress-ip"
  resource_group_name = azurerm_kubernetes_cluster.main.node_resource_group
  location            = var.location
  allocation_method   = "Static"
  sku                 = "Standard"
  domain_name_label   = "curator-devnet"
  tags                = local.common_tags
}

resource "azurerm_public_ip" "investor_ui_ingress" {
  name                = "investor-ui-devnet-ingress-ip"
  resource_group_name = azurerm_kubernetes_cluster.main.node_resource_group
  location            = var.location
  allocation_method   = "Static"
  sku                 = "Standard"
  domain_name_label   = "investor-ui-devnet"
  tags                = local.common_tags
}

# ─── Ingress-NGINX Controllers ────────────────────────────────────────────────

resource "helm_release" "ingress_nginx_curator" {
  name             = "ingress-nginx-curator"
  repository       = "https://kubernetes.github.io/ingress-nginx"
  chart            = "ingress-nginx"
  namespace        = "ingress-nginx"
  create_namespace = true

  set {
    name  = "controller.ingressClassResource.name"
    value = "nginx-curator"
  }
  set {
    name  = "controller.ingressClass"
    value = "nginx-curator"
  }
  set {
    name  = "controller.service.loadBalancerIP"
    value = azurerm_public_ip.curator_ingress.ip_address
  }
  set {
    name  = "controller.service.annotations.service\\.beta\\.kubernetes\\.io/azure-load-balancer-resource-group"
    value = azurerm_kubernetes_cluster.main.node_resource_group
  }
  set {
    name  = "controller.service.annotations.service\\.beta\\.kubernetes\\.io/azure-load-balancer-health-probe-request-path"
    value = "/healthz"
  }
  set {
    name  = "controller.service.externalTrafficPolicy"
    value = "Local"
  }

  depends_on = [azurerm_kubernetes_cluster.main, azurerm_public_ip.curator_ingress]
}

resource "helm_release" "ingress_nginx_investor" {
  name             = "ingress-nginx-investor"
  repository       = "https://kubernetes.github.io/ingress-nginx"
  chart            = "ingress-nginx"
  namespace        = "ingress-nginx"
  create_namespace = true

  set {
    name  = "controller.ingressClassResource.name"
    value = "nginx-investor"
  }
  set {
    name  = "controller.ingressClass"
    value = "nginx-investor"
  }
  set {
    name  = "controller.service.loadBalancerIP"
    value = azurerm_public_ip.investor_ui_ingress.ip_address
  }
  set {
    name  = "controller.service.annotations.service\\.beta\\.kubernetes\\.io/azure-load-balancer-resource-group"
    value = azurerm_kubernetes_cluster.main.node_resource_group
  }
  set {
    name  = "controller.service.annotations.service\\.beta\\.kubernetes\\.io/azure-load-balancer-health-probe-request-path"
    value = "/healthz"
  }
  set {
    name  = "controller.service.externalTrafficPolicy"
    value = "Local"
  }

  depends_on = [azurerm_kubernetes_cluster.main, azurerm_public_ip.investor_ui_ingress]
}

