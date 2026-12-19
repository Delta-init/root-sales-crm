# DPMS Task 08B — Performance Results

**Measured on:** 19 Dec 2026, from `check:dpms-performance` section 11.

**Setup:**
- one local scratch `mongod` (MongoDB 8.2.6, macOS arm64) and the real Express routes, called over HTTP;
- the database holds **5000 synthetic employees plus 13 samples**, with one current November result each;
- the scale employees sit in one synthetic company of 10 departments.

Each figure is the median of 5 timed requests after one warm-up, with the slowest of the 5 alongside. It is server time plus the local HTTP round trip.

| Request | Median (ms) | Max (ms) |
|---|---:|---:|
| directory page1 group | 47 | 51 |
| directory page150 group | 46 | 49 |
| directory department filter group | 40 | 42 |
| directory search group | 34 | 37 |
| directory coverage filter group | 39 | 48 |
| directory page1 department head | 26 | 32 |
| scorecard open | 21 | 26 |
| history open | 19 | 24 |

**Other measurements:**
- **Index use:** the period query uses an index (IXSCAN). It examined 5,015 keys and 5,015 documents for 5,015 results. These are the current results of one period across the whole group, the input to the per-person grouping.
- **Response size:** a directory page of 25 rows is 20,607 bytes. The browser never receives more than one page.
- **Setup times:** inserting 5,000 people took 60 ms; their results took 179 ms.
- **Memory:** the test process ran at 245 MB RSS.

## Limitations

- **Group-wide directory work grows with population.** Each group-wide directory request groups every current result of the period (one per person) inside MongoDB before paging. That is linear in the population; at 5,000 it is about 45 ms. For much larger groups, a materialized "current result per person and period" collection, maintained when a run completes, would make pages constant-time. **Not built** (not needed at this size).
- **Per-row checks are on the page only.** The exact per-row access check (`Access.employeeAt`) runs for the 25 rows on the page only, so its cost doesn't grow with population.
- **Local measurements only.** These figures come from one local machine with no network latency. Production hardware, and data from real KPIs, were not measured (deployment isn't approved).
