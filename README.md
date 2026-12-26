> [!WARNING]
> **Development checkpoint (dev).** This branch is work in progress, not a production release or Docker candidate. The stable version remains on main. New features are being validated with synthetic fixtures; the Raspberry Pi performance and DNS-latency acceptance gate is still open. See [roadmap](docs/ROADMAP.md) and [implementation status](docs/IMPLEMENTATION_STATUS.md) for scope and known gaps. The 26 December 2026 development snapshot includes the opt-in DNS behavioral profile registry, persistence, authenticated API and UI under active development. Independent checkpoint tests: 52 targeted Node tests and a synthetic local browser UI check passed. The full system, release build and real-device validation are not yet qualified.

<h1 align="center">AdGuard Atlas</h1>

<p align="center">
  Watch your network's DNS traffic as animated arcs on a world map.<br>
  A real-time dashboard for <a href="https://github.com/AdguardTeam/AdGuardHome">AdGuard Home</a>.
</p>

<p align="center">
  <a href="https://hub.docker.com/r/theaccountofteo997/adguard-atlas"><img alt="Docker pulls" src="https://img.shields.io/docker/pulls/theaccountofteo997/adguard-atlas"></a>
  <a href="https://hub.docker.com/r/theaccountofteo997/adguard-atlas/tags"><img alt="Docker version" src="https://img.shields.io/docker/v/theaccountofteo997/adguard-atlas?sort=semver&label=image"></a>
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue">
</p>

<!-- Add a screenshot or GIF here, with an absolute URL so it also renders on Docker Hub -->

AdGuard Atlas polls the query log of your AdGuard Home instance, geolocates the servers your devices talk to,
and draws a live arc from your location to each destination. Every query is one arc: where it goes, what kind of
record it was, and which device asked for it.

## Features

- **Live world map**: animated arcs with domain labels and an arrival pulse, on a flat map or a globe
- **Two color modes**, switchable with one click:
  - by **DNS record type** (A, AAAA, CNAME, HTTPS, MX, TXT, …)
  - by **client**: one color per local source IP, with a live legend of the active devices
- **Settings page** to make it yours:
  - 5 theme presets, custom accent color, panel opacity, blur and side
  - 4 basemaps (dark, light, voyager, low-detail demo tiles)
  - arc width, glow, lifetime, curvature, animation style (comet / fade), max simultaneous arcs
  - destination labels, arrival pulse, `.local` filtering, per-browser location override
- **Sign-in** with optional **two-factor authentication** (TOTP + one-time recovery codes), managed from Settings
- Top queried domains, top blocked domains and top clients (from AdGuard Home stats), plus a live query log
- Hardened by default: strict CSP, no third-party scripts, rate-limited login, non-root read-only container

## How it works

```
AdGuard Home ──(query log API, polled)──▶ Atlas server ──(WebSocket)──▶ your browser
                                              │
                                  GeoIP lookup of answer IPs
                                  (cached, rate-limited)
```

The server only polls AdGuard Home while at least one browser is connected. Queries without a public answer IP
(blocked queries, local names, NXDOMAIN) are counted in the stats and the log but do not draw an arc.

## Quick start

You need a running AdGuard Home and Docker with the Compose plugin. The image is published on Docker Hub, so
there is nothing to build.

### Docker Compose (recommended)

Create a `docker-compose.yml`:

```yaml
services:
  adguard-atlas:
    image: theaccountofteo997/adguard-atlas:latest
    container_name: adguard-atlas
    ports:
      - "8080:8080"
    environment:
      # AdGuard Home (inside a container "localhost" is the container itself)
      ADGUARD_URL: http://host.docker.internal:3000
      ADGUARD_USERNAME: admin
      ADGUARD_PASSWORD: change-me
      # Atlas login
      DASHBOARD_USER: admin
      DASHBOARD_PASSWORD: change-me-too
      SESSION_SECRET: paste-the-output-of-openssl-rand-hex-32
      COOKIE_SECURE: "false"          # "true" when served over HTTPS
      # Where the arcs start (decimal degrees)
      SOURCE_LAT: "45.4642"
      SOURCE_LNG: "9.1900"
      SOURCE_CITY: Milan
      SOURCE_COUNTRY: Italy
    extra_hosts:
      - "host.docker.internal:host-gateway"   # reach AdGuard Home running on the Docker host
    volumes:
      - atlas-data:/data                       # persists 2FA configuration
    restart: unless-stopped
    read_only: true
    tmpfs:
      - /tmp
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true

volumes:
  atlas-data:
```

Edit the values (at least the AdGuard credentials, your location, the dashboard password and the secret), then:

```bash
docker compose up -d
```

Open <http://localhost:8080> and sign in with `DASHBOARD_USER` / `DASHBOARD_PASSWORD`.
If `DASHBOARD_PASSWORD` is empty, a random one is generated and printed in the logs (`docker compose logs adguard-atlas`).

> **AdGuard Home on the same machine?** Use `ADGUARD_URL=http://host.docker.internal:3000` as above (with the
> `extra_hosts` mapping), or the machine's LAN IP. `localhost` will not work from inside the container.

### Docker run

```bash
docker run -d --name adguard-atlas -p 8080:8080 \
  --add-host host.docker.internal:host-gateway \
  -v atlas-data:/data \
  -e ADGUARD_URL=http://host.docker.internal:3000 \
  -e ADGUARD_USERNAME=admin -e ADGUARD_PASSWORD=change-me \
  -e DASHBOARD_PASSWORD=change-me-too \
  -e SESSION_SECRET="$(openssl rand -hex 32)" \
  -e SOURCE_LAT=45.4642 -e SOURCE_LNG=9.1900 -e SOURCE_CITY=Milan -e SOURCE_COUNTRY=Italy \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  --restart unless-stopped \
  theaccountofteo997/adguard-atlas:latest
```

> With `docker run`, `SESSION_SECRET` generated inline changes every time you recreate the container.
> Put a fixed value in your command or in an `--env-file` if you want sessions to survive that.

### Build from source

```bash
git clone https://github.com/thegitofteo997/adguard-atlas.git && cd adguard-atlas
cp .env.example .env     # edit it
docker compose up --build -d
```

Without Docker (Node.js 22 or newer): `npm ci && cp .env.example .env && npm start`.

## The image

| | |
| --- | --- |
| Registry | `docker.io/YOUR_DOCKERHUB_USER/adguard-atlas` |
| Tags | `latest` (newest release) and pinned versions such as `1.0.0` |
| Platforms | `linux/amd64`, `linux/arm64` |
| Base | `node:24-alpine`, runs as the non-root `node` user |
| Port | `8080` (override with `PORT`) |
| Volume | `/data` (2FA configuration) |
| Health check | `GET /health` |

**Updating:**

```bash
docker compose pull && docker compose up -d
```

For reproducible deployments, pin a version (`image: YOUR_DOCKERHUB_USER/adguard-atlas:1.0.0`) instead of `latest`.
Your 2FA setup survives updates because it lives in the `atlas-data` volume.

## Configuration

All configuration is done through environment variables. When building from source a `.env` file is loaded automatically.
Defaults below are the values in `.env.example`.

| Variable | Default | Description |
| --- | --- | --- |
| `ADGUARD_URL` | `http://host.docker.internal:3000` | Base URL of AdGuard Home |
| `ADGUARD_USERNAME` / `ADGUARD_PASSWORD` | | AdGuard Home credentials (HTTP basic auth) |
| `DASHBOARD_USER` | `admin` | Username for the Atlas login |
| `DASHBOARD_PASSWORD` | random, printed in logs | Password for the Atlas login |
| `SESSION_SECRET` | generated and saved in DATA_DIR | Overrides the generated session signing key |
| `COOKIE_SECURE` | `false` | Set to `true` when served over HTTPS (adds `Secure` cookies and HSTS) |
| `TRUST_PROXY` | unset | Number of reverse-proxy hops (e.g. `1`) so rate limiting sees real client IPs |
| `SOURCE_LAT` / `SOURCE_LNG` | Milan (`45.4642, 9.1900`) | Your location: where arcs start |
| `SOURCE_CITY` / `SOURCE_COUNTRY` | Milan / Italy with fallback coordinates | Optional labels for your location |
| `PORT` | `8080` | HTTP port |
| `DATA_DIR` | `/data` in Docker, `./data` otherwise | Where 2FA configuration is stored |
| `POLL_INTERVAL_MS` | `3000` | How often the query log is polled |
| `STATS_INTERVAL_MS` | `5000` | How often stats are refreshed |
| `MAX_CONCURRENT_ARCS` | `100` | Server-side cap on simultaneous arcs |
| `MAX_WS_CONNECTIONS` | `50` | Maximum simultaneous browser connections |
| `GEOIP_*` | see `.env.example` | GeoIP endpoint, timeout, retries, cache size and rate limits |

Visual preferences (theme, arc style, location override, …) are stored **in your browser**, so each device can look different.
Two-factor authentication is stored **on the server** in the `/data` volume.

## Two-factor authentication

1. Open **Settings → Two-factor authentication → Enable 2FA**.
2. Scan the QR code with an authenticator app (Google Authenticator, Aegis, 1Password, Bitwarden, …) and enter the 6-digit code.
3. **Save the 8 recovery codes** shown once. Each works a single time if you lose your device.

From then on, signing in asks for the password and then for a code (or a recovery code).
To disable it, use the same Settings section (password + code required).

**Lost both your authenticator and recovery codes?** Stop the container and delete the 2FA state:

```bash
docker compose down
docker run --rm -v <your-volume-name>:/data alpine rm -f /data/atlas.json
docker compose up -d
```

Find the volume name with `docker volume ls` (it is `atlas-data` prefixed with your Compose project name,
usually the folder name, e.g. `myfolder_atlas-data`).

## Running behind a reverse proxy

Terminate TLS in front of Atlas and set `COOKIE_SECURE=true` and `TRUST_PROXY=1`. The proxy must forward
WebSocket upgrades on `/ws` **and preserve the `Host` header** (Atlas rejects WebSocket connections whose `Origin` does not match it).

Caddy:

```caddyfile
atlas.example.com {
    reverse_proxy adguard-atlas:8080
}
```

nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
}
```

## Security and privacy

**Access control**
- Everything except `/login/` and `/health` requires a session: `HttpOnly`, `SameSite=Strict` cookie, valid 12 hours.
- The WebSocket requires that cookie and a same-origin `Origin` header, which blocks cross-site WebSocket hijacking.
- Passwords are checked with scrypt and constant-time comparison. Login and 2FA endpoints allow 10 failed attempts per
  15 minutes per IP; a 2FA ticket allows 5 wrong codes. TOTP codes cannot be replayed, recovery codes are single-use and stored hashed.
- State-changing endpoints also verify the request origin.

**Hardening**
- Strict Content-Security-Policy: no inline scripts, no third-party scripts or fonts (the map library is served locally).
- The container runs as a non-root user with a read-only filesystem and all Linux capabilities dropped.
- The TOTP secret lives in `/data/atlas.json` (mode `0600`). Protect that volume like a password file.

**What leaves your network**
- GeoIP defaults to local MMDB files. Configure licensed City/Country and ASN databases through the deployment. Set `ATLAS_GEOIP_MODE=remote` to explicitly enable the configured remote service. Remote requests contain only public destination IPs. The legacy default endpoint uses HTTP; choose a compatible HTTPS provider when available. See [GeoIP setup](docs/GEOIP.md).
- Your browser requests map tiles from CARTO (or MapLibre's demo tiles, depending on the basemap you pick).
- No telemetry, analytics or update checks.

**Limitations**
- Single-user. Sessions are stateless, so signing out clears the cookie but does not revoke already-issued tokens
  (they expire after 12 hours or 30 days with Remember me; changing `SESSION_SECRET` invalidates all of them at once).
- Expose it beyond your LAN only over HTTPS.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Status pill stays "Reconnecting" / red | `docker compose logs adguard-atlas`: usually wrong `ADGUARD_URL` or credentials (remember `localhost` ≠ the host inside Docker) |
| Map is blank, "WebGL2 is required" | Enable hardware acceleration or use another browser: the map library needs WebGL2 |
| Map loads but no arcs | Check the GeoIP status in Settings → Resources. Arcs require observed public IPs and valid coordinates. Configure a City MMDB or opt in to a compatible remote provider. Country-only/ASN databases do not supply coordinates. |
| Arcs start in the wrong place | Set `SOURCE_LAT` / `SOURCE_LNG`, or override the location in Settings → Map |
| Signed out after every restart | Keep the data volume or set a fixed `SESSION_SECRET` |
| Forgot the dashboard password | Change `DASHBOARD_PASSWORD` and recreate the container |
| 2FA lost after recreating the container | The `/data` volume was not mounted: add `atlas-data:/data` |

## Development

```bash
npm ci
npm run dev     # restarts on file changes
npm test        # unit tests (vitest)
```

```
server/    Express + WebSocket server, AdGuard client, GeoIP service, auth, TOTP, security routes
public/    Dashboard (ES modules): map, arcs, sidebar, settings
login/     Public sign-in page (with the 2FA step)
tests/     Unit tests
```

## License

MIT. See the `LICENSE` file in the repository.

## Homepage widget

AdGuard Atlas exposes an optional, token-protected geographic summary for Homepage. See [Homepage setup](HOMEPAGE.md) and the [service example](homepage-services.example.yaml).

### Remember me

The checkbox on the login form extends the session from 12 hours to 30 days, including when 2FA is enabled. Atlas uses the configured SESSION_SECRET or saves a generated session signing key in DATA_DIR. Keep the Docker volume across restarts to preserve the generated key.


## M0 preview

See [roadmap](docs/ROADMAP.md), [architecture](docs/ARCHITECTURE.md), [implementation status](docs/IMPLEMENTATION_STATUS.md) and [performance](docs/PERFORMANCE.md).

Supplementary DNS lookups are disabled by default. Set ATLAS_INFER_DNS_ANSWERS=true only if you need inferred addresses on the live map. These are labelled inferred and are excluded from Homepage metrics. GeoIP providers are selected explicitly in the deployment. Basemap presets retain their existing tile providers.

M0 does not create an analytics database or prune data. Preserve .env and the data volume when upgrading or rolling back. Rebuild the previous image to roll back and preserve SESSION_SECRET if explicitly configured.

### Persistent collector preview

ATLAS_COLLECTION_MODE=continuous enables the M0 SQLite collector. The first start observes new queries with a two-second overlap. On restart, it resumes its saved scan or catches up for at most one hour. Page budgets are 500 events and two requests per poll. Pending enrichments are bounded by the selected resource profile. SQLite page limits and measured database/WAL watermarks protect storage. Active quota includes analytics.sqlite, continents.sqlite, country-first-seen.sqlite and the reserved network-history.sqlite with their WAL, SHM and rollback journal files, including optional data retained while a feature is disabled. Resources shows the optional databases separately. Backups and compaction copies remain outside active quota but require free disk space. Quota pressure defers new writes for operational review. Automatic retention runs only after it has been enabled and confirmed in Settings. See docs/IMPLEMENTATION_STATUS.md for coverage limits and pending validation.


### Continents preview (GEO-08)

With the running collection mode set to `continuous`, pass both `ATLAS_GEOGRAPHY_ENABLED=true` and `ATLAS_CONTINENTS_ENABLED=true` to the Atlas process. Both flags default to off. Restart to apply. The geography flag alone enables Country Trends. Open **Continents** for the last 24 hours or 7 days and expand a region for its territories. The authenticated endpoint is `GET /api/v1/geography/continents?window=24h` or `?window=7d`.

Only newly collected live observations with sourced territory codes contribute located hits. A query with FR, FR and JP counts once for Europe and once for Asia. FR and IT each contribute a territory hit but share one Europe hit. Unknown or partially located queries may overlap the ranking. Queries missed before activation, across a crash or during catch-up cannot be reconstructed. Windows exclude the current UTC minute. The optional `continents.sqlite` stores aggregate counters only, with a separate 32 MiB page limit plus temporary journal space. See [coverage and storage limits](docs/IMPLEMENTATION_STATUS.md) and [territory mapping](docs/TERRITORY-REGIONS.md).

### Live filters preview

In continuous mode, set both `ATLAS_GEOGRAPHY_ENABLED=true` and `ATLAS_LIVE_FILTERS_ENABLED=true` and restart. New flags default to off. Live view filters apply to retained complete queries over 10, 30 or 60 seconds. Map destinations, counters, log, client legend and top lists share that selection. Coverage is partial and incomplete or evicted observations are reported. Map arcs also obey the animation lifetime and rendering cap. Filter choices are remembered in this browser and Reset removes them. Query data stays in memory. Export displayed JSON downloads the current filtered snapshot with its interval and coverage diagnostics, including selected domains and clients. Inspect this interval copies the same filters and fixed interval into Country Inspector for an explicit ledger read. Coverage can differ between the retained browser data and ledger. Country Trends and Continents retain their unfiltered 24h/7d scope.

### Geographic heatmap preview

When Live view filters is available, choose Geographic heatmap in Map view. It uses the same retained, filtered live queries over 10/30/60 seconds. Each query contributes once per observed one-degree GeoIP location cell. The legend reports cell hits and relative smoothed density, separate from DNS query counts. Blocked/inferred/unknown geography does not invent a location. More than 512 cells refuses the layer explicitly. Switch back to Live arcs to restore recent animations. Heatmap defaults to off and adds no DNS or historical database requests.

### Client Explorer development

Security Core is an opt-in development preview. Set ATLAS_SECURITY_CORE_ENABLED=true with continuous collection to enable passive capture of newly committed live queries, bounded volume detection and the authenticated Alert Center. The flag defaults to off and is independent of geography and Client Explorer. It adds no AdGuard requests or raw-history replay. Work yields to M0 enrichment, collection buffers and storage pressure. security-core.sqlite and security-alerts.sqlite retain compact working counters, baselines, alerts and audit within fixed local caps and count toward the shared storage quota even when disabled. Shutdown waits for bounded capture work; incomplete windows remain gaps rather than zero traffic.

In Alert Center, Read recovery windows inspects at most two retained windows. A window that is still open, healthy, already processed or recoverable by the normal RAM flush cannot be marked. For an eligible incomplete window, explicitly accept that its missing traffic remains unknown and choose Mark window as gap. The server verifies the preview revision again before recording loss, audit intent and Core acknowledgement in separate commits. A changed window or worker requires a fresh read. After an interrupted response, read windows and audit before acting again; an audit intent or an absent window alone does not prove completion. This changes only Atlas collection state and never changes AdGuard or DNS settings. Recovery is never automatic.

Open Alert Center to check availability or explicitly read pages. Status evidence describes the persisted instance assessment for its UTC hour and weekday/weekend context; client and segment baselines can have different maturity. Learning, missing coverage, stale assessment and resource deferral remain distinct. The default volume rule needs at least seven days of baseline age, 24 samples and three distinct context days, with two consecutive candidate windows before an alert. Notifications, rule controls, scoped First Seen and the remaining detectors are unfinished. Domain cardinality is an explicit HLL estimate. The broader privacy mode (pseudonyms, domain reduction and UI/export masking) remains planned for M5; current collection/name opt-ins and bounded retention do not anonymize the raw ledger or delete retained data. Hardware/DNS validation and the M0 gate remain open; see docs/IMPLEMENTATION_STATUS.md for evidence and limits.

SEC-02 domain normalization now has a bundled, unmodified [Public Suffix List](https://publicsuffix.org/list/) snapshot, version 2026-12-17_07-21-38_UTC, with ICANN and PRIVATE rules, SHA256 provenance and its MPL-2.0 license in server/public-suffix-SOURCE.json and server/public-suffix-LICENSE-MPL-2.0. The bounded local matcher handles IDN, wildcard and exception rules without per-query file or network reads; private tenants can be separated or deliberately matched using ICANN-only policy. DNS FQDN and registrable-domain modes are distinct. An implicit match for an unlisted suffix is labelled and does not become a registrable First Seen key; address/reverse/root or unsupported names remain unknown. This is the normalization foundation only: the scoped persistent First Seen registry, country/domain Info alerts and rule configuration are not wired into the runtime yet. No PSL download, refresh, new collection or First Seen alert is started by this code.

An isolated First Seen registry and optional worker service now persist first/last observations by instance, observed client IP or versioned segment, with separate FQDN/registrable-domain/country namespaces and PSL policy provenance. They are constructed only when scoped First Seen is explicitly enabled for continuous collection. The database cap is 8 MiB, with up to 8,192 entries, 768 namespaces and batches of 128 observations. Entry retention defaults to 28 days. The latest receipt's result labels expire after 24 hours; startup, explicit duplicate handling or bounded maintenance compacts them to a minimal sequence/fingerprint fence. Read-only expiry hides results without performing deletion. Maintenance removes at most 64 expired entries and examines at most 64 old namespaces per call, preserving live or receipt-referenced namespaces and a durable cleanup cursor. The isolated registry is now schema 3. Upgrades 1 to 2 and 2 to 3 each commit atomically; the M0 ledger schema is unchanged. Legacy observations do not acquire copy evidence during migration. No maintenance timer or secure-erasure guarantee is introduced. Absence always remains unknown, and no observation is eligible for an alert yet. Canonical names, countries and scope configuration are stored as data; hashed lookup keys do not anonymize them. security-first-seen.sqlite and its SQLite companion files count toward shared quota even while collection is inactive. The opt-in worker reuses bounded transport, cancellation and timeout handling without automatic replay; an unavailable PSL degrades registrable keys while FQDN and country remain usable. The opt-in runtime now owns collection and bounded maintenance; coverage certification, Info alerts and rule configuration remain unfinished.

A separate RAM buffer now coalesces repeated observation keys into their first/last endpoints. It admits only explicitly live observations, with at most 256 queued/in-flight groups and 1 MiB of accounted payload/key bytes. One admission stages at most 128 rows; staging, transport and object overhead are additional bounded allocations, not an RSS guarantee. An external tick can flush after 60 seconds; one flush sends at most four batches of 64 groups (up to 128 endpoints each), rechecking resource availability. Delays beyond the 120-second admission horizon cause an explicit gap and discard, never historical replay. Uncertain writes block further sends until explicit status/gap reconciliation; known unstarted batches can be restored safely. It has no timer, filesystem or DNS access during admission. The postcommit adapter below consumes it only when the scoped runtime is enabled. Endpoint/group counters are not query counts or alert novelty evidence.
The scoped First Seen runtime attaches its passive adapter to the analytics store only after explicit activation. It receives new live admissions and enrichment only after their M0 transactions commit. Deduplication uses row ID, timestamp, fingerprint and occurrence, allowing SQLite row-ID reuse; its recent identity cache is capped at 4,096 entries and 1 MiB of accounting. Pending enrichment is capped at 2,000 entries. The postcommit queue holds at most 128 copied events and 512 KiB of accounting; deferred processing handles at most 16 queries per turn, with a cooperative 5 ms check between queries. These are payload budgets, not process memory or latency guarantees. Only requested client-IP/segment scopes are built; segment classification reuses the snapshot prepared before GeoIP work. Countries are a deduplicated union from public answer IPs with existing GeoIP provenance. Inferred, private or unavailable locations do not become positive destinations. Known blocked queries and observed empty answers are intentional country exclusions, while missing information and overflow remain explicit. Per-query caps are 64 answers and 32 countries. No raw replay, extra DNS/GeoIP lookup or per-query SQLite write is added. The existing collector tick drives due work; a metadata GET or opening the app does not start the worker. Per-scope coverage certification, Info alerts and rule controls remain pending; buffered-query counters do not prove durable copies or mature novelty.

Scoped First Seen is off by default and requires continuous collection. It can run independently of the volume detector; when Security Core is enabled, its controller settles before optional First Seen work is requested. Example environment configuration:

```env
ATLAS_SECURITY_FIRST_SEEN_ENABLED=true
ATLAS_SECURITY_FIRST_SEEN_KINDS=registrable-domain,country
ATLAS_SECURITY_FIRST_SEEN_SCOPES=instance
ATLAS_SECURITY_FIRST_SEEN_PRIVATE_SUFFIXES=true
```

Kinds may include `fqdn`, `registrable-domain` and `country`; scopes may include `instance`, `client` and `segment`. Values are validated at startup. Registrable mode uses the bundled PSL snapshot. To record local Info notices in Alert Center, set both ATLAS_SECURITY_CORE_ENABLED=true and ATLAS_SECURITY_FIRST_SEEN_INFO=true alongside the First Seen settings above. Both switches default to off. Restart the application to apply settings. The Alert Center indicator filter **First Seen** shows the recorded value, observation time, scope and passive baseline. Choose scopes with care because retained incident details can include client identifiers and domain names.

With Info off, the registry keeps positive observations and saves closed coverage windows independently. Enabling Info later evaluates future observations only. On the **First Seen** panel, use **Inspect** to review pending tickets, decision capacity and expired tickets. At capacity the journal can reuse a confirmed entry after its ticket has been retired. Pending decisions keep their original payload. If a ticket expires before its outcome is known, Atlas records incomplete delivery history. Atlas suspends new notice tickets while the loss count is positive. Positive observations continue. Review the audit, resolve any uncertain deliveries and collection gaps, then inspect again. Once the queue and pending confirmations are empty, **Restart Info baseline** asks you to acknowledge the displayed count within 60 seconds. This starts seven days of fresh learning for **all First Seen scopes** and preserves previous observations and alerts. The bounded audit records the count and generation change. Expired outcomes remain unknown. After an uncertain response, read the audit again before taking action.

Atlas requires 2,016 consecutive captured five-minute windows before the candidate window, plus closure and a two-minute allowance for late events. Set retention above seven days. A new generation after a collection gap or a restart starts a new baseline. A notice means first recorded in the available history. Earlier activity outside that history remains unknown. The delivery path uses local SQLite receipts and at most one candidate per five seconds of available collector turns. The 128-decision storage limit and unresolved gaps can delay or interrupt capture. Review First Seen recovery and collection status when coverage is incomplete.

The session-authenticated `/api/v1/security/first-seen` endpoint provides availability and local counters through GET, without starting a worker or reading registry names. It includes the existing bounded resource-health check. POST `{ "view": "inspect" }` explicitly reads a short worker snapshot and returns a revision, uncertainty reason and affected time range. Only a blocked runtime can accept POST with `view: "reconcile"`, that revision and `confirmation: "mark-gap"`. The preview expires after 60 seconds; changed loss, worker state, restart or a consumed revision requires a new inspection. Generation and sequence are checked again inside the SQLite transaction. Unknown outcomes require rereading, never automatic replay. There is no public flush, training or raw-query command. Inspection and reconciliation are rate-limited to one per second and one per three seconds respectively; bodies are capped at 2 KiB and cross-site requests are rejected. No dedicated First Seen panel is provided yet.

Runtime turns use a 2-second cooperative cancellation budget in addition to the worker watchdog. Resources are rechecked between requests; existing work is not a hard preemption boundary for native I/O. Confirmed work retains the minute cadence; a deferred turn with no confirmed mutation can retry on the next owner tick. Maintenance runs at most once per minute and never starts an otherwise unused worker. Worker activity invalidates the shared quota cache. Shutdown follows M0 and Core, preserves incomplete/unknown results and awaits worker exit. Current coverage remains unknown, and First Seen alerts remain disabled. The latest gap metadata is retained; a complete recovery audit trail and durable per-scope coverage protocol remain pending.
First Seen batches now carry bounded counts of represented observations for each namespace and UTC five-minute window. The worker commits those counters, first/last records, batch sequence and receipt in one transaction. Repeating a batch returns its historical receipt without incrementing counters; changed weights with the same sequence are refused. The buffer checks the returned summary against the sent contributions. A new writer rereads the current receipt after acquiring its transaction, so compaction cannot overwrite a newer concurrent commit.

Copy weights are distinct from endpoints, unique destinations and DNS-query counts: the 1,024-query fixture represents 9,216 observations across three scopes, nine destination groups and six namespace/window counters, using 18 endpoints. `acknowledgedCopies` counts positively classified represented observations; `unknownCopies` counts durably stored classification-unknown observations. Neither is proof that every source query was copied. A lost transport response is a separate uncertain outcome and still requires explicit reconciliation.

Limits are 64 groups and two adjacent window contributions per group, with at most 65,536 represented observations per group. Durable counters retain at most 2,304 rows and refuse above 1,048,576 observations per namespace/window. Reads older than the current window minus two windows return not-retained. Indexed cleanup deletes at most 192 expired copy rows per maintenance call, or inside a row-cap-constrained batch transaction, preserving namespace references until the counters are removed. The existing 8 MiB database cap still applies; reaching any cap may refuse a batch earlier. Long pressure explicitly discards expired contributions and keeps the RAM maps bounded. No source event IDs or raw-query history are added to these counters. Generation changes remain interrupted, not fresh coverage. A bounded RAM tracker now relates committed admissions, per-kind/scope outcomes, validated copy ACKs and passive collector windows. Missing callbacks, pending/unknown copies, gaps and interrupted generations refuse coverage. Partial GeoIP stays separate from FQDN; known root/reverse questions are explicit domain exclusions. Internal candidates remain ephemeral (durable:false), with completeTraffic:false and eligibleForAlert:false. The registry supports atomic window seals and bounded per-namespace streaks, verified against durable copy counters and an expected generation/sequence. Legacy unweighted traffic refuses closure in the affected interval. Restart, gaps, stale state and missing windows remain explicit. The opt-in runtime now seals eligible windows on its existing tick after primary work, with at most four seals per turn, bounded selection and immediate quota-cache refresh after each RPC. Unknown commits or changed proof stop automatic work for explicit recovery; only undispatched work can retry. Historical collector gaps interrupt retained streaks, with repeated reports deduplicated. State metadata remains observations-only; First Seen Info alerts are still pending.

The **First Seen** panel reads availability when opened; it does not poll in the background. To review a stalled collector, read the recovery audit, inspect the current missing interval, then confirm **Mark interval as gap**. Missing traffic remains unknown and is not trained as zero. Recovery changes Atlas history only; retained positive observations stay saved. A changed or expired preview requires a new read. After an interrupted response, read audit and state before any new action.

The schema5 registry distinguishes recorded recovery requests from applied outcomes. A recorded request alone does not prove that recovery completed. Applied outcomes commit atomically with the generation change. The authenticated audit retains at most128 requests/128KiB, with paginated manual reads and the registry retention period (default28days); older records may be evicted. No domains or client addresses are added to this recovery audit.
Client Explorer supports manual aliases and icons per observed IP and instance. Select an address or read its profile, expand Client label and icon, then save an alias and a configured icon. Reload labels discards unsaved edits; use it after a revision conflict or an uncertain save result before retrying. Clear alias and icon removes only that override. Current display labels never rewrite DNS events, prepared segments or historical metrics. An icon is configured context, not a detected device type.

With Client History enabled, expand Shared source declaration for a selected observed IP. Choose Shared firewall, Shared aggregator or Other shared source only when you know this address represents one; leave Unknown otherwise. Save records current manual context for this IP and Atlas instance. Clear declaration returns to Unknown; Reload source discards unsaved edits and is required after a conflict or uncertain save. The directory/profile identifies this as manually configured context. It never rewrites historical attribution or reveals devices, VLANs or MAC addresses behind SNAT. A segment CIDR or reported hostname cannot prove that topology. No automatic detection, discovery or additional AdGuard/DNS requests occur. Declarations are limited to 256 entries/64 KiB; the complete candidate settings file must fit within 256 KiB and storage must be healthy. Settings data is separate from the active SQLite quota; disabling Client History retains configuration and backups.

Optional ATLAS_CLIENT_NAMES_ENABLED=true requires continuous collection and client history. It defaults to off. Atlas imports only client_info.name and its reported source IP from query-log responses already received. There are no additional AdGuard requests, DNS resolutions, inventory lookups or LAN scans. A bounded cache retains the last reported name; this is not a permanent device identity or a guarantee of current naming. Retrieval time is separate from DNS event time. Missing/null names preserve the previous observation; an explicitly empty name or conflicting normalized labels for the same canonical IP within one page suppress the imported label and queue its removal. Invalid values do not erase names. Pages exceeding 500 rows or 32 KiB are refused as a whole. Manual aliases take precedence and are preserved. Pending removal is visible in the editor; a crash before its flush can restore the older saved observation with its older timestamp. Cache maintenance runs at most once per minute plus a guarded final flush; pressure or an existing/candidate atlas.json above 256 KiB defers writes. Positive observations and removal markers have separate limits of 128 and 512. Active SQLite quota excludes this bounded settings data. The authenticated system endpoint exposes clientNames diagnostics. Raspberry Pi performance and richer identity/privacy controls remain pending.

Client Explorer is under development. In continuous collection mode, ATLAS_CLIENT_HISTORY_ENABLED=true explicitly opts into source-IP and DNS-question persistence in client-history.sqlite. It defaults to off and works independently of the geography, segment and live-filter flags. Capture uses only newly committed live queries and their existing enrichment, with observed-address identity, millisecond first/last observations and eight recent events per client/hour. Existing collector maintenance and shutdown handle bounded flushes; authenticated /api/v1/system exposes clientHistory diagnostics. With the flag off, no client database or worker is created, and retained files still count toward active storage quota. Client Explorer now exposes an authenticated, explicit-read panel and POST /api/v1/network/clients. The existing segment history remains independent and retains its privacy contract.

Internal worker reads now provide a paginated observed-IP directory and a bounded 24-hour profile with hourly activity, domains, ASN/provider rankings, prepared segment history, new countries and a previous-day comparison when captured coverage permits. Open-hour recent events are a separate optional flushed snapshot; filtered recent lists sample the retained eight events per client/hour. Missing activity is unavailable, and zero recorded queries never proves a device is offline. Reads can explicitly refuse budgets or incomplete hours. Open Client Explorer, press Read observed clients, select an address and press Read client profile. Selecting an IP or opening the panel starts no read. Directory pages are limited to one every 5 seconds and profiles to one every 60 seconds. Changing filters cancels stale work. Provider groups follow this browser's Network Intelligence settings. Passive identity import and user privacy controls remain unfinished.

The client registry expires an address or client/country pair after 30 days without a corresponding observation. Active entries retain their original first observation, which can be older than 30 days; a returning expired entry starts a new observation history. This is an inactivity policy, not an absolute data age limit or permanent device identity. Expired entries are hidden immediately, with indexed cleanup of at most 16 entries per registry per maintenance call. Cleanup requires writable storage and a running feature; disabling it does not delete retained files, backups or SQLite free pages. Hourly domain/event payloads retain the existing 49 UTC slots (48 hours plus the current hour). Internal reads identify flushed snapshots and explicitly mark inclusion of the open hour; they do not include unflushed worker memory or promise complete upstream traffic. Unsupported source identities (hostnames, MACs or other non-IP values) are excluded from this IP projection without invalidating valid IP observations in the same hour. A durable, instance-wide hourly marker records that exclusions occurred; those queries cannot be attributed to the IP of a profile. Their historical query count is unavailable, rather than zero. Closed-period and open-hour coverage are separate, comparisons remain unavailable for gapped periods, and absent observations never prove a device offline. Only the marker is retained in this sidecar; the existing M0 raw ledger is unaffected. Storage errors, expiry, queue overflow or unknown acknowledgements still cause explicit incomplete-hour refusal. Older incomplete hours are not repaired or backfilled. Capture enablement remains an explicit environment flag. User privacy controls and combined workload/hardware validation remain pending.

### Optional segment history capture

`ATLAS_SEGMENT_HISTORY_ENABLED=true` enables capture of **new live observations** after M0 commits. It also requires continuous collection, `ATLAS_GEOGRAPHY_ENABLED=true` and `ATLAS_SEGMENTS_ENABLED=true`. All flags remain off by default. Capture works without a browser or Live view filters. It stores requested domains, prepared segment revisions and correlated destination evidence for up to seven days in the separate `segment-history.sqlite`; no source IP, MAC or CIDR is copied into this history. Backfill is excluded.

Open **Segment history** and press **Read segment history** for the last24 closed UTC hours or168 closed hours (7d). Opening the panel or receiving new live queries does not trigger a history request. Rows retain prepared names/revisions; counts deduplicate countries and providers per query, using known filtering for the blocked-rate denominator. Request-local ASN groups start from the saved browser configuration. Exact question/segment/status/type and country/ASN/observed-organization filters combine; destination conjunctions match the same destination tuple. These filters apply to this historical panel, independently of the live map/log/Inspector.

The previous24h comparison uses the same logical segment ID across all revisions and requires both observed periods without gaps, missing hours or initial warm-up. Previous7d is N/D because it exceeds retention. First recorded countries use the persistent segment-wide registry, restricted to eligible countries in this selection; timestamps are approximate UTC hour buckets. They are first observations recorded by Atlas, never first-ever upstream claims. Warm-up, unknown evidence, missing hours and legacy snapshots without tracked receipts remain visible. Missing registry data is N/D. Domain sharing means observed in this filtered selection, not network exclusivity or device identity. Live Segment dashboard keeps its live window and links these separate historical semantics in its explanation.

Authenticated read-only `POST /api/v1/network/segment-history` accepts `{"window":"24h","filters":{"segment":"lan","country":"FR"},"groups":[]}`. Allowed filters: segment (or `unassigned`), exact domain, country, ASN, observed organization as provider, DNS status, recordType and excludeLocal. Session required; no Homepage-token access. Request JSON24KiB, groups16KiB, global cooldown60s, worker one active/one queued, total SQL payload+receipt reads2MiB, maximum2.048 patterns,128 prepared rows,8.192 associations,256KiB result and cooperative50ms aggregation budget. Over-budget requests are explicitly refused, including7d on larger datasets. Pending enrichment, storage pressure/errors, worker/capture queues or a collection backlog defer the read. A normal pre-flush collection buffer can be admitted up to the smaller of250 events/256KiB or25% of its existing limits, without flushing or waiting for the collector. No resource profile, polling interval or DNS behavior is changed.

Queues, worker and SQLite budgets are bounded. Missing metadata, overflow, interrupted writes and unknown acknowledgements produce explicit incomplete/gapped coverage rather than a complete prefix. `/api/v1/system` provides authenticated capture diagnostics; accepted events are not durable until the worker flushes. No additional AdGuard polling, DNS resolution or raw-history scans are added.

Before opening an existing historical database with this source version, stop Atlas and keep an offline copy of `segment-history.sqlite` and any remaining SQLite companion files with the previous source/image. The private history schema upgrades ATSH v1/v2 to v3 transactionally; M0 stays v3. For rollback, stop Atlas and restore that pre-upgrade history copy with the matching previous source/image. Never open v3 history with the older writer or mix a live database with unrelated journal files. Restoring/replacing/compacting M0 requires stopping and restarting Atlas: row IDs are not permanent identities. The history's own durable ticket allocator prevents ID reuse after an M0-only restore; it cannot reconstruct observations lost before capture or certify completeness after restoring the history itself. No production migration is performed by these development checks.

### Network segment configuration preview

Set ATLAS_SEGMENTS_ENABLED=true and restart to expose Network segments. The flag defaults to off. With continuous collection, geography and Live view filters also enabled, new prepared queries carry their source segment and configuration revision. Segment color and Prepared segment ID filters use the same retained live snapshot for map, log, counters, top lists, heatmap and export. Metadata missing from a query remains unknown, distinct from Unassigned. Open the panel to load, then create/edit a stable ID, name, IPv4/IPv6 CIDRs, optional VLAN ID, color, icon and priority. Longest prefix wins, then higher priority; identical prefixes with equal priority are refused. Unmatched observed sources will be Unassigned. A configured VLAN is metadata and an observed IP does not identify a permanent device or reveal clients behind SNAT. No LAN scanning is performed.

Configuration uses the existing persistent /data settings volume. Maximum64 segments,16 CIDRs each,256 total,32KiB. CRUD API /api/v1/network/segments requires the session and current revision; Reload explicitly discards edits after a conflict. Deletion requires selecting and confirming a segment. Failure preserves the previous committed state; a timed-out request has unknown commit status, so Reload before retrying. Keep one Atlas process per settings volume. Each query keeps the name/color/revision fixed before its enrichment starts, even after configuration changes. This is the preparation-time configuration, not necessarily the configuration at its raw event timestamp. Segment filters cannot be copied to Inspector because the ledger does not store that scope yet. This does not rewrite historical events or expand retention.

### Live Segment Dashboard preview

With segments and Live view filters enabled, open Segment dashboard. It uses the same filtered retained live window as the map, log, top lists, heatmap and export, without another server read. Rows keep their prepared configuration revision and exact Atlas instance. Query totals, blocked rate on known filtering evidence, query-country hits, distinct countries and query-provider hits have separate denominators. Missing filtering/segment/geography evidence is explicit; missing segment metadata is different from Unassigned.

Configured browser ASN groups take precedence over observed organization names in this panel's provider ranking. Requested-domain sharing counts distinct named segment IDs per instance across retained revisions. Observed in one named segment means this selection only, not exclusive on the network; Unassigned/unavailable sources are shown separately. Row buttons filter segment and instance together, and domain buttons preserve those filters. This live window has no previous-period or new-country baseline: use the separate Segment history panel when capture is enabled. A budget refusal asks for narrower live filters and does not display a partial prefix. The live preview adds no history collection, raw scans or DNS requests.

### Observed country ranking preview

With the existing geography and network history previews enabled in continuous mode, open Country Trends and select the observed ISO source, then press Read. Opening the panel or changing its source/window does not start a historical network read. The legacy source remains the default. Observed ranking shows distinct territories, query-country hits, shares and the fraction of captured unblocked queries without an eligible observed country. Mixed/unknown evidence, skipped capture, source/version and coverage are explicit; this is not complete upstream traffic. The previous 24h period is compared only when captured; previous 7d is unavailable because it is outside network retention. No retention is extended. Clicking a country prepares the latest30s in Inspector, clears stale filters and requires Apply; it does not query the ranking's historical interval. Reads share the authenticated network preview rate and budgets. Homepage is unchanged.

### Network history preview

In continuous mode, set ATLAS_GEOGRAPHY_ENABLED=true and ATLAS_NETWORK_HISTORY_ENABLED=true and restart. Both default to off. Capture uses only newly committed live queries and existing enrichment. It stores hourly network patterns in network-history.sqlite, without client names, domains or IP addresses. Backfill is not replayed. Flush and bounded retention reuse the collector tick. System Health reports capture queue, drops, uncertain outcomes and worker state. Accepted observations may still be buffered before the periodic flush.

Open Historical ASN and providers and press Read network history for the last 24h or 7d of closed UTC hours. The panel makes no automatic read when opened. Optional country, ASN, exact observed organization, DNS status/type and local-domain filters apply to this request, independently of live map filters. Provider groups start from your browser configuration; edits here apply only to the request. A query counts once per distinct ASN, organization or configured group, with weighted pattern counts and same-destination conjunctions. Client/domain/IP associations are unavailable. Reads are authenticated, limited to once per minute per process and may be deferred during collection backlog or storage pressure. Missing capture is marked as a gap; an hour that exceeds its pattern budget is refused in full. Live ASN/provider views keep their existing scope. No extra DNS or GeoIP requests are made. Keep existing storage margins and review the implementation status before enabling the preview.

### ASN and provider preview

When Live view filters is enabled, open ASN and providers. The panel ranks observed ASN, observed organizations and explicitly configured provider groups for the same retained live snapshot. Expand a row for observed territory codes, addresses, clients, domains and source/version evidence. A query counts once per distinct network or group, even with multiple IP answers. Unknown fields remain explicit. An observed network is not necessarily the domain owner or application host.

Provider groups are local browser JSON configuration with id, name and asns fields. Assign each ASN once. Up to 32 groups and 16 KiB are accepted. Invalid configurations retain the previous valid assignments. Export displayed JSON includes the applied groups. Rankings have a 128-row budget and show top 20. Association lists show up to 32 distinct values with truncation marked. Historical rankings are available in the separate opt-in network history panel. Shared server-side configuration remains pending.

### Geographic history preview

In continuous mode with ATLAS_GEOGRAPHY_ENABLED=true, open Geographic history. The panel loads only on demand and shows the last 24 hours in hourly buckets or seven days in six-hour buckets. Change the country series locally or open the values and coverage table. Country hits and DNS query counts have separate units. Top 20 country names are selectable; All includes the other countries. Empty periods do not prove absence of traffic.

The authenticated endpoint is GET /api/v1/geography/history?window=24h or 7d. It uses existing summary rollups for the current instance, excludes the current minute and does not accept live or Inspector filters. Country codes, source versions and unknown-geography totals are unavailable in these legacy summaries. Coverage is partial or gapped. Reads over 50,000 country rows, 10,080 query rows or 128 KiB of output are refused in full. Storage pressure or collection backlog defers the read. No raw fallback, extra DNS lookups or polling is used. Historical global filters and heatmaps remain pending.

### Country watchlist preview

When Live view filters is enabled, open Country watchlist and save up to 64 recognized two-letter territory codes. Codes persist in this browser. Each row counts distinct query–country hits in the same retained live selection and offers a quick country filter. Export displayed JSON includes the applied watchlist. Coverage remains partial.

Live notices are informational messages inside this panel. Enable and save them explicitly for this session. They start disarmed after every reload and ignore retained history, backfill, unknown acquisition and repeated query IDs. Only complete live queries received and dated after arming can notify. The session log retains up to 50 notices with omitted counts. These contacts do not imply a security threat. No external notifications or extra DNS requests are sent. Shared settings, historical views and future Alert Center integration remain pending.

### First observed countries preview

In continuous mode, set both `ATLAS_GEOGRAPHY_ENABLED=true` and `ATLAS_FIRST_SEEN_ENABLED=true` and restart. The flags default to off. First observed countries shows first/last observations for the current instance from the available registry history. Historical catch-up can seed dates without a new-country indicator. A first live observation can be highlighted for 24 hours, relative to available history. This does not prove that the country was never contacted before Atlas coverage.

The authenticated endpoint is `/api/v1/geography/first-seen`. It does not accept live filters. The optional `country-first-seen.sqlite` retains at most 257 territory rows, with a separate 1 MiB database page limit plus journal space. Data is saved at most once per minute and on orderly shutdown. The panel labels unsaved observations and partial coverage. This geographic instance registry remains separate from the unfinished scoped SEC-02 feature.

### Country Inspector preview

In continuous mode, set both `ATLAS_GEOGRAPHY_ENABLED=true` and `ATLAS_INSPECTOR_ENABLED=true` and restart. Both default to off. Open Country Inspector, choose 10 or 30 seconds, set the desired filters and press Apply filters. Results include observed countries, ASN, organizations, clients, domains and a filtered log. Clicking an observed, sourced destination point on the map prepares its territory in the Inspector without starting a request. Country Trends and the live map retain their own scope. Upstream coverage remains unknown or gapped. Requests beyond the detail budget are refused explicitly. Detail reads pause while collection is catching up or storage is under pressure.

The authenticated endpoint is `GET /api/v1/geography/detail?seconds=30&country=IT`. One request per minute is allowed across sessions. Optional filters are client, domain, recordType, status, asn and provider (exact observed organization). Explicit UTC millisecond fromMs/toMs may replace seconds, with a maximum span of 60 seconds. Segment filtering is pending NET-01. No extra DNS lookups are performed. See [implementation status](docs/IMPLEMENTATION_STATUS.md) for budgets and remaining work.

### Persistent Homepage metrics

In continuous mode, Homepage reads its 15-minute summary from SQLite. Query rollups are updated in the raw batch transaction and observed country hits in the enrichment batch transaction. Repeated processing does not increment the same event again. Schema v1 upgrades to v2 after creating a verified analytics.sqlite.before-v2-<UUID>.sqlite backup. See docs/ARCHITECTURE.md for rollback and coverage limitations.

### Resource profiles and retention

Settings → Resources provides Eco, Balanced (default), Performance and custom overrides. Changes are validated on the server, previewed and saved with a revision check. A restart applies the saved configuration. First-start environment variables set initial values; a saved resource selection takes precedence. Live-only and continuous are separate collection modes.

Automatic retention starts disabled. Enabling it or reducing retention requires explicit confirmation. A bounded maintenance job removes expired raw records and old rollups every minute. Raw event deletion cascades to its answers and preserves rollups inside their own retention. The job reuses SQLite free pages; it does not shrink the database file through VACUUM.

Storage health exposes database, WAL, SHM and backup sizes separately; free disk space is null if the filesystem cannot report it. The app warns at 80% and defers raw/enrichment writes at 95% of the configured analytics budget, or below 64 MiB free disk space. SQLite also receives a main-database page limit. Temporary/WAL growth between samples and migration backups require additional margin and validation on the target filesystem. Raise the budget or perform reviewed storage maintenance if retained allocated pages keep the physical watermark high.

### Local GeoIP and reproducible checks

Version 1.1.0-m0.5 introduces local MMDB enrichment and explicit remote opt-in. Configure files before upgrading if you want destination arcs immediately. Missing local data stays unknown. See [GeoIP setup](docs/GEOIP.md).

Use npm ci, npm test (Vitest), npm run test:core (SQLite/resource checks), and npm run test:e2e (Chromium with a synthetic local AdGuard). Install Chromium with node node_modules/playwright/cli.js install chromium. Optional screenshots use ATLAS_E2E_SCREENSHOTS=true and are written under work-e2e. Test fixtures are synthetic and are excluded from the production image. Docker now uses npm ci against the reconciled lockfile.

### Batching and live query counts

Version 1.1.0-m0.6 applies flush windows of 5/2/1 seconds for Eco/Balanced/Performance. A deadline timer flushes staged pages independently of polling. Checkpoints, multiplicities and raw query rollups commit together. The in-memory staging queue has event and byte caps. On shutdown accepted pages are flushed before waiting for a slow request, and the final page is flushed after that request settles. An abrupt process loss recovers from the durable checkpoint within the configured recovery window.

Enrichment prepares up to 250 events with a 25 ms preparation budget, commits the prepared subset in one transaction and then broadcasts. Live messages include an additive queryId so the browser counts a multi-answer query once while retaining destination arcs. Existing root WebSocket fields remain available. npm run test:core now includes batching and streamed-response bounds. npm run bench:pipeline -- balanced 3600 25 runs the synthetic one-hour pipeline fixture, with independent SQLite count verification. It does not measure a real DNS resolver or browser rendering.


### Anteprima 1.1.0-m0.7

Normalizzazione corretta delle query allowlist e rewrite, con identità compatibile e migrazione analytics v3. Leggere [normalizzazione e ripristino](docs/NORMALIZATION.md) prima di aggiornare una copia con storico continuous. Lo stato delle milestone e i limiti verificati sono in [IMPLEMENTATION_STATUS](docs/IMPLEMENTATION_STATUS.md). Il gate M0 resta aperto.

## Anteprima 1.1.0-m0.8

M0.8 sospende il polling del query log quando lo storage è critico. Il checkpoint resta sul batch confermato. Alla ripresa registra un intervallo a copertura incerta. In Settings → Resources si può impostare lo spazio libero minimo (64 MiB iniziali) e leggere DB, WAL, backup e spazio disponibile. [Gestione dello spazio sul NAS](DEPLOY-NAS.md#storage-m08).

### Historical heatmap preview

With continuous collection, ATLAS_GEOGRAPHY_ENABLED=true and ATLAS_NETWORK_HISTORY_ENABLED=true, open Historical heatmap and press Read historical heatmap for 24h or 7d of closed UTC hours. Optional country, ASN, exact observed organization, DNS status/type and local-domain filters apply to this request. Then choose Show historical cells on map. Return to live map restores the previous live selection; live log and counters retain their live scope while history is shown. The map banner identifies the historical interval, applied filters and partial/gapped coverage. No automatic reads, polling, extra DNS lookups or raw-table scans are added.

Each query counts once per observed one-degree GeoIP cell, even with multiple IP answers in the same cell. Colors show relative smoothed density 0–1, not query totals or authoritative server locations. Unknown/excluded observations, missing source versions, capture gaps and read/cell caps are explicit. The 512-cell budget refuses the complete layer if exceeded. Client/domain/IP/segment filters are unavailable in these privacy-reduced network patterns. These remain separate roadmap requirements.

The authenticated read-only POST /api/v1/geography/networks accepts view: heatmap with window and filters; omit view to keep ASN/provider rankings. Both share one read admission per minute per process. Nonempty provider groups are rejected for heatmaps. Opening the panel or reading a result does not select the historical map until the explicit show command. Defaults remain off and hardware validation remains pending.

### Browser without WebGL

If MapLibre cannot initialize, Atlas keeps live queries, counters, filters, exports and analytics usable in a readable sidebar. A visible notice identifies map rendering as unavailable. Basemap requests, map animation and map-only controls are not started; historical cells remain readable as a table. Enable WebGL2/hardware acceleration and reload to restore graphics. This fallback covers initialization failure; later GPU context loss is a separate recovery case still under development. The [M1 coverage matrix](docs/M1-COVERAGE.md) separates verified features from remaining work.

### Visual arc limits

The browser reports omitted eligible arc draw attempts in every color mode, independently of query counts. Lowering a browser/server limit immediately removes excess visual arcs and reports those removals separately. Expired arcs do not count as omissions. The notice describes this browser context, not lost DNS requests or upstream coverage; live-filter context resets clear the counters. Heatmap views hide the arc-specific notice. Invalid coordinates remain in query/log accounting without generating a geographic arc.

### Optional traffic visuals

Settings → Arcs offers Volume width and Adaptive visual detail, both off by default. Volume requires Live view filters and weights widths 1–3× by observed query hits per one-degree GeoIP cell in the retained selected window; multiple answers in the same query/cell count once. This is relative emphasis, not bandwidth, latency or a DNS query total. Unknown/partial coverage and the 512-cell limit are explicit.

Adaptive detail suspends glow/pulses/labels and simplifies geometry at 80% arc occupancy, restoring after occupancy stays at or below 50% for 1.5 seconds. With reduced motion it uses static simplified arcs. Your saved effect preferences, metrics and server profile remain unchanged. Both effects pause in heatmap views and restore when returning to live arcs. Settings are retained in this browser; unavailable rendering/scope disables the relevant controls. No extra API or DNS requests are added. Hardware performance remains pending.
