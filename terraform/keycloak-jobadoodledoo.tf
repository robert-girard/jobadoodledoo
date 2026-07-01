terraform {
  required_version = ">= 1.6.0"

  required_providers {
    keycloak = {
      source  = "keycloak/keycloak"
      version = "~> 5.8"
    }
  }
}

# This file assumes the Keycloak server already exists.
# Provider credentials can be supplied through variables or KEYCLOAK_* env vars.
provider "keycloak" {
  url           = var.keycloak_url
  realm         = var.keycloak_admin_realm
  client_id     = var.keycloak_admin_client_id
  client_secret = var.keycloak_admin_client_secret
}

variable "keycloak_url" {
  description = "Base URL for the existing Keycloak instance, for example https://auth.example.com."
  type        = string
}

variable "keycloak_admin_realm" {
  description = "Realm used for Terraform provider authentication."
  type        = string
  default     = "master"
}

variable "keycloak_admin_client_id" {
  description = "Keycloak admin client id used by Terraform. Client credentials are recommended."
  type        = string
  default     = "terraform"
}

variable "keycloak_admin_client_secret" {
  description = "Keycloak admin client secret used by Terraform."
  type        = string
  sensitive   = true
}

variable "realm_name" {
  description = "Realm to create/manage for Jobadoodledoo."
  type        = string
  default     = "jobadoodledoo"
}

variable "browser_client_id" {
  description = "Public OIDC client id used by the browser app."
  type        = string
  default     = "jobadoodledoo"
}

variable "agent_client_id" {
  description = "Confidential service client id used by automated job ingestion."
  type        = string
  default     = "jobadoodledoo-agent"
}

variable "app_redirect_uris" {
  description = "Allowed browser redirect URIs."
  type        = list(string)
  default = [
    "http://localhost:3000/*",
  ]
}

variable "app_post_logout_redirect_uris" {
  description = "Allowed browser post-logout redirect URIs."
  type        = list(string)
  default = [
    "http://localhost:3000/*",
  ]
}

variable "app_web_origins" {
  description = "Allowed browser web origins."
  type        = list(string)
  default = [
    "http://localhost:3000",
  ]
}

variable "access_token_lifespan" {
  description = "Realm access token lifespan for Jobadoodledoo users."
  type        = string
  default     = "5m"
}

variable "sso_session_idle_timeout" {
  description = "Realm SSO idle timeout."
  type        = string
  default     = "8h"
}

variable "sso_session_max_lifespan" {
  description = "Realm SSO max lifespan."
  type        = string
  default     = "24h"
}

variable "agent_target_username" {
  description = "Temporary target username for service-agent writes. The app resolves this to one local user."
  type        = string
  default     = "robert"
}

variable "agent_target_user_sub" {
  description = "Optional durable Keycloak subject for the target user. Set this when Robert's Keycloak sub is known."
  type        = string
  default     = ""
}

variable "agent_target_user_email" {
  description = "Optional email claim for the target user."
  type        = string
  default     = ""
}

resource "keycloak_realm" "jobadoodledoo" {
  realm   = var.realm_name
  enabled = true

  display_name             = "Jobadoodledoo"
  access_token_lifespan    = var.access_token_lifespan
  sso_session_idle_timeout = var.sso_session_idle_timeout
  sso_session_max_lifespan = var.sso_session_max_lifespan
}

resource "keycloak_openid_client" "browser" {
  realm_id  = keycloak_realm.jobadoodledoo.id
  client_id = var.browser_client_id
  name      = "Jobadoodledoo Browser"
  enabled   = true

  access_type                     = "PUBLIC"
  standard_flow_enabled           = true
  implicit_flow_enabled           = false
  direct_access_grants_enabled    = false
  service_accounts_enabled        = false
  pkce_code_challenge_method      = "S256"
  valid_redirect_uris             = var.app_redirect_uris
  valid_post_logout_redirect_uris = var.app_post_logout_redirect_uris
  web_origins                     = var.app_web_origins
}

resource "keycloak_openid_client" "agent" {
  realm_id  = keycloak_realm.jobadoodledoo.id
  client_id = var.agent_client_id
  name      = "Jobadoodledoo Agent"
  enabled   = true

  access_type                  = "CONFIDENTIAL"
  standard_flow_enabled        = false
  implicit_flow_enabled        = false
  direct_access_grants_enabled = false
  service_accounts_enabled     = true
}

resource "keycloak_role" "user" {
  realm_id    = keycloak_realm.jobadoodledoo.id
  name        = "jobadoodledoo:user"
  description = "Can use the Jobadoodledoo browser application."
}

resource "keycloak_role" "agent" {
  realm_id    = keycloak_realm.jobadoodledoo.id
  name        = "jobadoodledoo:agent"
  description = "Can create or upsert Jobadoodledoo application records through the agent API."
}

resource "keycloak_role" "admin" {
  realm_id    = keycloak_realm.jobadoodledoo.id
  name        = "jobadoodledoo:admin"
  description = "Reserved for future Jobadoodledoo administration features."
}

resource "keycloak_openid_client_service_account_realm_role" "agent_service_account_role" {
  realm_id                = keycloak_realm.jobadoodledoo.id
  service_account_user_id = keycloak_openid_client.agent.service_account_user_id
  role                    = keycloak_role.agent.name
}

resource "keycloak_openid_audience_protocol_mapper" "browser_audience" {
  realm_id  = keycloak_realm.jobadoodledoo.id
  client_id = keycloak_openid_client.browser.id
  name      = "jobadoodledoo-audience"

  included_custom_audience = var.browser_client_id
  add_to_access_token      = true
  add_to_id_token          = false
}

resource "keycloak_openid_audience_protocol_mapper" "agent_audience" {
  realm_id  = keycloak_realm.jobadoodledoo.id
  client_id = keycloak_openid_client.agent.id
  name      = "jobadoodledoo-agent-audience"

  included_custom_audience = var.browser_client_id
  add_to_access_token      = true
  add_to_id_token          = false
}

resource "keycloak_openid_hardcoded_claim_protocol_mapper" "agent_marker" {
  realm_id  = keycloak_realm.jobadoodledoo.id
  client_id = keycloak_openid_client.agent.id
  name      = "jobadoodledoo-agent-marker"

  claim_name          = "jobadoodledoo_agent"
  claim_value         = "true"
  claim_value_type    = "boolean"
  add_to_access_token = true
  add_to_id_token     = false
  add_to_userinfo     = false
}

resource "keycloak_openid_hardcoded_claim_protocol_mapper" "agent_target_username" {
  realm_id  = keycloak_realm.jobadoodledoo.id
  client_id = keycloak_openid_client.agent.id
  name      = "jobadoodledoo-agent-target-username"

  claim_name          = "jobadoodledoo_username"
  claim_value         = var.agent_target_username
  claim_value_type    = "String"
  add_to_access_token = true
  add_to_id_token     = false
  add_to_userinfo     = false
}

resource "keycloak_openid_hardcoded_claim_protocol_mapper" "agent_target_sub" {
  count = var.agent_target_user_sub == "" ? 0 : 1

  realm_id  = keycloak_realm.jobadoodledoo.id
  client_id = keycloak_openid_client.agent.id
  name      = "jobadoodledoo-agent-target-sub"

  claim_name          = "jobadoodledoo_user_sub"
  claim_value         = var.agent_target_user_sub
  claim_value_type    = "String"
  add_to_access_token = true
  add_to_id_token     = false
  add_to_userinfo     = false
}

resource "keycloak_openid_hardcoded_claim_protocol_mapper" "agent_target_email" {
  count = var.agent_target_user_email == "" ? 0 : 1

  realm_id  = keycloak_realm.jobadoodledoo.id
  client_id = keycloak_openid_client.agent.id
  name      = "jobadoodledoo-agent-target-email"

  claim_name          = "jobadoodledoo_user_email"
  claim_value         = var.agent_target_user_email
  claim_value_type    = "String"
  add_to_access_token = true
  add_to_id_token     = false
  add_to_userinfo     = false
}

output "jobadoodledoo_oidc_issuer" {
  value = "${var.keycloak_url}/realms/${keycloak_realm.jobadoodledoo.realm}"
}

output "jobadoodledoo_oidc_client_id" {
  value = keycloak_openid_client.browser.client_id
}

output "jobadoodledoo_oidc_audience" {
  value = var.browser_client_id
}

output "jobadoodledoo_agent_client_id" {
  value = keycloak_openid_client.agent.client_id
}

output "jobadoodledoo_agent_client_secret" {
  value     = keycloak_openid_client.agent.client_secret
  sensitive = true
}
