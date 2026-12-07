# Keycloak setup

The Terraform configuration in `terraform/` creates the Keycloak realm and
browser OIDC client used by Jobadoodledoo. It configures authorization code
login with PKCE, redirect and logout URLs, the `jobadoodledoo:user` and
`jobadoodledoo:admin` roles, and the access-token audience mapper.
It does not create users or enable self-registration; add users separately in
the Keycloak Admin Console or manage them through a separate Terraform config.

## Prerequisites

- A running, reachable Keycloak instance. This Terraform configuration does
  not install or host Keycloak; `docker-compose.yml` is a separate local setup
  option.
- A Keycloak admin client and credentials with permission to create and manage
  realms, clients, roles, and protocol mappers.
- Terraform 1.6 or later and network access from Terraform to Keycloak.
- The public URL where the Jobadoodledoo browser app will be reached.

## Configure and apply

From the repository root:

```bash
cd keycloak/terraform
cp terraform.tfvars.example terraform.tfvars
```

Edit `terraform.tfvars` with the Keycloak base URL, admin client credentials,
and app origin. `app_uri` is the full app origin, such as
`https://jobs.example.com` or `http://localhost:3000`; do not add a trailing
slash. Keep the file local because it contains a client secret.

Then initialize Terraform, review the proposed changes, and apply them:

```bash
terraform init
terraform plan
terraform apply
```

Terraform prints the issuer, client ID, and audience after applying. Set these
in the Jobadoodledoo environment, along with the app origin as both redirect
URIs:

```bash
OIDC_ISSUER=https://auth.example.com/realms/jobadoodledoo
OIDC_CLIENT_ID=jobadoodledoo
OIDC_AUDIENCE=jobadoodledoo
OIDC_REDIRECT_URI=https://jobs.example.com/
OIDC_POST_LOGOUT_REDIRECT_URI=https://jobs.example.com/
```

Use the issuer and client ID values Terraform outputs if you customized the
Keycloak URL, realm, or client ID. Keep `app_uri` aligned with the origin in
the redirect URI settings. To update or remove the managed resources, run
`terraform plan` / `terraform apply` or `terraform destroy` from this directory.
