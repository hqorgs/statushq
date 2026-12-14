# Global Multi-Region Probes on Google Cloud (GCP)

StatusHQ uses a **push-probe** topology for multi-region availability monitoring.
Remote probe VMs never need database credentials, Redis access, WireGuard tunnels, or open public inbound ports.

Each remote probe runs [scripts/region-probe.ts](../../scripts/region-probe.ts) on a 60-second systemd timer:

1. `GET https://statushq.org/api/regions/{REGIONAL_INGEST_TOKEN}/monitors`
2. Executes `uptime`, `performance`, `health`, `tcp_port`, and `ping` checks locally (with full SSRF protection blocking RFC1918, loopback, and GCP metadata `169.254.169.254`)
3. `POST https://statushq.org/api/regions/{REGIONAL_INGEST_TOKEN}/results` in chunks of up to 500 results

The primary server's `EvaluateMonitorConsensus` job weighs votes across all configured regions (`CONSENSUS_MIN_REGIONS=2`).

## Default Global Fleet (`config/probes.ts`)

| Region Tag | Provider | Zone | Machine | Location | Est. Monthly Cost |
|---|---|---|---|---|---|
| `us-east` | Primary | AWS `us-east-1` | Primary box | Ashburn, VA (US) | Included |
| `eu-central` | GCP | `europe-west3-a` | `e2-micro` | Frankfurt, Germany | ~$12-$13/mo |
| `ap-southeast` | GCP | `asia-southeast1-b` | `e2-micro` | Singapore | ~$12-$13/mo |

Total remote probe spend is ~**$25/month** (well within $100/month GCP credits). An optional 3rd `us-west` node (`us-west1-b`, Oregon) is also commented in `config/probes.ts` and is eligible for GCP's Always Free `e2-micro` tier.

## Security Hardening

- **No GCP IAM identity attached:** Every VM is created with `--no-service-account --no-scopes`, so even if a probe process were compromised, no GCP credentials exist on the box.
- **Zero public inbound ports:** Firewall rule `statushq-probe-deny-ingress` blocks all public ingress; `statushq-probe-allow-iap-ssh` allows SSH exclusively via GCP Identity-Aware Proxy (`35.235.240.0/20`).
- **Shielded VM + DynamicUser:** VMs enable Secure Boot, vTPM, and Integrity Monitoring. The systemd unit runs under `DynamicUser=yes` with `ProtectSystem=strict`, `ProtectHome=yes`, `NoNewPrivileges=yes`, `MemoryMax=512M`, and only `CAP_NET_RAW` (for ICMP `ping`).
- **Probe-side SSRF guard:** `scripts/region-probe.ts` validates DNS resolution and every HTTP redirect hop against private, loopback, and cloud metadata ranges (`169.254.169.254`, `metadata.google.internal`).

## Setup & Provisioning

### 1. Install `gcloud` via Pantry

```bash
pantry install -g gcloud
gcloud auth login
gcloud config set project YOUR_GCP_PROJECT_ID
gcloud services enable compute.googleapis.com iap.googleapis.com
```

### 2. Preview the reconciliation plan

```bash
./buddy deploy:probes --dry-run --gcp-project statushq-probes
```

### 3. Provision the global nodes

Ensure `REGIONAL_INGEST_TOKEN` is exported in your environment (matching `.env.production` on the primary):

```bash
PRIMARY_URL=https://statushq.org \
REGIONAL_INGEST_TOKEN="<token-from-primary>" \
./buddy deploy:probes --yes --gcp-project statushq-probes
```

### 4. Update `MONITOR_REGIONS` on the primary

Make sure the primary server's `.env.production` includes all participating regions:

```env
WORKER_REGION=us-east
MONITOR_REGIONS=us-east,eu-central,ap-southeast
CONSENSUS_MIN_REGIONS=2
```

### 5. Verify live multi-region consensus

Wait ~60-90 seconds for startup-script boot and the first timer run, then verify:

```bash
PRIMARY_URL=https://statushq.org \
REGIONAL_INGEST_TOKEN="<token-from-primary>" \
./buddy deploy:probes --status
```

You should see fresh votes from `us-east`, `eu-central`, and `ap-southeast` on every consensus-owned monitor.

## Day-2 Operations

- **Push updated `region-probe.ts` to running VMs:**
  ```bash
  ./buddy deploy:probes --sync
  ```
- **Inspect logs on a probe VM (via IAP SSH):**
  ```bash
  gcloud compute ssh statushq-probe-eu-central --zone=europe-west3-a --tunnel-through-iap --command="journalctl -u region-probe -n 40 --no-pager"
  ```
- **Add or remove a region:** Edit `config/probes.ts` and re-run `./buddy deploy:probes --yes` (removing an entry destroys the VM automatically).
