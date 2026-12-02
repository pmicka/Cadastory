# Farm Watch external provider validation resilience

FW-CI01 starts from Cadastory main at `150c681b33df517c0b7f155cce28265129e57a48`. It updates validation infrastructure for authoritative external identities. It preserves provider selection, scientific inputs and the existing fail-closed materialization rules.

## Incident and investigation

On November 30, 2026, the source identity workflow for the domain compatibility PR failed on both attempts. Job `142143871557` reported HTTP 504 during the first USGS 3DEP observation. Job `142157229315` completed the first observation and reported that USGS 3DEP was unavailable during the second, omitting the underlying cause. The preceding type, deterministic and BIGMAP steps passed in both logs. At inspection, the PR was open at `d38648de030379ca0a31196ac89eb5edcb9360e3`, run attempt 2 was still the latest, and the authorization job had passed. The resolver and validation script were identical between the baseline and that PR head. [PR #361](https://github.com/pmicka/Cadastory/pull/361) · [CI run](https://github.com/pmicka/Cadastory/actions/runs/46502477356)

Of the twelve most recent runs inspected, nine passed and three failed. Earlier failures include another unavailable second USGS 3DEP observation and Kentucky DEM and imagery catalog failures. The 504 confirms a failed request, and later successful bounded observations show the provider can serve these requests. The archived logs cannot establish a provider-wide outage or establish the cause of the second failure. [Earlier USGS run](https://github.com/pmicka/Cadastory/actions/runs/43520171519) · [Earlier Kentucky run](https://github.com/pmicka/Cadastory/actions/runs/45089577818)

The source contract uses `https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer`. Its solar elevation support extent still comes from the terrain domain, horizon search radius and two support cells. The USGS identity requires complete catalog evidence and at least 90% coverage of a 25-point sample. The old 504 reached the terminal resolver error. Since metadata and portal discovery are optional in this path, the 504 is consistent with a required catalog page or sample query. The historical message cannot distinguish those operations.

| Operation | Existing request and evidence | Live CI recovery |
| --- | --- | --- |
| `service_metadata` | ImageServer POST with the existing GET fallback, optional metadata | One attempt per request, 20 seconds each, up to 40 seconds across the fallback |
| `item_discovery` | ArcGIS GET search and item lookups. LiDAR STAC uses its existing GET/POST pagination | One attempt per request, up to 20 seconds each |
| `catalog_query`, `catalog_pagination` | Read-only ArcGIS POST, existing envelope, fields, filters, offset and page limit | Up to three attempts and 45 seconds per page |
| `sample_query` | Read-only ArcGIS POST with the same points and mosaic rule where applicable | Up to three attempts and 45 seconds |
| `asset_identity` | Existing fixed imagery probe where applicable, COPC HEAD and range fallback, and BIGMAP checksum HTML | One attempt per request, up to 20 seconds each |

## Retry and failure semantics

Live CI retries the ArcGIS catalog and sample POSTs only. HTTP 408, 429, 502, 503 and 504, network errors from Fetch, and elapsed request timers qualify. HTTP 400, 401, 403, and ambiguous HTTP 500 fail without transport retry. Malformed JSON, ArcGIS error payloads and incomplete evidence fail scientific validation. Existing metadata fallback and optional discovery behavior remain in place. A missing or empty required catalog continuation now fails before any identity is constructed.

A retry uses the same URL, method, headers and serialized body. Backoff starts at 500 ms and doubles, with up to 199 ms of jitter per wait. A valid Retry-After delta or HTTP date is honored when it fits the four-second maximum wait and remaining deadline. Longer waits terminate that request with a retry-budget diagnostic. The 20-second attempt timer covers response headers and asynchronous body consumption. The transport cancels unconsumed failed response streams and propagates cancellation through fetch and backoff. Synchronous JSON parsing and hashing remain subject to the JS runtime's scheduling.

Kentucky DEM keeps the existing one-time semantic recheck with a fresh cache-busting URL and identical form body. In live CI the initial catalog or sample request can use at most two transport attempts, and the semantic recheck gets one attempt. This caps each Kentucky operation at three attempts and 65 seconds before applying the observation deadline. The semantic recheck still runs only for the established missing-input or empty-response conditions.

Retries are sequential within the operation. The resolver retains its existing parallel lanes and shared LiDAR selection. A single observation can add at most six retry requests overall, including across all ArcGIS pages. The Kentucky semantic rechecks are the same two additional calls already possible on baseline. Each live observation has a 120-second deadline, including STAC discovery, and the second starts fresh after a one-second pause. The two-observation network budget is 241 seconds, with another 20 seconds for the separately reported BIGMAP inspection. The live Actions job is capped at six minutes.

Unavailable rows retain their existing shape and carry a sanitized failure description. Transport messages name the provider hostname, operation, method, HTTP status when available, failure category, attempt count, eligibility, exhaustion and timings. Both live observations use the same stage-aware reporting and independently require every authoritative identity and its hash. Valid but different hashes fail as identity instability. The validator cannot distinguish a legitimate source update from a different valid observation without further evidence. Contract, incomplete evidence, permanent provider, transient provider, cancellation, and unexpected internal errors remain distinguishable. The output omits request bodies, coordinates, provider response bodies and URL query parameters.

## Scientific and production compatibility

All eight dependency slots remain required. Transport and timing diagnostics do not participate in evidence or hashing. The PR preserves coverage thresholds, product extents, provider and acquisition selectors, catalog pagination requests, LiDAR selection, BIGMAP checksums, canonical signature construction, completion-time rechecks and stale-data semantics. Exhausted retries and incomplete evidence return unavailable with no authoritative hash. The live validator never substitutes a provider or reuses the first observation.

The private interactive handler, materialization endpoint, LiDAR, leaf-off, landscape-structure, mast-capacity, structure-synthesis and study-vegetation-height workers, and the terrain operational materializer use the shared resolver. Other operational scripts invoke the protected worker interfaces. Production callers retain one attempt per transport request, the existing Kentucky semantic recheck and existing worker or platform time budgets. If deployed later, directly managed provider requests would gain body-inclusive timeouts and sanitized error messages. The standalone STAC reader retains its existing production behavior. Production has no new resolver-wide deadline or retry allowance. Its aggregate time still depends on selected pages, objects, and the caller runtime. [Supabase Edge Function limits](https://supabase.com/docs/guides/functions/limits)

## CI and verification

The workflow now reports deterministic and live jobs separately. The existing `source-identity` check remains an aggregate gate requiring both to pass, with the existing PR path and manual triggers. Deterministic validation checks resolver, workers, operational materializers, synthetic scientific contracts and transport without provider access. Live validation checks current remote evidence, completeness and consecutive stability. The main branch rules endpoint returned no active rules, but the classic required-check endpoint returned HTTP 403 for this integration. Required-check policy is therefore unverified. No branch protection or event expansion is part of this change.

An owner-approved follow-up could require only deterministic validation on PRs, retain live validation for provider/science paths and releases, and run bounded live monitoring on a schedule and on demand. Coordinate any required-check changes with branch protection before editing triggers or removing the existing aggregate gate. Until then, PRs matching current paths still depend on live provider availability.

Local checks on Deno 2 included every type-check target in the workflow, the deterministic contract script, 40 tests across provider transport, private handler, completion, OIDC policy and presentation, and the completion-drift, property-input freshness, fail-closed reader and dependency registry scripts. They passed. Synthetic fixtures cover transient statuses, rate-limit waits, network and body timeouts, permanent denials, coordination with the Kentucky recheck, cancellation, request fidelity, incomplete pagination and 3DEP coverage, second-observation recovery and identity drift. The fixtures check that sensitive request content stays out of diagnostics. The bounded live probe passed twice from the development environment. Each run returned eight authoritative identities with matching first and second hashes. The separate BIGMAP inspection found all three diagnostic entries. Actual transport recovery was exercised by deterministic fixtures.

```bash
deno run --allow-read scripts/check-farm-watch-external-source-identities.ts
deno test --allow-read supabase/functions/_shared/farm-watch-provider-request.test.ts
deno run --allow-net --allow-read scripts/check-farm-watch-external-source-identities.ts --bigmap-diagnostic
deno run --allow-net --allow-read scripts/check-farm-watch-external-source-identities.ts --live
```

## Deployment and rollback

The CI change needs no production deployment or data migration. No workers were dispatched and no analytical artifacts were regenerated. Revert the maintenance commit to restore the prior CI and source behavior. If a later separately approved production deploy includes the shared resolver, restore each affected function from its pre-deploy bundle with the original gateway settings. Restoring Git alone does not redeploy an Edge Function.
