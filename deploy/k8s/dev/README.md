# Jobadoodledoo on K3s

Run these commands from the repository root on your admin workstation. Use a
consistent SQLite backup of the existing instance. For a cutover to K3s as the
primary tracker, take the final backup after pausing writes on the old instance.

## 1. Create the namespace, configuration, and volume

Review the 2 GiB PVC request in `bootstrap.yaml` against the database and space
for backups, then apply the bootstrap resources.

```sh
kubectl apply -f deploy/k8s/dev/bootstrap.yaml
```

### ConfigMap

Copy the ConfigMap example to your workstation's private config directory.
Replace the example Keycloak values and HTTPS hostname there. Confirm the dev
login has the same issuer and subject as the existing database owner. Set
`OIDC_AUDIENCE` if it differs from the client ID. The Deployment defines the
container port and database path.

```sh
mkdir -p "$HOME/.config/jobadoodledoo"
cp -i deploy/k8s/dev/.env.k3s-dev.config.example \
  "$HOME/.config/jobadoodledoo/.env.k3s-dev.config"
```

After editing the private file, create or update the ConfigMap.

```sh
kubectl -n jobadoodledoo-dev create configmap jobadoodledoo-config \
  --from-env-file="$HOME/.config/jobadoodledoo/.env.k3s-dev.config" \
  --dry-run=client -o yaml | kubectl apply -f -
```

### Secrets

If you use stored LLM credentials or the temporary agent bridge, use
`.env.k3s-dev.secrets.example` as a template for a separate file in your secret
store. Populate the entries you need. Reuse the original
`LLM_CREDENTIAL_ENCRYPTION_KEY` to read saved provider credentials and include
`AGENT_TOKEN` to enable the bridge. Its `AGENT_OWNER_*` settings go in the
ConfigMap. The K3s Deployment uses Keycloak for browser login.

```sh
kubectl -n jobadoodledoo-dev create secret generic jobadoodledoo-secrets \
  --from-env-file=/path/to/secret-store/.env.k3s-dev.secrets \
  --dry-run=client -o yaml | kubectl apply --server-side -f -
```

If you update either the ConfigMap or Secret while the app is running, restart
`deployment/jobadoodledoo` in the `jobadoodledoo-dev` namespace to reload its
environment.

For a private GHCR package, create a registry pull secret in `jobadoodledoo-dev`
and reference it in `app.yaml` under `spec.template.spec.imagePullSecrets`.

## 2. Restore SQLite before starting the app

Produce the backup with SQLite `.backup` or `VACUUM INTO`. Validate the backup
with `PRAGMA integrity_check;` before uploading it. Use the restore pod while
the K3s app is stopped. The copy is staged on the volume and `ln` installs it
under the final filename only if that filename is free.

```sh
kubectl apply -f deploy/k8s/dev/restore.yaml
kubectl -n jobadoodledoo-dev wait --for=condition=Ready \
  pod/jobadoodledoo-restore --timeout=180s
kubectl -n jobadoodledoo-dev cp ./jobadoodledoo-backup.sqlite \
  jobadoodledoo-restore:/data/jobadoodledoo.sqlite.restore
kubectl -n jobadoodledoo-dev exec jobadoodledoo-restore -- sh -ec '
  test -s /data/jobadoodledoo.sqlite.restore
  ln /data/jobadoodledoo.sqlite.restore /data/jobadoodledoo.sqlite
  rm /data/jobadoodledoo.sqlite.restore
'
kubectl -n jobadoodledoo-dev delete pod jobadoodledoo-restore --wait=true
```

## 3. Deploy the app and connect HTTPS

Set `JOBADOODLEDOO_IMAGE` to the complete `ghcr.io/robert-girard/jobadoodledoo@sha256:…`
image reference for the version running on the source instance. Render the
Deployment with that image before applying it. Use the live image digest on
later manifest edits to preserve the release selected by your deploy workflow.

```sh
kubectl set image --local -f deploy/k8s/dev/app.yaml \
  jobadoodledoo="${JOBADOODLEDOO_IMAGE:?Set the full GHCR image digest reference}" -o yaml |
  kubectl apply -f -
kubectl -n jobadoodledoo-dev rollout status deployment/jobadoodledoo --timeout=360s
```

Copy `deploy/k8s/dev/ingress.yaml` to `$HOME/.config/jobadoodledoo/k3s-dev-ingress.yaml`.
Replace both `jobs.example.com` entries in that copy with the hostname from
your redirect URLs. If Traefik terminates HTTPS, provision
`jobadoodledoo-dev-tls` in the dev namespace. The template assumes the `traefik`
IngressClass and `websecure` entry point. If your existing proxy terminates
HTTPS, adapt the ingress class, entry point, and TLS settings in the private copy.
Set `JOBADOODLEDOO_HOST` to your bare hostname before running the health check.

```sh
kubectl apply -f "$HOME/.config/jobadoodledoo/k3s-dev-ingress.yaml"
curl --fail --silent --show-error "https://${JOBADOODLEDOO_HOST:?Set the dev hostname}/api/health"
```

Sign in to verify you can see your existing applications. Check any saved LLM
credential you intend to keep, and retain the original backup for rollback.
