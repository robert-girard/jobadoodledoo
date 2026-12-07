# Jobadoodledoo on K3s with Helm

Run the commands from the repository root. Helm manages the application
Deployment, Service, ConfigMap, PVC, and Ingress. K3s, Traefik, the LAN reverse
proxy, and its DNS remain separate infrastructure.

## Configure the release

Copy the safe example values file outside the repository, then edit the local
copy. The host is used for the Ingress and both OIDC redirect URLs, so it only
needs to be entered once.

```sh
mkdir -p "$HOME/.config/jobadoodledoo"
cp -i deploy/helm/jobadoodledoo/values.k3s-dev.example.yaml \
  "$HOME/.config/jobadoodledoo/values.k3s-dev.yaml"
```

Set `app.host`, `oidc.issuer`, `oidc.clientId`, and the image tag or digest in
the private values file. Set `persistence.storageClassName` to the storage class
you want for this cluster. The example uses placeholder host and Keycloak values.
The chart defaults `oidc.audience` to `oidc.clientId` when omitted.

The GHCR package is public, so K3s can pull it anonymously. No image pull secret
is needed.

## Artifacts from `main`

After CI passes on `main`, GitHub Actions publishes an image and a matching
chart to `oci://ghcr.io/robert-girard/charts/jobadoodledoo`. The chart defaults
to the build's image digest. When upgrading from the packaged chart, remove any
`image.digest` override from your private values file so Helm uses that digest.

The app sidebar and the packaged chart's `appVersion` use the release version
from `package.json`. Set it explicitly with `npm version <version> --no-git-tag-version`
when cutting a release. CI checks that the version and lockfile agree. Each
successful `main` build publishes a chart with a `-main.<run>.<attempt>` suffix
and records its version, source commit, and image digest in the workflow summary.

The cleanup workflow retains images tagged `deploy-*` so these charts can still
be installed or rolled back later. Use the `CONTAINER_RETAIN_TAGS` repository
variable to protect older image tags, with commas between tags. Set the value
before relying on a legacy image for rollback. GHCR may initially publish the
chart package as private. Set its package visibility to public for anonymous
cluster pulls.

## Optional application credentials

`AGENT_TOKEN` and `LLM_CREDENTIAL_ENCRYPTION_KEY` are not Helm values. If you
need them, create the `jobadoodledoo-secrets` Secret after Helm creates the
namespace, using a private secrets file based on
`deploy/k8s/dev/.env.k3s-dev.secrets.example`:

```sh
kubectl -n jobadoodledoo-dev create secret generic jobadoodledoo-secrets \
  --from-env-file=/path/to/secret-store/.env.k3s-dev.secrets \
  --dry-run=client -o yaml | kubectl apply --server-side -f -
kubectl -n jobadoodledoo-dev rollout restart deployment/jobadoodledoo
```

The Deployment treats both secret keys as optional. Restart it after creating
or changing the Secret so the container receives the values.

## Fresh install

The chart creates the namespace, ConfigMap, Deployment, Service, PVC, and
Ingress. On a fresh PVC the app creates its SQLite database and schema at
startup.

```sh
helm upgrade --install jobadoodledoo deploy/helm/jobadoodledoo \
  --namespace jobadoodledoo-dev \
  --create-namespace \
  --values "$HOME/.config/jobadoodledoo/values.k3s-dev.yaml"
kubectl -n jobadoodledoo-dev rollout status deployment/jobadoodledoo --timeout=360s
```

For the LAN reverse proxy, configure the host from the values file to terminate
HTTPS and forward HTTP to the Traefik VIP on port `80`. The chart configures
Traefik's `web` entry point without TLS. After setting LAN DNS and the proxy,
check `https://<app.host>/api/health` and sign in through Keycloak.

## Optional restore of an existing database

Skip this section for a fresh install. For a migration, first take a consistent
SQLite backup with `.backup` or `VACUUM INTO` and validate it with
`PRAGMA integrity_check;`. Set `replicaCount: 0` in the private values file and
run the Helm install command above. This creates the PVC without starting the
app.

Then use the restore pod to stage and install the backup on the chart's PVC:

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

Set `replicaCount: 1` in the private values file and run `helm upgrade --install`
again to start the app.

## Data lifecycle

The PVC is retained when the Helm release is uninstalled. To intentionally
discard the database, delete the PVC separately. A storage class with a
`Retain` reclaim policy can also leave its backing volume behind; inspect and
clean up that volume through the storage provider when appropriate.
