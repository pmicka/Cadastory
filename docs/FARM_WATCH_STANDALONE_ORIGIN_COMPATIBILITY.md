# Farm Watch standalone origin compatibility

FW-M02 prepares the browser API for `https://wmwfarm.com` while the existing Farm Watch site continues to use `https://pmicka.com/projects/farm-watch/`. Cadastory main baseline: `150c681b33df517c0b7f155cce28265129e57a48`. Notebook main reference: `e9b7e13a778efef920b034cb960c06acdca4946a`. The implementation is pending deployment.

## Browser dependency inventory

All eight custom browser endpoints below accept exactly `https://pmicka.com`, `https://www.pmicka.com`, `http://localhost:8000`, and `http://127.0.0.1:8000` on the baseline. Each adds exactly `https://wmwfarm.com`. All eight return 204 with an empty body on preflight and return 404 without allow-origin permission for unrecognized origins, including standalone www, HTTP, alternate ports, and combined origins. Originless requests retain their existing route and authentication behavior.

| Modified Edge Function | Browser dependency | Allow-Methods | Non-browser path | Observed live revision |
| --- | --- | --- | --- | --- |
| `farm-watch-private` | `app.js` startup and scoped reads; `admin.js` weather | GET, OPTIONS | Originless requests retain session and account gates | 34 |
| `farm-watch-map-pins` | `app.js` and `map-utilities.js` pin reads and writes | GET, POST, PATCH, DELETE, OPTIONS | Originless requests retain caller JWT and RPC authorization | 12 |
| `farm-watch-pin-photos` | `map-utilities.js` derives the route from the map-pins endpoint; `pin-photos.js` uses that service | GET, POST, PATCH, DELETE, OPTIONS | Originless requests retain caller JWT, RPC and Storage gates | 2 |
| `farm-watch-gallery-uploads` | `gallery-private-image.js`, `admin-staging.js`, and `admin.js` | GET, POST, DELETE, OPTIONS | Originless requests retain caller JWT, RPC and Storage gates | 3 |
| `farm-watch-environment` | `app.js` environmental context | GET, OPTIONS | Originless requests retain session and account gates | 1 |
| `farm-watch-regulatory` | `app.js` regulatory and hunting context | GET, OPTIONS | Originless requests retain session and account gates | 1 |
| `farm-watch-land` | `app.js` land context | GET, POST, OPTIONS | POST requires the existing internal worker credential | 14 |
| `farm-watch-materialization` | `app.js` artifact reads and `materialization-cache.js` caching | GET, POST, OPTIONS | POST requires the existing worker credential or trusted GitHub OIDC identity | 38 |

Each endpoint owns its allowlist and CORS response logic. There is no shared Farm Watch origin helper to extend. The eight policies remain in place. Allowed browser responses echo the exact matched origin, vary on `Origin` and advertise Authorization, apikey and Content-Type in their existing order. Map pins, pin photos and gallery uploads also emit `Vary: Origin` on originless and rejected responses. The private function also returns exact `Timing-Allow-Origin` for allowed origins and exposes `Server-Timing` on JSON responses. Existing no-store caching, content type, applicable referrer policy and nosniff headers remain in place. Existing OPTIONS method and header advertisements remain authoritative for browsers, including on 204 responses to preflights for unadvertised methods or headers.

The eight candidates match the current custom Edge Function inventory. Pin photos is an indirect dependency. No completed standalone migration audit was located in the two main trees or the searched GitHub issues and pull requests. Current source and the Farm Watch startup, pin and gallery documentation were used to reconcile the candidate list.

| Unchanged dependency | Reason |
| --- | --- |
| Supabase Auth and PostgREST RPCs `farm_watch_saved_areas_v3`, `farm_watch_home_gallery_v2` and `farm_watch_manage_access_v1` | The browser uses the Supabase client directly. These managed routes use the platform HTTP boundary and have no custom CORS allowlist in this change. |
| Private image Storage | Browser media reads and writes go through the two authenticated photo functions. Their private buckets and RPC authorization are retained. |
| `farm-watch-{field-phenology,landscape-structure,leaf-off,lidar,mast-capacity,structure-synthesis,study-vegetation-height}-worker` | Protected analytical workers have no Farm Watch browser callers. |
| `farm-watch-{conifer-cover-context,forest-type-context,multiscale-forest-context,snow-winter-severity}` | Protected analytical producer endpoints have no Farm Watch browser callers. |
| `collect-farm-watch-{human-footprint,mast-publication,meteorology}` | Collector interfaces are invoked by processing workflows, outside the browser path. |
| External map, imagery, elevation and static asset requests | Third-party or frontend-hosted URLs are outside Cadastory Edge Function CORS. |

## Authorization and test evidence

Approved origins only affect HTTP origin admission and response headers. Existing session validation, role capabilities, caller JWT forwarding, RPCs and grants, RLS, private pin visibility, media ownership and Storage checks, materialization artifact rules, and worker credentials and OIDC checks are unchanged.

The source has two different authorization patterns. Several readers first check a Farm Watch account allowlist by user ID, then resolve property or product data by slug. That pattern does not establish per-user membership for each active property. Pins and photos have separate RPC-level property, visibility and ownership checks. The Edge Function fixtures exercise denial for accounts outside the allowlist and unknown property selectors. The local database and HTTP suites exercise the pin and media database rules. Per-user isolation among multiple active properties on the account-wide readers requires a separate owner decision before relying on such isolation. No hosted property records were queried for this work.

Run from the Cadastory root with Deno 2 and the existing synthetic PostGIS/PostgREST setup in `.github/workflows/farm-watch-map-pins-ci.yml`.

```bash
deno test --no-check --no-lock --allow-read \
  --allow-env=SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY,SUPABASE_SECRET_KEYS \
  tests/farm-watch-browser-origins.test.ts

deno test --allow-read --frozen --lock=supabase/functions/farm-watch-pin-photos/deno.lock \
  supabase/functions/farm-watch-{private,map-pins,pin-photos,gallery-uploads}/*.test.ts \
  supabase/functions/_shared/{farm-watch-presentation-policy,farm-watch-materialization-completion,github-actions-oidc}.test.ts

deno check --no-lock \
  supabase/functions/farm-watch-{private,map-pins,pin-photos,gallery-uploads,environment,regulatory,materialization}/index.ts

# Run with the local fixture database and local API configured as in CI.
python3 scripts/test-farm-watch-map-pins.py psql -d pins_test
python3 scripts/test-farm-watch-map-pins-http.py
```

The browser matrix passed all eight endpoint steps. It covers both existing production origins, standalone, both local origins and originless requests, rejected origins, owner/admin/viewer requests, account and session denials, mutation denial, originless worker credentials, rejected OIDC and a signed synthetic scheduled OIDC read. It uses real handler entrypoints and synthetic responses for their I/O. The existing Deno regression suites passed 77 tests, including private photo reads, upload and deletion guards, framing, role handling, and OIDC workflow-event policy. The PostGIS migration, authorization and concurrency suite passed on local PostgreSQL 17 and PostGIS 3.5.2. The signed HTTP authorization suite passed on local PostgREST 13.0.7 against that fixture database. Seven entrypoints passed type checking. The broader check reported two existing `row.count` type errors in land terrain statistics, reproduced on the exact baseline. The runtime matrix covers land using `--no-check`.

## Deployment procedure

Supabase read-only function metadata on 2026-11-30 reported all eight functions ACTIVE at the revisions above with gateway `verify_jwt=false`. Repository workflows include test and scientific processing jobs. No checked-in workflow deploys these eight functions on merge. Confirm any external deployment automation with the operator before merging or releasing.

1. Obtain separate production deployment approval. Select the reviewed backend release commit, verify the production project reference, recheck gateway settings and record the current deployed revisions. Use the existing project credentials through the normal Supabase CLI login.
2. Before deploying, archive each current function bundle from the verified production project. Use a separate directory for each function to preserve the exact deployed shared imports for that revision. Record the observed revision and a checksum for each archive. Compare the candidate bundles against the deployed source. If the branch also contains source changes that were never deployed, have the owner review that difference before proceeding. The Git baseline is the source reference for this PR. Its equivalence to all live bundles has not been established.
3. Deploy one function at a time in the order below and run the unauthenticated checks before moving on. The first, environment, can serve as the canary. Stop on a regression and restore the affected bundle. The command examples use the Supabase CLI `--remote` syntax. Confirm flags with `supabase functions deploy --help` and `supabase functions download --help` for the installed version.

```bash
# Set PROJECT_REF, an absolute BACKUP_ROOT, and run from the reviewed checkout.
functions=(
  farm-watch-environment farm-watch-regulatory farm-watch-land
  farm-watch-materialization farm-watch-map-pins farm-watch-pin-photos
  farm-watch-gallery-uploads farm-watch-private
)

# Archive all eight before the first deployment.
for fn in "${functions[@]}"; do
  mkdir -p "${BACKUP_ROOT:?}/$fn/supabase" || break
  supabase functions download "$fn" --remote="${PROJECT_REF:?}" \
    --use-api --workdir="$BACKUP_ROOT/$fn" || break
done

# One function at a time. Set fn to the next name from the list above.
supabase functions deploy "${fn:?}" --remote="${PROJECT_REF:?}" --no-verify-jwt --use-api
```

Confirm all archives contain the downloaded entrypoints and their dependency trees before continuing. Use individual deploys and retain `verify_jwt=false` for every deployed revision. The in-function session and worker checks remain mandatory.

## Post-deployment verification

### Unauthenticated preflight

Set `SUPABASE_URL` to the verified production API base URL. These commands send only OPTIONS, print response headers, and require no session credentials. They exercise each function's browser methods. Land and materialization POST preflights verify only the existing advertisement.

```bash
while read -r endpoint methods; do
  for method in $methods; do
    for origin in https://pmicka.com https://www.pmicka.com https://wmwfarm.com \
      https://example.com http://localhost:8000 http://127.0.0.1:8000; do
      request_headers=authorization,apikey
      case "$endpoint:$method" in
        map-pins:*|pin-photos:*|*:POST|*:PATCH) request_headers+=,content-type ;;
      esac
      printf '\n%s %s %s\n' "$endpoint" "$method" "$origin"
      curl -sS -D - -o /dev/null -X OPTIONS \
        "${SUPABASE_URL:?}/functions/v1/farm-watch-$endpoint" \
        -H "Origin: $origin" \
        -H "Access-Control-Request-Method: $method" \
        -H "Access-Control-Request-Headers: $request_headers"
    done
  done
done <<'ENDPOINTS'
private GET
map-pins GET POST PATCH DELETE
pin-photos GET POST PATCH DELETE
gallery-uploads GET POST DELETE
environment GET
regulatory GET
land GET POST
materialization GET POST
ENDPOINTS
```

Check each permitted origin for a 204, exact allow-origin, advertised method and request headers, `Vary: Origin` and no-store caching. Check the private preflight for exact `Timing-Allow-Origin`. The unrecognized origin should get 404 without allow-origin or timing permission. For a fuller negative check substitute `http://wmwfarm.com`, `https://www.wmwfarm.com`, or `null`. Repeat OPTIONS with the Origin header omitted and confirm the existing originless response carries no allow-origin permission.

### Authenticated acceptance

Use the normal Google sign-in and existing approved owner/admin/viewer accounts through the current site. Check dashboard startup, map pins and authorized private photo reads, gallery, environment, regulatory and land context, and already available materialization summaries/artifacts. Compare expected account capabilities, inability to see other users' private media and the ordinary signed-out denial. Record statuses and relevant header names or values only. Keep session credentials, network exports, private data and property geometry out of records. On private JSON responses check no-store caching and access to `Server-Timing` from the matched origin. Exercise write and delete authorization only with synthetic fixtures in an approved test environment. Check normal scheduled-run health through existing logs without dispatching a workflow or submitting a materialization job.

Repeat the browser checks from the standalone application after hosting and OAuth callback configuration are separately approved and available. That later release must validate HTTPS, the www-to-apex redirect before initialization, the standalone redirect URL and PKCE return, and any static assets or upstream services that depend on the old site. Preserve the existing callback throughout coexistence.

## Rollback

Restore only the affected functions by redeploying each independently archived pre-release source tree with the same gateway setting. Use the archive for the verified revision immediately preceding deployment. If the observed revisions have advanced since the inventory above, use the newer verified pre-release archives. Use the baseline Git checkout only after verifying that its bundles match the intended prior production behavior.

```bash
# Set fn to the affected function and use its independently archived source tree.
supabase functions deploy "${fn:?}" --remote="${PROJECT_REF:?}" \
  --workdir="${BACKUP_ROOT:?}/$fn" --no-verify-jwt --use-api
```

Confirm the redeployed functions' gateway settings, existing-origin preflights and current application's sign-in, read and private media flows. The platform may issue a new revision number for the restored source. No database or Storage rollback is required.
