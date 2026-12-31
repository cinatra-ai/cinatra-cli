// packages/cli/src/login.mjs
//
// `cinatra login` — interactive browser sign-in to a Cinatra instance, plus
// the token cache + profile model the Class-A control-plane client uses.
//
// cinatra#255 (G2). Builds STRICTLY on the instance's EXISTING OAuth surface —
// it invents no new server auth:
//   * Discovers OAuth metadata for the instance's authorization server, which
//     is mounted at `<origin>/api/auth` — so the RFC 8414 document lives at the
//     PATH-SUFFIXED `/.well-known/oauth-authorization-server/api/auth`, not at
//     the root well-known location (cinatra-cli#203; see
//     `authorizationServerUrlFor`).
//   * Registers a PUBLIC client via Dynamic Client Registration (DCR is on by
//     default on the instance), no secret stored.
//   * Runs the `authorization_code` + PKCE flow with a loopback redirect
//     listener, opening the system browser.
//   * Caches tokens per named PROFILE (keyed by `--app-url`) under
//     `~/.config/cinatra/credentials.json` at mode 0600, and refreshes with the
//     stored `refresh_token` before expiry.
//
// All OAuth mechanics come from `@modelcontextprotocol/client` (already a CLI
// dependency, ships an OAuth client) — we drive its pure primitives
// (`discoverAuthorizationServerMetadata`, `registerClient`, `startAuthorization`,
// `exchangeAuthorization`, `refreshAuthorization`) rather than reimplementing
// the protocol.
//
// WHAT THIS PATH TALKS TO, and why it carries no `versionNegotiation`
// (cinatra#2218, CLI leg — grounded before choosing, not assumed):
// this module opens NO MCP session. It has no `Client`, no transport, and no
// JSON-RPC peer. Its only peer is the target instance's OAuth AUTHORIZATION
// SERVER (better-auth, mounted at `/api/auth`), reached over plain HTTPS with
// RFC 8414 / OIDC discovery, RFC 7591 dynamic client registration, and the
// RFC 7636 PKCE authorization-code flow. There is no protocol revision to
// negotiate on this surface, so a `versionNegotiation` constant here would be
// inert decoration; the sibling marketplace path is the one that negotiates.
//
// The path does carry ONE revision-bearing knob, and it is pinned below rather
// than left to a default: `discoverAuthorizationServerMetadata` stamps an
// `MCP-Protocol-Version` request header from the package's
// `LATEST_PROTOCOL_VERSION`.
//
// SECURITY: tokens are NEVER logged. The cache file is created/chmod'd 0600.
// The loopback listener binds 127.0.0.1 on an ephemeral port, accepts exactly
// ONE redirect, validates `state`, and shuts down immediately.

import { createServer } from "node:http";
import { mkdir, readFile, writeFile, chmod, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

import {
  discoverAuthorizationServerMetadata,
  registerClient,
  startAuthorization,
  exchangeAuthorization,
  refreshAuthorization,
  IssuerMismatchError,
} from "@modelcontextprotocol/client";

/**
 * The RFC 6749 §4.1.2.1 authorization-error codes, plus the two OIDC additions
 * a Cinatra instance can return. Used to decide whether the `error` value on a
 * redirect may be shown to the operator at all.
 *
 * SECURITY: everything on an authorization callback — `error`,
 * `error_description`, `error_uri`, `iss` — is attacker-controllable in a mix-up
 * attack, and `bin/cinatra.mjs` prints `error.message` straight to a terminal.
 * Echoing those values would put attacker-chosen text (and control characters)
 * on an operator's console. An allowlist of known codes is safe to display and
 * still diagnostic; anything else is replaced with a fixed label.
 */
const DISPLAYABLE_OAUTH_ERROR_CODES = new Set([
  "invalid_request",
  "unauthorized_client",
  "access_denied",
  "unsupported_response_type",
  "invalid_scope",
  "server_error",
  "temporarily_unavailable",
  "interaction_required",
  "login_required",
]);

/** An authorization-callback `error` value, reduced to something safe to print. */
function displayableAuthorizationError(raw) {
  return DISPLAYABLE_OAUTH_ERROR_CODES.has(raw) ? raw : "unrecognized error code (not shown)";
}

/**
 * Rethrow a token-exchange failure with the attacker-controllable issuer value
 * REMOVED from the operator-facing message.
 *
 * `IssuerMismatchError`'s own message embeds the `received` issuer, and the
 * upstream contract states callers MUST NOT display it on the
 * `authorization_response` path — it is exactly the value an attacker controls
 * in a mix-up attack, and `bin/cinatra.mjs` prints `error.message` to a
 * terminal. The replacement message keeps every fact that came from a source we
 * trust (the failure, the RFC, and the issuer WE expected, read from our own
 * validated metadata) and drops only the received value. The original error is
 * preserved on `.cause` for a caller that wants to inspect it programmatically —
 * nothing in this CLI does, and nothing prints a `.cause`.
 *
 * The `metadata` arm is left alone deliberately: there the `received` value came
 * from a document fetched from the operator's OWN configured origin, it is a
 * configuration error they must be able to see to fix, and the upstream warning
 * does not extend to it.
 */
export function rethrowWithoutUntrustedIssuer(err) {
  if (err instanceof IssuerMismatchError && err.kind === "authorization_response") {
    throw new Error(
      "Sign-in aborted: the authorization server that answered is not the one this " +
        `login started with (RFC 9207 issuer check failed; expected ${JSON.stringify(err.expected)}). ` +
        "The value it returned is not shown because it is attacker-controllable. " +
        "No authorization code was redeemed.",
      { cause: err },
    );
  }
  throw err;
}

/**
 * The `MCP-Protocol-Version` header value this CLI stamps on its OAuth
 * metadata-discovery requests, pinned EXPLICITLY.
 *
 * `discoverAuthorizationServerMetadata` defaults this to the package's
 * `LATEST_PROTOCOL_VERSION`. Measured, that constant is `"2025-11-25"` in BOTH
 * `@modelcontextprotocol/sdk@1.29.0` (the package this CLI is migrating off) and
 * `@modelcontextprotocol/core@2.0.0` (which `@modelcontextprotocol/client@2.0.0`
 * exact-pins), so writing it out is wire-neutral TODAY — the discovery request
 * is byte-identical across the migration.
 *
 * It is written out anyway because leaving it defaulted makes a header this CLI
 * sends to every operator's authorization server move on a dependency bump, with
 * no diff in this repo to review. Discovery is not the negotiated MCP surface,
 * so the header is a claim rather than a negotiation, and a claim should be a
 * decision. Bump it deliberately, with a probe.
 */
export const OAUTH_DISCOVERY_PROTOCOL_VERSION = "2025-11-25";

// The OAuth scopes the CLI requests. `mcp:connect` is the instance's admission
// scope for the control plane; the `cli:*` scopes (the CLI remote-target security model) admit the
// authenticated `/api/cli/*` read/authoring control plane; the rest are
// standard OIDC scopes for the token + refresh. Authorization (role) is
// enforced SERVER-SIDE per endpoint from the verified subject — the scope only
// admits ("scope admits, role authorizes").
export const CLI_OAUTH_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "mcp:connect",
  "cli:status",
  "cli:agent:read",
  "cli:agent:write",
  // The extensions reconcile control plane (cinatra-cli#126): `--plan` (read)
  // and `--apply` (operator write). The host's verified-bearer guard requires
  // the EXACT endpoint scope (no `cli:*` fallback), so a remote-profile
  // `cinatra extensions reconcile` needs these requested at login.
  "cli:extensions:read",
  "cli:extensions:write",
];

const CLIENT_NAME = "Cinatra CLI";

// The CLI remote-target security model: the dedicated RFC 8707 resource the CLI binds its token to. Passing
// `resource=<origin>/api/cli` on authorize/exchange/refresh makes the AS mint a
// JWT with `aud=<origin>/api/cli`, which the server's verified-Bearer resolver
// JWKS-verifies as a remote Bearer — distinct from the `/api/mcp` audience.
const CLI_RESOURCE_PATH = "/api/cli";

/**
 * The RFC 8707 `resource` URL for a target origin. Normalized from
 * `URL.origin` (no trailing-slash / double-path drift) so the minted token's
 * audience exactly matches the server's expected `/api/cli` audience.
 *
 * @param {string} origin a normalized instance origin (no path / trailing slash)
 * @returns {URL}
 */
export function cliResourceFor(origin) {
  return new URL(`${origin}${CLI_RESOURCE_PATH}`);
}

/**
 * The path a Cinatra instance mounts its better-auth AUTHORIZATION SERVER at.
 *
 * The instance origin and the authorization server are TWO DIFFERENT URLs and
 * this module used to conflate them (cinatra-cli#203). The origin is the
 * RESOURCE server — it is what `--app-url` names, what a profile is keyed by,
 * and what the RFC 8707 `resource` (`<origin>/api/cli`) is built from. The
 * authorization server is mounted UNDERNEATH it at `/api/auth`, and every
 * OAuth-side URL the instance publishes is relative to THAT.
 */
const AUTH_BASE_PATH = "/api/auth";

/**
 * The authorization-server URL for a target instance origin — the value the
 * `@modelcontextprotocol/client` OAuth primitives call `authorizationServerUrl`.
 *
 * WHY THIS EXISTS (cinatra-cli#203). Passing the bare ORIGIN here made metadata
 * discovery fail against every real instance. `buildDiscoveryUrls` branches on
 * `url.pathname !== "/"`: for a pathless URL it tries ONLY the two ROOT
 * well-known locations, and a Cinatra instance serves neither. Measured live
 * against a deployed instance, anonymously (2026-08-06):
 *
 *   GET /.well-known/oauth-authorization-server           -> 404
 *   GET /.well-known/openid-configuration                 -> 404
 *   GET /.well-known/oauth-authorization-server/api/auth  -> 200
 *   GET /.well-known/openid-configuration/api/auth        -> 200
 *
 * Both root probes 404, the library treats 4xx as "try the next URL", the list
 * runs out, and discovery returns `undefined` — so `cinatra login` aborted with
 * "Could not discover OAuth metadata …" before ever opening a browser.
 *
 * With the `/api/auth` suffix the URL HAS a path, so the library asks for the
 * path-suffixed well-known locations the instance actually serves. The suffixed
 * value is also the ONLY one that can satisfy v2's RFC 8414 §3.3 issuer-echo
 * check, which is run on every `200`: the document published there carries
 * `issuer: <origin>/api/auth`, and the check requires the issuer to equal the
 * URL that was requested. Requesting the bare origin could never satisfy it.
 *
 * NOT DERIVED FROM RFC 9728 protected-resource metadata, and that is measured
 * rather than assumed. The instance does publish
 * `/.well-known/oauth-protected-resource/api/cli` with an `authorization_servers`
 * entry, which would be the spec-correct way to learn this URL — but on a
 * reverse-proxied deployment that document is emitted with the app's INTERNAL
 * bind address, so following it would send the CLI to a dead host. Reported
 * separately; the conventional mount is what actually works, and it is the same
 * assumption this module already makes for `/api/cli`.
 *
 * @param {string} origin a normalized instance origin (no path / trailing slash)
 * @returns {string} e.g. `https://instance.example.com/api/auth`
 */
export function authorizationServerUrlFor(origin) {
  return new URL(AUTH_BASE_PATH, origin).href;
}

/**
 * The well-known URLs metadata discovery will actually request for `origin`,
 * in the library's own priority order. Diagnostics only — the library builds
 * its own list internally — so it is pinned against the library's exported
 * `buildDiscoveryUrls` in the tests rather than trusted to stay in step.
 */
export function discoveryUrlsFor(origin) {
  return [
    new URL(`/.well-known/oauth-authorization-server${AUTH_BASE_PATH}`, origin).href,
    new URL(`/.well-known/openid-configuration${AUTH_BASE_PATH}`, origin).href,
    new URL(`${AUTH_BASE_PATH}/.well-known/openid-configuration`, origin).href,
  ];
}

/** The "discovery found nothing" message, naming every URL that was tried. */
function discoveryFailureMessage(origin, purpose) {
  return (
    `Could not discover OAuth metadata for ${origin}${purpose}. ` +
    `No authorization-server document at any of: ${discoveryUrlsFor(origin).join(", ")}. ` +
    `Check that ${origin} is a Cinatra instance and is reachable.`
  );
}

// ---------------------------------------------------------------------------
// Credentials store
// ---------------------------------------------------------------------------

/**
 * Resolve the credentials file path. Honors `XDG_CONFIG_HOME`, else
 * `~/.config/cinatra/credentials.json`.
 */
export function resolveCredentialsPath(env = process.env) {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const base = xdg ? xdg : join(homedir(), ".config");
  return join(base, "cinatra", "credentials.json");
}

/** Loopback hostnames that may legitimately be served over plain HTTP in dev. */
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * True for a loopback hostname. Accepts `localhost`, the IPv6 loopback
 * (`::1`/`[::1]`), and the ENTIRE IPv4 `127.0.0.0/8` block — and rejects
 * lookalikes (`127.0.0.1.evil.com`, `0x7f.0.0.1`, `localhost.evil.com`). A
 * non-loopback origin is the gate for refusing remote destructive operations
 * and for requiring a token (the CLI remote-target security model).
 */
export function isLoopbackHostname(hostname) {
  if (LOOPBACK_HOSTNAMES.has(hostname)) return true;
  // Exact dotted-quad in 127.0.0.0/8 — each octet 0-255, no extra labels.
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!m) return false;
  const octets = m.slice(1).map((o) => Number(o));
  if (octets.some((o) => o > 255)) return false;
  return octets[0] === 127;
}

/**
 * True when an origin/URL resolves to a loopback host. Returns false for any
 * malformed URL (fail-closed — an unparseable target is treated as remote).
 */
export function isLoopbackOrigin(originOrUrl) {
  try {
    return isLoopbackHostname(new URL(originOrUrl).hostname);
  } catch {
    return false;
  }
}

/**
 * Normalize an app URL into a stable profile key (origin only, no trailing
 * slash). Throws on an invalid URL so a typo can't silently create a junk
 * profile.
 *
 * SECURITY: rejects plaintext `http:` for any NON-loopback host. OAuth tokens
 * (and the later `Authorization: Bearer …` calls) must never cross the network
 * in the clear — only `https:`, or `http:` to a loopback dev host, is allowed.
 */
export function appUrlToProfileKey(appUrl) {
  let u;
  try {
    u = new URL(appUrl);
  } catch {
    throw new Error(`Invalid --app-url: ${appUrl}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error(`--app-url must be http(s): ${appUrl}`);
  }
  if (u.protocol === "http:" && !isLoopbackHostname(u.hostname)) {
    throw new Error(
      `--app-url must use https for a remote host (plaintext http is allowed only for loopback): ${appUrl}`,
    );
  }
  return u.origin;
}

/** Read the full credentials store ({ version, profiles, defaultProfile }). */
export async function readCredentialsStore(env = process.env) {
  const path = resolveCredentialsPath(env);
  try {
    const raw = await readFile(path, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return {
        version: parsed.version ?? 1,
        defaultProfile: parsed.defaultProfile ?? null,
        profiles:
          parsed.profiles && typeof parsed.profiles === "object"
            ? parsed.profiles
            : {},
      };
    }
  } catch {
    // ENOENT / malformed → empty store.
  }
  return { version: 1, defaultProfile: null, profiles: {} };
}

/**
 * Write the credentials store ATOMICALLY with strict 0600 perms.
 *
 * SECURITY: the token body is written to a FRESH 0600 temp file (so it never
 * exists at the final path while world-readable, even if a pre-existing
 * `credentials.json` was 0644), then atomically renamed into place. The
 * `wx` flag ensures the temp file is newly created (never an attacker-planted
 * symlink) and `mode: 0o600` sets its perms at creation. The parent dir is
 * created 0700.
 */
export async function writeCredentialsStore(store, env = process.env) {
  const path = resolveCredentialsPath(env);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const body = JSON.stringify(store, null, 2);
  const tmpPath = `${path}.${randomUUID()}.tmp`;
  try {
    // `wx` = create + exclusive (fail if exists); mode 0o600 at creation time.
    await writeFile(tmpPath, body, { mode: 0o600, flag: "wx" });
    await chmod(tmpPath, 0o600).catch(() => {});
    await rename(tmpPath, path);
  } catch (err) {
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
}

/** Persist a single profile's record, optionally marking it the default. */
export async function saveProfile(profileKey, record, options = {}, env = process.env) {
  const store = await readCredentialsStore(env);
  store.profiles[profileKey] = record;
  if (options.makeDefault || !store.defaultProfile) {
    store.defaultProfile = profileKey;
  }
  await writeCredentialsStore(store, env);
}

// ---------------------------------------------------------------------------
// Loopback redirect listener
// ---------------------------------------------------------------------------

/**
 * Start a one-shot loopback listener on 127.0.0.1:<ephemeral>. Resolves with
 * `{ redirectUrl, waitForCode() }`. `waitForCode()` resolves with
 * `{ code, iss }` once the browser is redirected back (validating `state`), or
 * rejects on an OAuth error redirect / state mismatch. The server is always
 * closed.
 *
 * `iss` is the RFC 9207 issuer identifier the authorization server puts on the
 * authorization RESPONSE. It is forwarded to `exchangeAuthorization`, which
 * validates it against the discovered metadata's `issuer` before redeeming the
 * code — the mix-up defence. It is `undefined` when the server does not send one.
 */
export async function startLoopbackListener(expectedState) {
  return await new Promise((resolveListener, rejectListener) => {
    let resolveCode;
    let rejectCode;
    const codePromise = new Promise((res, rej) => {
      resolveCode = res;
      rejectCode = rej;
    });

    const server = createServer((req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404).end("Not found");
        return;
      }
      const error = url.searchParams.get("error");
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      // RFC 9207 `iss` — absent on servers that do not implement it, in which
      // case `undefined` (not `null`) is what the validator expects.
      const iss = url.searchParams.get("iss") ?? undefined;

      const finish = (statusText) => {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(
          `<!doctype html><html><body style="font-family:system-ui;padding:2rem">` +
            `<h2>Cinatra CLI</h2><p>${statusText}</p>` +
            `<p>You can close this tab and return to your terminal.</p></body></html>`,
        );
        server.close();
      };

      if (error) {
        finish("Sign-in failed. See your terminal for details.");
        // NOT interpolated raw — see DISPLAYABLE_OAUTH_ERROR_CODES.
        rejectCode(new Error(`Authorization error: ${displayableAuthorizationError(error)}`));
        return;
      }
      if (!code) {
        finish("Sign-in failed: no authorization code returned.");
        rejectCode(new Error("No authorization code in redirect."));
        return;
      }
      if (state !== expectedState) {
        finish("Sign-in failed: state mismatch.");
        rejectCode(new Error("State mismatch in OAuth redirect (possible CSRF)."));
        return;
      }
      finish("Signed in successfully.");
      resolveCode({ code, iss });
    });

    server.on("error", rejectListener);
    // Bind loopback + ephemeral port.
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      const redirectUrl = `http://127.0.0.1:${port}/callback`;
      resolveListener({ redirectUrl, waitForCode: () => codePromise, close: () => server.close() });
    });
  });
}

/** Open a URL in the system browser (best-effort; never throws). */
export function openBrowser(url) {
  const platform = process.platform;
  const cmd =
    platform === "darwin" ? "open" : platform === "win32" ? "cmd" : "xdg-open";
  const args = platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // No browser launcher available — the caller prints the URL as a fallback.
  }
}

// ---------------------------------------------------------------------------
// Login flow
// ---------------------------------------------------------------------------

/**
 * Run the interactive `cinatra login` flow against `appUrl`.
 *
 * @param {object} opts
 * @param {string} opts.appUrl     Target instance origin (required).
 * @param {string} [opts.profile]  Profile name override (defaults to the origin).
 * @param {boolean} [opts.makeDefault] Mark this profile the default target.
 * @param {(url:string)=>void} [opts.open] Browser opener (injectable for tests).
 * @param {(m:string)=>void} [opts.log]    Logger (injectable for tests).
 * @param {object} [opts.env]
 * @returns {Promise<{ profileKey: string }>}
 */
export async function runLogin(opts) {
  const log = opts.log ?? ((m) => console.log(m));
  const open = opts.open ?? openBrowser;
  const env = opts.env ?? process.env;

  if (!opts.appUrl) {
    throw new Error("Usage: cinatra login --app-url <https://instance> [--profile <name>] [--default]");
  }
  const profileKey = opts.profile ?? appUrlToProfileKey(opts.appUrl);
  const origin = appUrlToProfileKey(opts.appUrl);

  // The instance's AUTHORIZATION SERVER — `<origin>/api/auth`, not the bare
  // origin. See `authorizationServerUrlFor`: the origin is the resource server,
  // and passing it here is what made discovery 404 on every real instance
  // (cinatra-cli#203). Every primitive below that takes an
  // `authorizationServerUrl` gets this value, not `origin`.
  const authorizationServerUrl = authorizationServerUrlFor(origin);

  // 1. Discover the authorization-server metadata.
  log(`Discovering OAuth configuration at ${authorizationServerUrl} …`);
  const metadata = await discoverAuthorizationServerMetadata(authorizationServerUrl, {
    protocolVersion: OAUTH_DISCOVERY_PROTOCOL_VERSION,
  });
  if (!metadata) {
    throw new Error(discoveryFailureMessage(origin, ""));
  }

  // 2. Start the loopback listener so we have the concrete redirect URI for DCR.
  const expectedState = randomUUID();
  const listener = await startLoopbackListener(expectedState);

  try {
    // 3. Register a PUBLIC client (DCR). No secret is requested or stored.
    const clientInformation = await registerClient(authorizationServerUrl, {
      metadata,
      clientMetadata: {
        client_name: CLIENT_NAME,
        redirect_uris: [listener.redirectUrl],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none", // public client (PKCE)
        scope: CLI_OAUTH_SCOPES.join(" "),
      },
      scope: CLI_OAUTH_SCOPES.join(" "),
    });

    // FAIL CLOSED if the AS handed back a CONFIDENTIAL client. We only persist
    // `client_id` (a public client has no secret), so a confidential client
    // would exchange once but break on refresh — and we must not be tricked
    // into a secret-bearing flow on a CLI. Require a public (`none`) client.
    const issuedAuthMethod =
      clientInformation.token_endpoint_auth_method ?? "none";
    if (clientInformation.client_secret || issuedAuthMethod !== "none") {
      throw new Error(
        "Refusing to continue: the instance issued a confidential OAuth client " +
          `(token_endpoint_auth_method="${issuedAuthMethod}"). The CLI requires a ` +
          "public PKCE client. Check the instance's Dynamic Client Registration policy.",
      );
    }

    // 4. Build the authorization URL (PKCE) and open the browser. Bind the
    //    token to the `/api/cli` resource (RFC 8707) so it is JWKS-verifiable
    //    as a remote Bearer at the CLI control plane (the CLI remote-target security model).
    const resource = cliResourceFor(origin);
    const { authorizationUrl, codeVerifier } = await startAuthorization(authorizationServerUrl, {
      metadata,
      clientInformation,
      redirectUrl: listener.redirectUrl,
      scope: CLI_OAUTH_SCOPES.join(" "),
      state: expectedState,
      resource,
    });

    log("Opening your browser to sign in …");
    log(`If it doesn't open, visit:\n  ${authorizationUrl.toString()}`);
    open(authorizationUrl.toString());

    // 5. Wait for the redirect + exchange the code for tokens.
    //
    // `iss` (RFC 9207) is forwarded so `exchangeAuthorization` can run the
    // mix-up check against `metadata.issuer` BEFORE the code is redeemed. This
    // is REQUIRED, not optional hardening: `exchangeAuthorization` runs
    // `validateAuthorizationResponseIssuer` unconditionally, and when the
    // metadata advertises `authorization_response_iss_parameter_supported: true`
    // an ABSENT `iss` is itself a failure (`IssuerMismatchError`). A live cinatra
    // instance advertises exactly that, so dropping `iss` here would break every
    // sign-in at the token exchange. Servers that do not advertise it and send
    // no `iss` are unaffected — that row of the decision table is a no-op.
    const { code, iss } = await listener.waitForCode();
    const tokens = await exchangeAuthorization(authorizationServerUrl, {
      metadata,
      clientInformation,
      authorizationCode: code,
      iss,
      codeVerifier,
      redirectUri: listener.redirectUrl,
      // Same `resource` as the authorize request — the exchange must echo it so
      // the minted token's audience is `<origin>/api/cli`.
      resource,
    }).catch(rethrowWithoutUntrustedIssuer);

    // 6. Persist the profile (tokens never logged). Persist `resource` so a
    //    later refresh re-sends it and keeps the token audience-bound.
    const record = buildProfileRecord({
      origin,
      clientInformation,
      tokens,
      resource: resource.href,
    });
    await saveProfile(profileKey, record, { makeDefault: opts.makeDefault }, env);

    log(`Signed in. Saved profile "${profileKey}" → ${origin}.`);
    return { profileKey };
  } finally {
    listener.close();
  }
}

/** Shape a stored profile record from an issued token set. */
export function buildProfileRecord(
  { origin, clientInformation, tokens, resource },
  now = Date.now(),
) {
  const expiresAt =
    typeof tokens.expires_in === "number"
      ? now + tokens.expires_in * 1000
      : null;
  return {
    origin,
    clientId: clientInformation.client_id,
    // Public client (PKCE) — no client secret is stored.
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token ?? null,
    tokenType: tokens.token_type ?? "Bearer",
    scope: tokens.scope ?? CLI_OAUTH_SCOPES.join(" "),
    // The CLI remote-target security model: the RFC 8707 resource the token is bound to (re-sent on refresh
    // so the refreshed token keeps `aud=<origin>/api/cli`). Defaults to the
    // origin's `/api/cli` resource when not explicitly supplied.
    resource: resource ?? cliResourceFor(origin).href,
    expiresAt,
    obtainedAt: now,
  };
}

// ---------------------------------------------------------------------------
// Token resolution for Class-A client calls
// ---------------------------------------------------------------------------

// Refresh when the access token is within this window of expiry (or expired).
const REFRESH_SKEW_MS = 60_000;

/**
 * Resolve a usable bearer access token for a target. Selects the profile by
 * `appUrl` (or the store's default), refreshes it if near/over expiry using the
 * stored refresh token, persists the refreshed record, and returns the token.
 *
 * @returns {Promise<{ accessToken: string, origin: string, profileKey: string }>}
 * @throws when no matching profile exists (caller falls back to direct-PG).
 */
export async function resolveAccessToken(opts = {}) {
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now();
  const store = await readCredentialsStore(env);

  const profileKey = opts.appUrl
    ? appUrlToProfileKey(opts.appUrl)
    : (opts.profile ?? store.defaultProfile);
  if (!profileKey) {
    throw new Error("No Cinatra login profile. Run `cinatra login --app-url <url>` first.");
  }
  const record = store.profiles[profileKey];
  if (!record) {
    throw new Error(`No login profile "${profileKey}". Run \`cinatra login --app-url <url>\`.`);
  }

  const fresh =
    record.expiresAt == null || record.expiresAt - now > REFRESH_SKEW_MS;
  if (fresh) {
    return { accessToken: record.accessToken, origin: record.origin, profileKey };
  }

  // Near/over expiry → refresh.
  if (!record.refreshToken) {
    throw new Error(
      `Login for "${profileKey}" expired and has no refresh token. Run \`cinatra login\` again.`,
    );
  }
  // Same authorization-server URL the interactive login used (cinatra-cli#203).
  // Re-DERIVED from the stored origin rather than persisted: an instance that
  // ever moves its auth mount then fixes both paths at once, and a profile
  // written by an older CLI needs no migration.
  const authorizationServerUrl = authorizationServerUrlFor(record.origin);
  const metadata = await discoverAuthorizationServerMetadata(authorizationServerUrl, {
    protocolVersion: OAUTH_DISCOVERY_PROTOCOL_VERSION,
  });
  if (!metadata) {
    throw new Error(discoveryFailureMessage(record.origin, " to refresh"));
  }
  // Re-send the stored RFC 8707 resource so the refreshed token keeps the
  // `<origin>/api/cli` audience (the CLI remote-target security model). Fall back to the origin's resource
  // for profiles persisted before `resource` was stored.
  const refreshResource = record.resource
    ? new URL(record.resource)
    : cliResourceFor(record.origin);
  const tokens = await refreshAuthorization(authorizationServerUrl, {
    metadata,
    clientInformation: { client_id: record.clientId },
    refreshToken: record.refreshToken,
    resource: refreshResource,
  });
  const updated = buildProfileRecord(
    {
      origin: record.origin,
      clientInformation: { client_id: record.clientId },
      tokens: {
        ...tokens,
        // A refresh response may omit refresh_token — keep the existing one.
        refresh_token: tokens.refresh_token ?? record.refreshToken,
      },
      resource: refreshResource.href,
    },
    now,
  );
  await saveProfile(profileKey, updated, {}, env);
  return { accessToken: updated.accessToken, origin: record.origin, profileKey };
}

/** Mask a token for any human-facing diagnostic. NEVER print the raw token. */
export function maskToken(token) {
  if (typeof token !== "string" || token.length < 8) return "***";
  return `${token.slice(0, 4)}…${token.slice(-2)}`;
}

// ---------------------------------------------------------------------------
// Class-A remote client — authenticated calls to the instance control plane
// ---------------------------------------------------------------------------

/**
 * Resolve the target origin + a bearer token for a Class-A call. Prefers an
 * explicit `--app-url`; else the named/default profile.
 */
async function resolveTarget({ appUrl, profile, env } = {}) {
  const resolved = await resolveAccessToken({ appUrl, profile, env });
  // When --app-url was given, honor it as the request origin (the profile's
  // stored origin should match, but the caller's explicit choice wins).
  const origin = appUrl ? appUrlToProfileKey(appUrl) : resolved.origin;
  return { origin, accessToken: resolved.accessToken };
}

/**
 * Authenticated GET against the instance, returning parsed JSON. Throws a clean
 * error on a non-2xx (surfacing the server's `error` message when present).
 * NEVER logs the bearer token.
 */
export async function cliApiGet(path, { appUrl, profile, env, fetchFn = fetch } = {}) {
  const { origin, accessToken } = await resolveTarget({ appUrl, profile, env });
  const res = await fetchFn(`${origin}${path}`, {
    method: "GET",
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
  });
  if (!res.ok) {
    throw await httpError(res, accessToken);
  }
  return await res.json();
}

/**
 * Redact any token material from a string before it is surfaced to the user:
 * the exact access token, and any `Bearer <token>` pattern. Defense in depth —
 * the server should never echo the token, but if it did, the CLI must not print
 * it (the bin wrapper prints raw error messages).
 */
export function redactTokens(text, accessToken) {
  let out = String(text ?? "");
  if (accessToken && accessToken.length >= 8) {
    out = out.split(accessToken).join("[REDACTED]");
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, "Bearer [REDACTED]");
  return out;
}

/**
 * Build a token-redacted error from a non-2xx response. The HTTP `status` and
 * any server-supplied machine `code` are attached to the Error (additive — the
 * message-only callers ignore them) so a caller can branch on them (e.g. the
 * reconcile command distinguishing a 404 "surface not served" from a 409
 * "plan-digest-mismatch").
 */
async function httpError(res, accessToken) {
  let detail = "";
  let code = null;
  let listing;
  try {
    const body = await res.json();
    if (body?.error) detail = `: ${redactTokens(body.error, accessToken)}`;
    if (typeof body?.code === "string") code = body.code;
    // Where a refused submission is listed; the submit command checks each field.
    listing = { state: body?.state, since: body?.since, url: body?.url };
  } catch {
    // non-JSON body — ignore.
  }
  const err = new Error(`Request failed (${res.status} ${res.statusText})${detail}`);
  err.status = res.status;
  if (code) err.code = code;
  if (listing) err.listing = listing;
  return err;
}

/** `cinatra status` remote path — GET /api/cli/status. */
export async function fetchRemoteStatus(opts = {}) {
  return await cliApiGet("/api/cli/status", opts);
}

// ---------------------------------------------------------------------------
// Byte-body Class-A helpers — agent export (ZIP download) / import (ZIP upload)
// ---------------------------------------------------------------------------

/**
 * Resolve the request origin + headers for a Class-A call (the CLI remote-target security model).
 *
 * LOOPBACK origins (a local dev box) skip `resolveAccessToken` and send NO
 * Authorization header — the server's dev-admin loopback bypass authorizes
 * them, so `--app-url http://localhost:3000` is zero-login. NON-loopback
 * origins still require a cached token (https-only is enforced by
 * `appUrlToProfileKey`).
 *
 * @returns {Promise<{ origin: string, headers: Record<string,string>, accessToken: string|null }>}
 */
async function resolveRequestContext({ appUrl, profile, env } = {}) {
  // A loopback `--app-url` is the only zero-login remote path. When it is set,
  // skip the token entirely and let the server's dev-bypass authorize.
  if (appUrl && isLoopbackOrigin(appUrl)) {
    return { origin: appUrlToProfileKey(appUrl), headers: {}, accessToken: null };
  }
  const { origin, accessToken } = await resolveTarget({ appUrl, profile, env });
  return {
    origin,
    headers: { authorization: `Bearer ${accessToken}` },
    accessToken,
  };
}

/**
 * Authenticated GET returning the raw response body as a Uint8Array (for the
 * agent-export ZIP). Token-redacted errors; the bearer is never logged. Sends
 * no Authorization header on a loopback target (server dev-bypass authorizes).
 */
export async function cliApiGetBytes(path, { appUrl, profile, env, fetchFn = fetch } = {}) {
  const { origin, headers, accessToken } = await resolveRequestContext({
    appUrl,
    profile,
    env,
  });
  const res = await fetchFn(`${origin}${path}`, {
    method: "GET",
    headers: { ...headers, accept: "application/zip, application/json" },
  });
  if (!res.ok) {
    throw await httpError(res, accessToken);
  }
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Authenticated POST of a byte body (for the agent-import ZIP upload).
 * Token-redacted errors; bearer never logged. Returns parsed JSON. Sends no
 * Authorization header on a loopback target (server dev-bypass authorizes).
 */
export async function cliApiPostBytes(
  path,
  body,
  { appUrl, profile, env, contentType = "application/octet-stream", fetchFn = fetch } = {},
) {
  const { origin, headers, accessToken } = await resolveRequestContext({
    appUrl,
    profile,
    env,
  });
  const res = await fetchFn(`${origin}${path}`, {
    method: "POST",
    headers: { ...headers, "content-type": contentType, accept: "application/json" },
    body,
  });
  if (!res.ok) {
    throw await httpError(res, accessToken);
  }
  return await res.json();
}

/**
 * Authenticated JSON GET returning parsed JSON — the loopback-aware sibling of
 * `cliApiGet` (which always sends a Bearer). Sends NO Authorization header on a
 * loopback target (the server dev-bypass authorizes), so a local verify stack
 * is zero-login. Token-redacted errors carry `.status` / `.code`.
 */
export async function cliApiGetJson(path, { appUrl, profile, env, fetchFn = fetch } = {}) {
  const { origin, headers, accessToken } = await resolveRequestContext({
    appUrl,
    profile,
    env,
  });
  const res = await fetchFn(`${origin}${path}`, {
    method: "GET",
    headers: { ...headers, accept: "application/json" },
  });
  if (!res.ok) {
    throw await httpError(res, accessToken);
  }
  return await res.json();
}

/**
 * Authenticated JSON POST of a JSON-serializable body, returning parsed JSON.
 * Loopback-aware (no Authorization header on a loopback target). Token-redacted
 * errors carry `.status` / `.code`. The body is `JSON.stringify`-d with a
 * `content-type: application/json` header.
 */
export async function cliApiPostJson(path, jsonBody, { appUrl, profile, env, fetchFn = fetch } = {}) {
  const { origin, headers, accessToken } = await resolveRequestContext({
    appUrl,
    profile,
    env,
  });
  const res = await fetchFn(`${origin}${path}`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(jsonBody ?? {}),
  });
  if (!res.ok) {
    throw await httpError(res, accessToken);
  }
  return await res.json();
}

/**
 * Belt-and-suspenders guard (the CLI remote-target security model): refuse a destructive/mutating verb
 * against a NON-loopback target BEFORE any network call. The server keeps the
 * destructive surface gated on the operator security gate; this CLI
 * gate makes a remote-destructive call structurally impossible in the
 * published bin. Loopback targets are allowed (authorized via the dev-bypass).
 *
 * @param {string|undefined} appUrl the resolved `--app-url` (undefined = local)
 * @param {string} verb a human label for the refused operation
 * @throws when `appUrl` is set and is NOT a loopback origin
 */
export function assertDestructiveTargetAllowed(appUrl, verb) {
  if (!appUrl) return; // no remote target → local path, allowed
  if (isLoopbackOrigin(appUrl)) return; // loopback dev box, allowed via bypass
  throw new Error(
    `Refusing "${verb}" against a remote instance (${appUrl}): remote ` +
      "destructive operations are disabled by the operator security gate. " +
      "Run destructive commands locally (loopback) only.",
  );
}

export { REFRESH_SKEW_MS };
