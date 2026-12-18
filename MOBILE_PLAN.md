# Root portal — mobile app plan

*Draft, 2026-12-17. The UI follows the design elements to be shared; this plan fixes everything else.*

## 1. Goal

A production-grade iOS and Android app for the Root portal. Root admins, members, viewers and sales reps get the portal's day-to-day work on their phone:
- see what's pending;
- check reports and their wallet;
- handle tasks;
- jump into any Delta system (CRMs, Finance, HRMS, LMS, Media ERP, CS Portal) with one tap.

The app is **client-side only**: a client of the existing Root API (`backend/src`) with **no backend changes**. It never re-implements a business rule; the web and the app show the same numbers.

## 2. Key decisions

| Decision | Choice | Why |
|---|---|---|
| Framework | **React Native + Expo SDK 58, TypeScript, expo-router** | Same stack as `lms/mobile`: one team, one set of patterns, proven builds |
| Where it lives | `root-sales-crm/mobile/` in this repo | Ships with the API it depends on; types can be shared |
| Data | TanStack Query (with persisted cache), axios, zod | Matches web and LMS mobile; offline-first reads |
| Auth storage | `expo-secure-store` (Keychain/Keystore), never AsyncStorage | Root tokens open *every* system |
| Builds and releases | EAS Build + EAS Submit + EAS Update (OTA) | Store builds, plus instant JS fixes without review |
| Monitoring | Sentry (`@sentry/react-native`) with PII scrubbing | Same as LMS |
| Starting point | Copy LMS mobile's `src/lib/http` (Bearer + single-flight refresh), session, device-id and app-config gate | Already solved and tested |

## 3. Who uses it and what they see

Navigation is **built from `GET /auth/me`**: the role, `pendingAccess`, `reportAccess`, `trafficAccess`, `salespeopleAccess` and `office` decide which tabs exist. It mirrors the web exactly, so there are no new permission rules.

| Audience | Sign-in | Main tabs |
|---|---|---|
| Root admin | `/auth/login` or `/auth/request-code` → `/auth/code-login` | Home · Pending · Systems · Reports · More |
| Member / viewer | same | Only the tabs their grants open |
| Sales rep (`/my`) | `/rep/login` | My day (tracker entry) · Wallet · Rewards · Profile |

## 4. Scope by release

**v1: daily driver (MVP)**
- Sign-in: password, or emailed code. Biometric unlock. Auto-lock.
- **Home:** group snapshot, normalised to AED, as on `/dashboard`.
- **Pending:** all tabs the user is granted (`/pending/*`: sales per CRM, enrolments, finance, HRMS, CS, media, calls), with counts and drill-down. Each item has an "Open in <system>" action.
- **Systems:** the list of orgs the user may open. Tapping one calls `POST /sso/launch` and opens that system in an in-app WebView with its own header, back button and refresh.
- **Tasks:** raise a task, see raised tasks, handle verifications.
- **Wallet** and **Rewards** (claims).
- **Rep area:** today's tracker entry (`/rep/me/entry`), my tracker, wallet.
- **Notifications (local, see §6):** new pending items for my tabs, tasks to verify, reward claims decided.

**v2: reports and people**
- Reports and portal reports (sales, finance, HRMS, media, CS, students, mentors) as mobile cards and charts, with an office filter.
- Salespeople and CSEs: profiles and performance.
- Mentors and Mentor KPIs (read).
- Calls and Pocket recordings, with an in-app audio player using signed URLs.
- Lead traffic (view; manage when granted).

**v3: admin**
- Users: add, grant and office-lock users, import from HRMS (root admin only, behind re-authentication).
- Commission plans (read), Report Org (finance deep reports) as read-only tables.

**Not in the app:** the TV screens (sales, manager, mentors, class, cs-mentors), backups, the registry and role map. These are desktop or wall-screen tools, and v3 can link to the web.

## 5. App structure

```
mobile/
  app.config.ts          env-driven config (API URL, channel, bundle IDs)
  eas.json               development / preview / production profiles
  src/app/               expo-router screens (file = route)
    _layout.tsx          fonts, providers, update/maintenance gate, auth guard, biometric gate
    (auth)/              sign-in · code · rep sign-in
    (admin)/(tabs)/      home · pending · systems · reports · more
    (rep)/(tabs)/        my-day · wallet · rewards · profile
    system/[code].tsx    WebView host for SSO launches
  src/features/          pending, tasks, wallet, reports, systems…: hooks + components per feature
  src/lib/               http, session, device, push, appConfig, format (AED/INR money, dates)
  src/components/ui/     design-system primitives (from your shared UI elements)
  src/theme/             tokens from web/tailwind.config.ts, light + dark
  src/__tests__/
```

## 6. Client-only: working with the API as it is

**No backend changes.** The app uses the Root API exactly as the web does. Checked against the code:
- **Sign-in works unchanged.** `/auth/login`, `/auth/request-code` → `/auth/code-login` and `/rep/login` return tokens in the body, and `/auth/refresh` takes `refreshToken` in the body.
- **CORS doesn't apply.** Native requests send no `Origin`, which `config/cors.ts` allows.
- **Session lifetime:** the access token lasts 8 h and the refresh token 7 d. The app refreshes silently; after 7 days without use, the user signs in again (biometric unlock covers day-to-day re-entry).
- **SSO:** `POST /sso/launch` returns a `url` (`<system>/sso?token=…`), which the app opens in its WebView.
- **Sign-out:** `/auth/logout` only records an audit row; tokens are stateless. The app wipes its own tokens and WebView data. To cut off a lost phone, an admin deactivates the user on the Users page: every request re-checks the account, so the phone is locked out at once.

**What changes without backend help:**

| Feature | Client-only approach | Limit |
|---|---|---|
| Notifications | No server push. A background fetch (`expo-background-task`) checks the pending counts and raises **local notifications** for new items; badge counts are refreshed on open | Fires roughly every 15–30 min, at the OS's discretion; not instant |
| Forced update / maintenance | **EAS Update** for JS fixes (checked on launch); store-version check (`expo-application` version against the App Store / Play listing) for native updates | A maintenance message needs an OTA update instead of a switch |
| Pending badges | Call the `/pending/*` endpoints the user is granted in parallel, cached | A few more requests than one summary call would need |
| Device list / sign out everywhere | Not available. Revocation = deactivate the user (above) | No per-device revoke |

If the backend later adds a push-token endpoint, `src/lib/push.ts` swaps local polling for real push without touching screens.

## 7. Security (this app is a master key)

A Root admin's phone can open every Delta system as Super Admin, so:
- **Biometric or device-PIN lock on launch** and after 5 minutes in the background (`expo-local-authentication`).
- Tokens only in SecureStore (`AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`). Clear the WebView cookies and storage on sign-out.
- Screen-capture blocking and a blurred app-switcher preview on finance, wallet and user screens.
- **Lost phone:** an admin deactivates the user; the next request from that phone is refused (§6).
- HTTPS only; certificate pinning as an option in v2.
- Sentry drops request bodies, emails and phone numbers.
- **Prerequisite:** the estate-wide fixes from `ANALYSIS.md` (repos private, rotated secrets, target-bound SSO tokens). A mobile client widens the attack surface of whatever is still open.

## 8. Quality bar ("pure production style")

- **Native feel:** native stack transitions, haptics, pull-to-refresh, skeleton loaders, empty and error states on every screen, safe areas, large-title headers on iOS.
- **Performance:** FlashList for long lists, `expo-image` caching, a persisted query cache so the app opens instantly with the last data, then refreshes.
- **Offline:** reads work from cache with a "last updated" stamp. Writes (task, tracker entry) are queued, or blocked with a clear message.
- **Accessibility:** Dynamic Type, screen-reader labels, 44 pt touch targets, contrast checked in both themes.
- **Themes:** dark (as the web portal) and light, following the system setting.
- **Testing:**
  - unit tests (Jest + React Native Testing Library) for hooks, formatters and permission-to-tab mapping;
  - Maestro end-to-end flows for sign-in, pending drill-down, SSO launch and the tracker entry.
- **CI** (GitHub Actions): type-check, lint, tests, `expo-doctor`, then EAS preview build on PR and production build on tag.
- **Releases:**
  - Channels `development` → `preview` (internal testers) → `production`.
  - Semantic versions; EAS Update for JS-only fixes.
  - Staged rollout on Android.

## 9. Distribution (internal app)

- **iOS:** Apple Developer account in the company's name. Use TestFlight for testers, then an unlisted App Store app or a Custom App via Apple Business Manager. That keeps it out of public search.
- **Android:** a private app on Managed Google Play, or a closed-testing track.
- Needed from you: the Apple Developer and Google Play accounts, bundle ID (e.g. `com.deltainstitutions.root`), app name, icon and splash.

## 10. Phases and rough timeline (1 developer)

| Phase | Work | Time |
|---|---|---|
| 0 | Design-system tokens and components from your UI elements; project scaffold, CI, EAS, Sentry | 1 week |
| 1 | Auth (both sign-ins, biometric lock), navigation from grants, Home, Systems + SSO WebView | 1.5 weeks |
| 2 | Pending (all tabs), Tasks, Wallet, Rewards, rep tracker | 2 weeks |
| 3 | Local notifications via background fetch, EAS Update and store-version check | 0.5 week |
| 4 | Hardening: offline, accessibility, Maestro E2E, performance; TestFlight / internal-track beta | 1 week |
| — | **v1 in testers' hands** | **~6 weeks** |
| 5 | v2: reports, salespeople, mentors, calls and recordings | 3–4 weeks |
| 6 | v3: admin screens | 2–3 weeks |

## 11. Needed from you to start

1. **UI elements:** colours, typography, components, and screen mockups if you have them (Figma or screenshots).
2. Store accounts, bundle ID, app name and icon.
3. Which pending and task events should raise a notification.
