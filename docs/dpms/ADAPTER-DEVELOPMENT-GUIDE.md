# DPMS adapter development guide

An adapter turns one system's records into `RawRecord`s. That is all it does. The engine owns everything else:
- mapping to people and units;
- validation, quality and currency;
- batching, reconciliation and readiness;
- commits, coverage and lineage.

An adapter never writes to DPMS's own collections and never writes to its source.

## 1. The contract (`services/dpms/data/adapters.ts`)

```ts
interface SourceAdapter {
  key: string;                    // "crm-leads"
  contractVersion: number;        // bump when the records it produces change meaning; credentials must be re-bound
  label: string; description: string;
  connectionTypes: ("INTERNAL_API" | "EXTERNAL_API" | "READONLY_DB" | "FILE_IMPORT" | "MANUAL")[];
  configFields: ConfigField[];    // non-secret settings shown in the editor
  pullable: boolean;              // has fetchPage
  reconcilable: boolean;          // has count() matching what fetchPage returns for the same window
  authoritativeSnapshot?: boolean;// a FULL collection lists everything that exists: absences are deletions
  productionAllowed: boolean;     // false: refused on a production server (fixtures, demos)
  destinations?(config): string[];// where the credential will be sent (origins or db hosts): bound at credential time
  validateConfig(config): string[];
  testConnection?(ctx): Promise<{ ok: boolean; detail: string }>;
  fetchPage?(ctx, req: PageRequest): Promise<{ records: RawRecord[]; nextCursor: string | null }>;
  count?(ctx, req): Promise<number>;
}
```

`PageRequest` is `{ mode, since, from, to, cursor, pageSize }`:
- `since` is the incremental point;
- `from` and `to` are a backfill window;
- `cursor` is the adapter's own page cursor.

`RawRecord` fields:

| Field | Meaning |
|---|---|
| `sourceRecordId` | Stable within the source and metric |
| `metric` | A metric code whose `sourceSystem` equals the source's |
| `eventAt` | An ISO instant, or `YYYY-MM-DD` for a date-only fact (kept as that day) |
| `subject` | `USER {externalId}`, `CAMPAIGN {adAccountId, campaignId}` or `ORG {orgKind, value}` |
| `value` · `numerator` / `denominator` · `currency` · `unit` | The figure |
| `status` | `not_applicable`, `incomplete`, or `deleted` (a tombstone) |
| `sourceUpdatedAt` | Drives incremental collection |
| `businessKey` | Use `businessKey(kind, ...parts)` and `phoneKey()`: salted hashes, never clear text |
| `dimensions` | `branch`, `brand`, `businessUnit`, `platform`, `salesOwner` |
| `currencyUnverified` | The source can't vouch for the currency: the record is quarantined |
| `evidence` | A short note, for example "status=closed; rules MKT-QUAL-1" |

## 2. Rules every adapter follows

1. **Network:** only through `safeFetch(url, {credential: ctx.credential(), auth})`.
   - GET only.
   - Only to origins on `DPMS_SOURCE_HOST_ALLOWLIST`.
   - No redirects, with a timeout and a size limit.
   - `auth` is `bearer`, `{scheme: "header", name}` or `{scheme: "delta-hmac", clientId}`.
2. **Databases:** only through `readOnlyFind(db, declared, collection, filter, opts)`.
   - Declare the collections and the exact fields. Never declare names, phones, emails or free text you don't need.
   - Write and code-running operators are refused.
   - Another system's database is opened only with the source's bound credential, only if its host equals the source's `dbHost` and is on `DPMS_SOURCE_DB_ALLOWLIST`.
3. **Secrets:**
   - Never in `configFields`: the registry refuses keys that look like secrets.
   - Never in errors: use `cleanError(e, [credential])`.
4. **Never invent data:**
   - Return `value: null` for missing (never 0).
   - Use `status: "incomplete"` when the source says a value isn't final.
   - Use `status: "not_applicable"` when it doesn't apply.
   - Don't derive facts the source doesn't state. The HRMS adapter never derives an absence.
5. **Paging must be stable.** Order by an immutable key (`_id`) and use it as the cursor.
6. **`count()` must count exactly what `fetchPage` returns** for the same window. If it can't, set `reconcilable: false`; the batch then can't be reconciled.
7. **`authoritativeSnapshot` only** if a FULL read really lists every live record. Withdrawal happens only after a COMPLETE, reconciled FULL collection.
8. **Bump `contractVersion`** whenever a field's meaning, a metric, or the destinations change. Bound credentials must then be re-bound.
9. **Scope rules belong in configuration** (validated) and in the adapter's query, so excluded data is never read. An example is `includeDestinations` or `marketingScope: exclude`.

## 3. Registering

- Core adapters go in the `ADAPTERS` map.
- Task 04B adapters call `registerAdapter()` in `adapters04b.ts`, which `sync.ts` loads.
- Add the adapter to `INTEGRATIONS` in `readiness.ts` with its stage and blockers.

## 4. Testing

Add checks to `scripts/dpms-data04b-check.ts`, or a new suite, against a fixture:
- a stand-in HTTP server on 127.0.0.1 that verifies the auth exactly as the real system does;
- or a fixture database on the scratch mongod.

Cover at least:
- happy path;
- scope exclusions;
- missing, incomplete and not-applicable values;
- wrong credential;
- reconciliation;
- incremental collection;
- tombstones or snapshots, if supported;
- precedence or business keys, if used.

Never point a check at a real system.

## 5. Before production

See [PRODUCTION-INTEGRATION-READINESS.md](PRODUCTION-INTEGRATION-READINESS.md). For each system:
- an agreed read-only endpoint or user;
- a `DPMS_CRED_*` provisioned by operations;
- an allowlist entry;
- verified identity mappings;
- a first collection reviewed by the system's owner;
- management approval to switch on.
