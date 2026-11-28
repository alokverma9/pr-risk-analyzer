# Authentication and Permissions

There are **five principals**, each with exactly one authentication mechanism.

| Principal | Mechanism | Can do |
|---|---|---|
| GitHub (webhook sender) | HMAC-SHA256 signature | `POST /webhooks/github` only |
| The App (our worker/API acting on GitHub) | App JWT → installation token | Read PRs/contents, write PR comments, within granted permissions |
| Dashboard user | GitHub OAuth → server-side session | Read analytics for repos they can access |
| Operator / Prometheus | Static bearer token | `GET /metrics` |
| Anonymous | none | `/healthz`, `/readyz`, login redirect |

---

## 1. Webhook authentication

- Secret: `GITHUB_WEBHOOK_SECRET` (high entropy, >= 32 random bytes, generated with `openssl rand -hex 32`).
- Algorithm: `HMAC_SHA256(secret, rawBody)`, compared to `X-Hub-Signature-256` with `crypto.timingSafeEqual` after verifying equal length.
- **Rotation:** accept either `GITHUB_WEBHOOK_SECRET` or `GITHUB_WEBHOOK_SECRET_PREVIOUS`; rotate by (1) setting previous=old, current=new, deploy, (2) change secret in the GitHub App settings, (3) remove previous after confirming no failed deliveries.
- Failed signatures are logged at `warn` (IP, delivery id, no body) and counted in `webhook_requests_total{outcome="invalid_signature"}`.

## 2. GitHub App authentication

```
App private key (RS256) ──▶ short-lived App JWT (<= 10 min, iat backdated 60s)
                                │
                                ▼
          POST /app/installations/{id}/access_tokens ──▶ installation token (~1 h)
                                │
                                ▼
                  Octokit calls scoped to that installation
```

- Use the `octokit` `App` class, which creates and caches installation tokens; do not hand-roll JWT caching unless required.
- Never log tokens; never persist installation tokens to the DB.
- On `401` from GitHub with a cached token, drop the token and retry once.
- The installation id comes from the **signed webhook payload** (trusted after signature verification), never from client input.

### Least-privilege App permissions

| Permission | Level | Why |
|---|---|---|
| Pull requests | Read & write | Read PR metadata; create/update the comment |
| Contents | Read | Compare diff, tarball, base file contents |
| Metadata | Read | Mandatory |
| *(optional, post-v1)* Checks | Read & write | Check Run status |

Subscribed events: `pull_request`, `installation`, `installation_repositories`. **No** issues, actions, secrets, administration or members permissions.

Also enable under the App's OAuth settings: "Request user authorization (OAuth) during installation" **off**; callback URL `PUBLIC_BASE_URL/auth/github/callback`; **expire user authorization tokens** on; do **not** store user tokens (see below).

## 3. Dashboard authentication (GitHub OAuth)

Flow (authorization code + PKCE):

1. `GET /auth/github/login`: generate `state` (32 random bytes) and PKCE `code_verifier`; store in a short-lived (10 min) `HttpOnly; Secure; SameSite=Lax` cookie (signed); redirect.
2. `GET /auth/github/callback`: verify `state` matches cookie, exchange `code` + `code_verifier` for a user token **in memory only**.
3. Using that token: `GET /user`, then `GET /user/installations` and, for each installation, `GET /user/installations/{id}/repositories` (paginated, cap 1000 repos).
4. Discard the user token. Keep only `{userId, login, avatarUrl, repoIds[]}`.
5. Create session: opaque 256-bit random id, stored in Redis `session:{id}` with TTL `SESSION_TTL_HOURS` (default 8 h, absolute). Cookie: `__Host-session`, `HttpOnly; Secure; SameSite=Lax; Path=/`.

Re-login refreshes the accessible repo set. There is no refresh token and no background token use.

**CSRF:** same-origin SPA + `SameSite=Lax` + the only state-changing endpoint (`POST /auth/logout`) additionally requires an `Origin` header equal to `PUBLIC_BASE_URL`.

## 4. Authorization rules

| Resource | Rule |
|---|---|
| `/api/v1/repositories` | Return only repos with `id ∈ session.repoIds` **and** present in our DB |
| `/api/v1/repositories/:id/*` | `404` if `id ∉ session.repoIds` (not `403`, avoids existence leaks) |
| `/api/v1/runs/:id` | Load run → check `run.repositoryId ∈ session.repoIds` else `404` |
| Writes | None in v1 besides logout |

Implement as a single Fastify `preHandler` (`requireSession`) plus a `assertRepoAccess(session, repoId)` helper used by every route; add a test that iterates **all** `/api/v1` routes and asserts an unauthenticated request gets `401` and a foreign repo gets `404` (route-table-driven test so new routes cannot forget auth).

## 5. Roles

v1 has **no application-level roles**. Access equals "GitHub says you can access this repo through an installation of this app". Documented limitation: read access to a private repo implies read access to its risk analytics (which contain file paths and summaries). Post-v1 option: require `push` permission via `GET /repos/{id}` with the user's token.

## 6. Secrets inventory

| Secret | Where it lives | Rotation |
|---|---|---|
| GitHub App private key | platform secret store → env | regenerate in App settings, deploy, delete old key |
| Webhook secret | env | procedure in §1 |
| OAuth client secret | env | regenerate in App settings |
| Anthropic API key | env | provider console |
| `METRICS_TOKEN` | env | any time |
| Session cookies | Redis | TTL; `FLUSHDB` of session keys on suspected compromise |

Never commit secrets. `.env` is git-ignored; `.env.example` has placeholders only. See [SECURITY](SECURITY.md).
