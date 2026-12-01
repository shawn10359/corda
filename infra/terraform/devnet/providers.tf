terraform {
  required_version = ">= 1.5"

  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 3.110"
    }
    kubernetes = {
      source  = "hashicorp/kubernetes"
      version = "~> 2.30"
    }
  }

  # State stored in existing R3-Labs-Engineering tfstate storage account.
  # Export ARM_ACCESS_KEY before running terraform init/apply:
  #   ARM_ACCESS_KEY=$(az storage account keys list --account-name sttfstateprecommit -g rg-terraform-state --subscription bd59957a-b057-4540-a4c5-f696f47d0d46 --query "[0].value" -o tsv)
  backend "azurerm" {
    resource_group_name  = "rg-terraform-state"
    storage_account_name = "sttfstateprecommit"
    container_name       = "tfstate"
    key                  = "devnet-corda-protocol/terraform.tfstate"
    subscription_id      = "bd59957a-b057-4540-a4c5-f696f47d0d46"
  }
}

provider "azurerm" {
  subscription_id = "bd59957a-b057-4540-a4c5-f696f47d0d46"
  tenant_id       = "a4be1f2e-2d10-4195-87cd-736aca9b672c"
  features {
    key_vault {
      purge_soft_delete_on_destroy = false
    }
  }
}

provider "kubernetes" {
  host                   = azurerm_kubernetes_cluster.main.kube_config[0].host
  client_certificate     = base64decode(azurerm_kubernetes_cluster.main.kube_config[0].client_certificate)
  client_key             = base64decode(azurerm_kubernetes_cluster.main.kube_config[0].client_key)
  cluster_ca_certificate = base64decode(azurerm_kubernetes_cluster.main.kube_config[0].cluster_ca_certificate)
}

