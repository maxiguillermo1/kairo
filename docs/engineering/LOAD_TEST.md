# Sync load test (gate 8)

Ship bar gate 8 asks for a load test at the target number of accounts. `npm run load-test` (`scripts/load-test-sync.mjs`) measures what the database spends on sync, with row-level security on, using pgbench.

## What it runs

Against a local Postgres with Kairo's migrations (`DATABASE_URL` must name this machine; the script seeds and deletes accounts), it seeds the accounts, then sends the requests a phone's sync makes. Each request is its own transaction, as that account (the `authenticated` role with its JWT claims), in the shape PostgREST sends it:

- **pull**: the watermark, the six many-row tables changed since the last pull with an exact count, and the three one-row tables (`src/cloud/sync/cloudTables.js`). Ten requests.
- **push**: one mood save and one check-off. Two requests. The mood row has every column the app sends for a grade saved without a note (`moodRow` in `src/cloud/sync/cloudPush.js`), so the keep-newer trigger weighs the grade, the note and the day each by its own time.
- **restore**: every row of a ten-year account, 1,000 rows a page, as a new phone reads it. Twenty-one requests.

Seeded history: every hundredth account has ten years; the rest follow an exponential tail with a 120-day mean. Per day of history, a mood, two check-offs, a goal log every third day and a reminder every fifth; per account, two goals, eight settings and the one-row tables.

It measures the database alone: no PostgREST, no API gateway, no network.

## The target (a guess until Maxi sets one)

10,000 accounts. If 40% open Kairo on a given day, each pulling about five times and pushing about twice, that is 28,000 syncs a day. With 15% of them in the evening's busiest hour and bursts ten times that hour's average, the peak is about 12 syncs a second. The test holds 15.

## Results, 2026-12-09

Rows 71 to 77 gave the grade, a goal's parts, a reminder's parts and each tracked habit their own times, and each table's keep-newer trigger now compares them part by part. The run below has every migration through `20261210050000`. Its mood upload is the row the app has sent since row 71, with the grade's own time; until this run the script sent the older row. Same cloud session size, same seed. Seeding took 66 s.

| Run | Syncs a second | p50 ms | p95 ms | p99 ms |
|---|---|---|---|---|
| pull, 1 client | 215 | 4.4 | 6.2 | 7.2 |
| push, 1 client | 730 | 1.3 | 2.0 | 2.8 |
| restore of a ten-year account, 1 client | 26 | 35.1 | 51.1 | 62.4 |
| pull, 4 clients | 568 | 6.1 | 12.7 | 15.1 |
| pull, 16 clients | 564 | 25.9 | 40.9 | 50.2 |
| target: 15 syncs a second, 4 pulls to 1 push | 16 | 6.1 | 9.4 | 11.8 |

The target still holds: p95 9.4 ms, and transactions started on schedule (average lag 0.16 ms, at most 1.3 ms). Every run's throughput is as high as on 2026-12-07 or higher, the push's included, so the part-by-part triggers cost nothing this test can see (measured). How much they cost is not measured. The two days' runs were not alternated, and the cloud session's speed varies from day to day.

## Results, 2026-12-07

Measured in the cloud session: 2 vCPUs, 7 GB RAM, Postgres 16.15 with stand-ins for Supabase's `auth` schema, roles and default grants, `shared_buffers` 128 MB. 10,000 accounts, 5.5 million rows (1.56 million moods, 3.12 million check-offs). Median history 84 days, 99th percentile 1,260 days, 100 accounts at ten years. Seeding took 60 s. Each run 20 s.

| Run | Syncs a second | p50 ms | p95 ms | p99 ms |
|---|---|---|---|---|
| pull, 1 client | 198 | 4.9 | 6.7 | 8.0 |
| push, 1 client | 554 | 1.7 | 2.5 | 4.1 |
| restore of a ten-year account, 1 client | 25 | 36.6 | 54.4 | 67.1 |
| pull, 4 clients | 511 | 6.1 | 14.4 | 17.2 |
| pull, 16 clients | 520 | 29.4 | 47.3 | 55.0 |
| target: 15 syncs a second, 4 pulls to 1 push | 15 | 6.2 | 9.7 | 11.3 |

- **At the target the database is nearly idle.** 15 syncs a second is about 3% of the 510 to 520 a second two CPUs sustain, and transactions started on schedule (average lag 0.15 ms, at most 1.8 ms).
- **A quiet pull costs about 5 ms of database time** for its ten requests. Reads go through the `(user_id, changed_xid)` indexes, so the cost depends on what changed, not on how long the history is.
- **A ten-year restore costs about 37 ms** for its twenty-one pages.
- **Capacity is CPU.** Four clients reach it; sixteen add latency, not throughput.

### The same test against a real local Supabase

GitHub's runner, from `load-test.yml` at `1125cda` (run 47783812069): 4 vCPUs, 15 GB RAM, the Postgres 17.12 that `supabase start` runs in Docker, with Supabase's own `auth` schema, roles and grants. Same seed. Seeding took 75 s.

| Run | Syncs a second | p50 ms | p95 ms | p99 ms |
|---|---|---|---|---|
| pull, 1 client | 138 | 7.1 | 8.6 | 10.0 |
| push, 1 client | 483 | 1.9 | 2.3 | 2.6 |
| restore of a ten-year account, 1 client | 25 | 39.3 | 41.9 | 47.4 |
| pull, 4 clients | 360 | 11.0 | 13.1 | 15.8 |
| pull, 16 clients | 501 | 32.0 | 42.2 | 46.9 |
| target: 15 syncs a second, 4 pulls to 1 push | 15 | 8.1 | 9.8 | 11.8 |

The target holds here too: p95 9.8 ms, and transactions started on schedule (average lag 0.09 ms). A quiet pull takes longer with one client than in the cloud session (7.1 ms against 4.9 ms). Inferred cause: pgbench sends each statement of a request on its own round trip, five per request, and here they cross Docker's network to the database. PostgREST would send each request's statements together, so these figures overstate a pull's database time.

## Policies with `(select auth.uid())`

Supabase recommends wrapping `auth.uid()` in a select so a policy evaluates it once per statement, not once per row ("RLS Performance and Best Practices"; its advisor flags the bare call as `auth_rls_initplan`). Every Kairo policy calls it bare. The script runs the pull with each form, three alternated runs of each:

| Run | Medians, syncs a second (runs) |
|---|---|
| first: `auth.uid()` | 558 (585, 519, 558) |
| first: `(select auth.uid())` | 579 (579, 595, 542) |
| second: `auth.uid()` | 611 (534, 647, 611) |
| second: `(select auth.uid())` | 500 (495, 500, 622) |

| real local Supabase: `auth.uid()` | 360 (358, 364, 360) |
| real local Supabase: `(select auth.uid())` | 350 (350, 348, 356) |

In the cloud session the runs overlap and the two rounds disagree. On the real stack the runs are tight and the bare call is about 3% faster. Inferred cause: sync always filters on `user_id` (`.eq('user_id', userId)`, `src/cloud/sync/cloudRead.js`), which Supabase's same page also recommends, so an index finds the account's rows first and the policy is checked only on those. Decision: no migration now; the wrapped form bought nothing in three rounds. Revisit if a query ever reads without the user filter. Supabase's advisor now runs in CI (`npm run check:advisors`), and its 18 `auth_rls_initplan` findings are a reviewed exception until 2027-06-01 (`scripts/advisor-exceptions.json`).

## Not measured

- PostgREST, the API gateway and the network. A sync is ten HTTP requests; on a phone their round trips, not the database, set how long it takes.
- The production project's compute size and its connection limits.
- Many restores at once, as after an outage. One restore holds a connection for about 37 ms of database time.

The stronger test runs an HTTP load generator against a staging Supabase project on production's plan. That needs Maxi's account.

## Running it

With a local Supabase (`supabase start`) and pgbench on the PATH (it ships with the PostgreSQL server package):

```bash
DATABASE_URL="$(supabase status -o env | sed -n 's/^DB_URL="\(.*\)"$/\1/p')" npm run load-test -- --users 10000 --rate 15 --seconds 20
```

It takes about five minutes at 10,000 accounts, and deletes its accounts at the end.
