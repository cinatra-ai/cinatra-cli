import { randomBytes, randomUUID, createHash } from "node:crypto";
import { closeSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import net from "node:net";
// `pg` is the one genuinely heavy native runtime dependency in the published
// tarball. It is NO LONGER imported at top level (the command-routing contract): importing this
// module from `bin/cinatra.mjs` runs for EVERY command, and a top-level
// `import pg` paid the native-load cost even for `--help` / `--version` /
// `login` / `create-extension`, which never touch the DB. It is now lazy-loaded
// behind the single `createClient` chokepoint via `getPgClientCtor()` below, so
// only a command that actually opens a DB connection pulls it.
import { resolveTeardownNames } from "./teardown-config.mjs";
// The bounded child waits (cinatra-cli#306): node built-ins only, so the static
// import keeps the lean startup.
import { boundFor, childResultRefused, childTimedOut, childTimeoutError, pauseSync, readChild, siteBound, spawnBounded } from "./child-bound.mjs";
// What `--version` answers beside the SemVer: the commit this build came from,
// whenever the installed package can prove one (cinatra-cli#271). Builtins-only
// file reads — it stays inside the lean-startup contract.
import { formatVersionLine, readBuildProvenance } from "./cli-provenance.mjs";
// The migration runner (`@cinatra-ai/migrations`) is NOT bundled into the
// published thin CLI — it is resolved at COMMAND ENTRY from the operator's
// cinatra checkout (see ./checkout-resolve.mjs). `loadMigrations(repoRoot)`
// returns `{ runCoreMigrations, runNamespacedMigrations, isFreshCoreSchema }`
// from the checkout's installed `@cinatra-ai/migrations`.
import { importFromCheckout } from "./checkout-resolve.mjs";
import { syncDevApps, readDevAppsConfig } from "./dev-apps.mjs";
import {
  collectSkewExemptSources,
  deriveKindFromName,
  syncCinatraDevExtensions,
} from "./cinatra-dev-extensions.mjs";
import {
  LOCAL_REGISTRY_URL,
  SETUP_EXIT_REGISTRY_SKEW,
  classifySetupExitCode,
  registrySkewVerdictLines,
  seedLocalRegistryExtensions,
} from "./seed-local-registry.mjs";
// cinatra-cli#270: the generated extension maps are a DECLARED install
// byproduct, and `--pinned-extensions` is the opt-in that avoids it — so the
// typed exit code for "they drifted and setup refused to rewrite them" lives
// with the declaration.
import {
  SETUP_EXIT_GENERATED_MAPS_DRIFT,
  claimGeneratedMapsDriftExitCode,
} from "./install-byproducts.mjs";
import { parseDevRefreshFlags, describeDockerDecision } from "./dev-refresh.mjs";
import { ensureDevTwentyCrm, readDevTwentyConnection, readTwentyMode } from "./dev-twenty.mjs";
import { ensureDevEmailSafety, resolveEmailRecipientOverride } from "./dev-email-safety.mjs";
import {
  createComposeNangoDbTransport,
  ensureNangoSecretKey,
} from "./nango-secret-key.mjs";
import { prodRuntimeGuidanceLines } from "./prod-runtime-guidance.mjs";
// Aliased so the many function-local `const { defaultInstanceRegistryPath, … } =
// await import(…)` destructurings elsewhere in this file keep their own names.
import {
  defaultInstanceRegistryPath as instanceRegistryDefaultPath,
  findInstanceByInstallDir as instanceRowByInstallDir,
  readInstanceRegistry as readInstanceRegistryFile,
  recordedWayflowChoice,
} from "./instance-registry.mjs";
// cinatra#2654: the WayFlow agent runtime is part of every install-owned local
// stack. The lifecycle command and the doctor assertion both address the
// install's RECORDED compose project through this module, never the checkout
// basename.
import {
  WAYFLOW_PROFILE,
  WAYFLOW_RUNTIME_EXTERNAL,
  WAYFLOW_RUNTIME_KEY,
  WAYFLOW_RUNTIME_OFF,
  WAYFLOW_ENV_FILE,
  normalizeWayflowRuntimeMode,
  resolveRecordedComposeContext,
} from "./wayflow-runtime.mjs";
// cinatra#2654 (round 5) — the isolated-compose wiring primitives `instance
// wayflow start` reuses to detect (never re-derive) whether the RECORDED
// generated compose already carries a bridge-token route. Import-light (node
// builtins only, no `index.mjs` graph — see the module's own header), so a
// static import here carries none of `install.mjs`'s startup cost.
import {
  ISOLATED_COMPOSE_FILENAME,
  WAYFLOW_SERVICE_NAME,
  WAYFLOW_TOKEN_KEY,
  composeEnvWiringGaps,
  parseIsolatedComposeDoc,
} from "./install-isolation.mjs";
// cinatra-cli#233 — agent AVAILABILITY. A runtime that answers `/.health` `ok`
// while mounting 0 agents is not agent-ready; the doctor compares the agent
// sources on disk against what the runtime actually serves.
import {
  WAYFLOW_CONTAINER_PORT,
  WAYFLOW_HEALTH_PATH,
  discoverAgentSources,
  endpointFromPublishedAddress,
  judgeAgentAvailability,
  probeAgentRoute,
} from "./wayflow-agent-mount.mjs";

import {
  EXECUTION_MODES,
  DEFAULT_EXECUTION_MODE,
  DEFAULT_L0_IMAGE_LOCAL_DEV,
  L0_DOCKERFILE_REL,
  L0_BUILD_CONTEXT_REL,
  L0_IMAGE_REPO,
  L0_IMAGE_ENV_KEY,
  ROLLOUT_ENV_KEY,
  EXECUTION_SETTINGS_METADATA_KEY,
  SECRET_EXECUTION_ENV_KEYS,
  PIN_RECORD_REL,
  SANDBOX_NETWORK_NAME,
  GATEWAY_CONTAINER_NAME,
  GATEWAY_ADMIN_PORT,
  GATEWAY_HEALTH_PATH,
  applyEnvUpsertsToBody,
  planImageAcquisition,
  planImagePrune,
  l0BuildArgs,
  l0PullArgs,
  l0DigestInspectArgs,
  l0RepoDigestsInspectArgs,
  l0ImageListArgs,
  l0RemoveArgs,
  parseInspectedDigest,
  parseRepoDigests,
  parseImageList,
  handshakeProbeRunArgs,
  evaluateHandshakeProbe,
  networkInternalInspectArgs,
  containerRunningArgs,
  workspaceVolumeLsArgs,
  readExecutionEnv,
  redactUrlCredentials,
  normalizeExecutionSettings,
  effectiveImageRef,
  parseExecutionModeFlags,
  normalizeExecutionMode,
  resolveExecutionModeForInstall,
  planExecutionEnv,
  classifyExecutionModeCheck,
  classifyBrokerReachability,
  classifyHandshakeStatus,
  classifyL0Image,
  classifyGatewayContainer,
  summarizeExecutionDoctor,
  planUpdateCoordination,
  checkProtocolCompatibility,
  prodExecutionUpdateGuidanceLines,
} from "./execution-mode.mjs";
import { applyCheckoutBootstrapDdl } from "./checkout-bootstrap-ddl.mjs";
import {
  CLI_INSTALL_SPEC,
  parseUpdateArgs,
  resolveUpdatePath,
  resolveInstanceMoveTarget,
} from "./update-target.mjs";
import {
  SEED_DB_NAME,
  cloneSlugFromBranch,
  cloneDbName,
  isProtectedDbName,
  defaultRegistryPath,
  readRegistry,
  requireUsableRegistry,
  writeRegistry,
  withRegistryLock,
  allocateSlot,
  markSlotReady,
  releaseSlot,
  getClone,
  listClones,
  canonicalizeWorktreePath,
  findCloneByWorktreePath,
  isWorktreePathStale,
} from "./clone-registry.mjs";
// Runtime helpers for clone pid lifecycle, log truncation, port-band guards,
// per-clone path layout, Tailscale-secret handling, and argv parsing.
import {
  CLONE_NEXTJS_PORT_LIMIT,
  CLONE_WAYFLOW_PORT_LIMIT,
  acquireRuntimeLock,
  assertCloneSlotPorts,
  cloneComposePath,
  cloneComposeProjectName,
  cloneLogPath,
  clonePidPath,
  cloneRuntimeDir,
  cloneTailscaleHostname,
  cloneTailscaleServePath,
  cloneTailscaleStateDir,
  ensureCloneRuntimeDir,
  findPositionalSlug,
  isInstanceProcessRunning,
  isPidAlive,
  isRuntimeLockHeld,
  processCommandLineMatches,
  redactTailscaleAuthkey,
  rejectTailscaleAuthkeyFlag,
  releaseRuntimeLock,
  scrubTailscaleAuthkey,
  truncateCloneLog,
  validateTailscaleAuthkey,
} from "./clone-runtime.mjs";
// cinatra-cli#260 — the per-instance agent runtime: the derivation behind
// `instance wayflow start|stop --instance <name>`. Pure (no spawn, no Docker,
// no registry read), so the names, the addresses and the argument lists this
// verb uses are pinned by unit tests rather than by a live container.
import {
  INSTANCE_RUNTIME_BRIDGE_TOKEN_KEY,
  INSTANCE_RUNTIME_CALLBACK_PROBE_TIMEOUT_MS,
  INSTANCE_RUNTIME_CONTEXT_ATTEST_KEY,
  INSTANCE_RUNTIME_SERVICE,
  INSTANCE_RUNTIME_STOP_TIMEOUT_SECONDS,
  callbackProbeFailureMessage,
  cloneRuntimeComposeDocument,
  composeInstanceRuntimeUpArgs,
  containerBelongsToInstance,
  containerNameIsChosen,
  dockerContainerProjectArgs,
  dockerImageInspectArgs,
  dockerRuntimeInspectArgs,
  dockerRuntimeRemoveArgs,
  dockerRuntimeStopArgs,
  foreignContainerMessage,
  imageRevisionLabelArgs,
  instanceRuntimeComposeDocument,
  instanceRuntimeRequested,
  missingNamedImageMessage,
  parseInstanceRuntimeFlags,
  instanceRuntimeTemplateVars,
  parseRuntimeContainerState,
  probeCallbackInsideContainer,
  recordedContainerName,
  resolveInstanceRuntimePlan,
} from "./instance-runtime.mjs";
// Pure URL-shape helper shared with the TS in-process MCP writer. The CLI
// carries a package-LOCAL byte-identical copy (`./mcp-public-base-url-shape.mjs`)
// instead of reaching across the package boundary into `../../mcp-server/src/`,
// so the publishable CLI core holds no cross-package source reach. The copy is
// kept byte-for-byte in sync with the mcp-server source-of-truth by the drift
// test `tests/mcp-url-shape-drift.test.mjs` (cinatra#255 Stage-1).
import { buildMcpPublicBaseUrlRow } from "./mcp-public-base-url-shape.mjs";
// Declarative command surface + pure first-match-wins matcher (cinatra#255
// Stage-1). The descriptors are the single source of truth for "what commands
// exist"; `runCli` dispatches through `matchDescriptor` onto the id-keyed
// HANDLERS map below (behavior-preserving migration of the old if-chain).
import {
  COMMAND_DESCRIPTORS,
  matchDescriptor,
  hasHelpFlag,
} from "./command-table.mjs";
// Manifest-driven dev-CLI module discovery (local leaf module — static import
// is extension-empty safe; the actual extension reach stays a lazy import()).
import { loadDevCliModule } from "./dev-cli-modules.mjs";
// cinatra-cli#176 — post-sidecar atomicity guard for `instance tunnel start`. Pure
// leaf (no I/O, no builtins); the teardown itself is injected at the call site.
import { runPostSidecarProvisioning } from "./dev-tunnel-cleanup.mjs";
// Tailscale OAuth-client (Design C) auth-key minting via the Nango Proxy. Local
// leaf module (no `@cinatra-ai/*` reach — same minimal-dep doctrine as the
// API-key read path); the worker receives only the minted auth-key, never the
// OAuth client secret or the 1h access token. cinatra-ai/tailscale-connector#23.
import {
  mintTailscaleAuthKeyViaNangoProxy,
  TailscaleProxyMintError,
  TAILSCALE_OAUTH_PROVIDER_CONFIG_KEY,
} from "./tailscale-nango.mjs";
// Tailscale connector source lives in the gitignored `extensions/cinatra-ai/`
// clone-back target, ABSENT on a fresh checkout until `cinatra instance setup dev`
// populates it. `mintTailscaleAuthKey`, `TailscaleApiError`, and
// `deriveDevTailscaleHostname` are consumed ONLY by the post-config
// provisioning handlers (`runCloneStart`, `runDevTunnel`,
// `autoMintTailscaleAuthKeyFromNango`, `resolveCloneTailscaleHostname`) — never
// during `setup dev|branch|clone`. They are loaded lazily via `await import()`
// inside those handlers so the CLI module resolves on a fresh, extension-empty
// checkout.
// Pure write-vs-skip and hostname-collision decision boundary. Imported by
// runCloneStart so the optimistic
// publicBaseUrl write is decoupled from the racing /api/mcp/health probe
// and a MagicDNS collision fails loud. This LOCAL module is safe to import
// statically: its connector reach is now a dynamic import (see
// tailscale-provision.mjs), so it resolves with the extension absent.
import {
  shouldWritePublicBaseUrl,
  TailscaleProvisionError,
  verifyRegisteredHostnameMatchesPrediction,
} from "./tailscale-provision.mjs";
// Dev-tunnel identity → runtime-state keying (cinatra#2172). Pure module: the
// classifier arrives as an already-loaded helper module, so this import stays
// safe on an extension-empty checkout.
import {
  assertDevTunnelRuntimeDirOwnership,
  classifyDevTunnelIdentityFromModule,
  DEV_MAIN_SLUG,
  devTunnelRuntimeSlug,
  claimDevTunnelRuntimeDir,
} from "./dev-tunnel-identity.mjs";
// cinatra-cli#261 — the per-instance start/stop/restart derivation: the
// selector, one instance's runtime paths, names and ports, the record of what a
// running instance holds, and the refusal when another one already holds it.
// Pure leaf (node builtins + the slug/path helpers), safe to import statically.
import {
  DEFAULT_INSTANCE_SLUG,
  assertInstanceStartFree,
  clearInstanceRecord,
  listInstanceRecords,
  parseInstanceStartFlags,
  resolveInstanceStartPlan,
  writeInstanceRecord,
} from "./instance-start.mjs";
// cinatra-cli#246 — the verification exposure mode. Pure leaf (builtins only):
// the path-scoped mapping builder, this mode's own runtime paths, the loopback
// access-logging proxy, and the built-in check's assertion logic. Safe to
// import statically on an extension-empty checkout.
import {
  VERIFICATION_EXPOSURE_APP_UNAUTHENTICATED_STATUS,
  VERIFICATION_EXPOSURE_HEALTH_PATH,
  VERIFICATION_EXPOSURE_MAPPED_PATH,
  VERIFICATION_EXPOSURE_MARKER_HEADER,
  VERIFICATION_EXPOSURE_PROXY_PORT_DEFAULT,
  VERIFICATION_EXPOSURE_PROXY_REFUSED_STATUS,
  VERIFICATION_EXPOSURE_UNMAPPED_STATUS,
  acquireVerificationExposureLock,
  buildVerificationProbePlan,
  decideVerificationExposureProxyPort,
  describeVerificationExposureDownOutcome,
  evaluateVerificationExposureCheck,
  listVerificationExposureArtifacts,
  readAccessLogWithDiagnostics,
  verificationExposureAccessLogPath,
  verificationExposureComposePath,
  verificationExposureComposeProjectName,
  verificationExposureLockPath,
  verificationExposureProxyStatePath,
  verificationExposureRuntimeDir,
  verificationExposureServePath,
  verificationExposureTailscaleHostname,
  writeScopedTailscaleServeConfig,
} from "./verification-exposure.mjs";
// Auto-declaration of the reserved main identity for a canonical install. Pure
// decision module (no filesystem, no extensions tree) — see the module header
// for the five gates and why each one keeps the fail-closed protection intact.
import {
  DEV_MAIN_DECLARATION_VAR,
  planDevMainDeclaration,
} from "./dev-main-declaration.mjs";
// Registry-user reconcile for `instance reset --purge-app-data` (cinatra-cli#208).
// Builtins-only module — safe on an extension-empty checkout.
import {
  collectAppOwnedRegistryNamespaces,
  createComposeRegistryTransport,
  INSTANCE_IDENTITY_METADATA_KEY,
  parseMetadataRow,
  PENDING_PROVISION_METADATA_KEY,
  purgeLocalRegistryUsers,
} from "./purge-registry-users.mjs";

const AUTH_TABLES = [
  "user",
  "session",
  "account",
  "verification",
  "organization",
  "member",
  "invitation",
  "jwks",
  "oauthClient",
  "oauthAccessToken",
  "oauthRefreshToken",
  "oauthConsent",
  // Better Auth organization teams (enabled via teams: { enabled: true })
  "team",
  "teamMember",
];

const STORE_TABLES = [
  "metadata",
  "startups",
  "startup_overrides",
  "campaign_types",
  "campaigns",
  "drafts",
  "agent_campaign_overrides",
  "skill_packages",
  "skills",
  "notifications",
  "record_activities",
  "chat_threads",
  // Agent builder tables
  "agent_templates",
  "agent_versions",
  "agent_runs",
  "agent_run_messages",
  "agent_registry_entries",
  "agent_share_bindings",
  "agent_forks",
  "agent_template_versions",
  "planned_actions",
  "review_tasks",
  "audit_events",
  // Metrics
  "usage_events",
  "model_pricing",
  "legacy_costs",
  "external_mcp_servers",
  // OTel traces
  "traces",
  // Generic typed object store
  "objects",
];

// Operational tables in the `cinatra` schema that should NOT carry data from
// the source into a branch / clone — per-run state, audit trail, telemetry,
// chat history. Used by `runSetupBranch` (row-by-row seed skip) and
// `runRefreshSeed` (TRUNCATE in the seed DB). Extracted to module scope in
// module scope so both seed paths share one list.
const SEED_SKIP_TABLES = new Set([
  "agent_runs",          // per-run state
  "agent_run_messages",  // per-run state
  "audit_events",        // should be fresh per branch / clone
  "notifications",       // user-specific, fresh per branch / clone
  "traces",              // OTel traces, fresh per branch / clone
  "chat_threads",        // chat history, fresh per branch / clone
  "record_activities",   // activity log, fresh per branch / clone
  "planned_actions",     // obsolete agent workflow table, skipped if present
  "review_tasks",        // obsolete agent-review table, skipped if present
  "usage_events",        // metrics telemetry, fresh per branch / clone
]);

// Volatile Better Auth tables in the `public` schema that MUST be truncated in
// `cinatra_seed`. Browser session cookies are port-blind, so a
// copied `public.session` row would let a main-app cookie authenticate against
// a clone running on a different port. Mixed-case identifiers — every SQL site
// that names these MUST use `quoteIdentifier`. The identity tables
// (user / account / organization / member / team / teamMember / jwks /
// oauthClient) are intentionally kept so the operator can sign into a clone
// with the same credentials.
const SEED_AUTH_SCRUB_TABLES = [
  "session",
  "verification",
  "oauthAccessToken",
  "oauthRefreshToken",
  "oauthConsent",
];

// Rich (non-key-value) tables in the cinatra schema. These have their own
// column definitions and cannot be created by the placeholder `(id, payload)`
// shape ensureStoreSchema uses for STORE_TABLES. ensureRichSchemas creates
// them and adds any columns that have been introduced since this DB was first
// initialized — kept idempotent with `IF NOT EXISTS` so it's safe to re-run.
//
// Each entry mirrors the Drizzle definition in the package that owns the
// table (e.g. packages/objects/src/schema.ts). When a column is added there,
// add it here too.
const RICH_TABLES = [
  {
    name: "dynamic_object_types",
    create: `(
      type text primary key,
      display_name text not null,
      inferred_category text not null,
      slug text,
      json_schema jsonb,
      source text,
      confidence text,
      status text not null default 'proposed',
      created_at timestamptz not null default now(),
      created_by text,
      promoted_to_type text,
      origin_context jsonb,
      identity_key text
    )`,
    columns: {
      slug: "text",
      json_schema: "jsonb",
      source: "text",
      confidence: "text",
      status: "text not null default 'proposed'",
      created_at: "timestamptz not null default now()",
      created_by: "text",
      promoted_to_type: "text",
      origin_context: "jsonb",
      identity_key: "text",
    },
  },
  {
    name: "object_sync_adapter_configs",
    create: `(
      id text primary key,
      object_type text not null,
      adapter_id text not null,
      config jsonb not null,
      is_active boolean not null default true,
      created_by text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`,
    columns: {
      is_active: "boolean not null default true",
      created_by: "text",
      created_at: "timestamptz not null default now()",
      updated_at: "timestamptz not null default now()",
    },
    indexes: [
      {
        name: "object_sync_adapter_configs_type_adapter_unique",
        sql: "(object_type, adapter_id)",
      },
    ],
  },
];

const SELF_MCP_CLIENT_ID = "cinatra-app-mcp-client";
const SELF_MCP_CLIENT_NAME = "Cinatra App MCP Client";
const SELF_MCP_CLIENT_SCOPES = ["openid", "profile", "email", "offline_access", "mcp:connect"];
const SELF_MCP_CLIENT_SCOPE = SELF_MCP_CLIENT_SCOPES.join(" ");
const MCP_SETTINGS_KEY = "connector_config:mcp_server";
const NANGO_SETTINGS_KEY = "connector_config:nango";

// Source-instance `cinatra.metadata` rows that MUST be scrubbed from
// `cinatra_seed` (and from any clone created off it) because their value is
// bound to the SOURCE instance and is NOT valid in a clone.
//
// `cinatra.metadata` is intentionally NOT in SEED_SKIP_TABLES — operator
// connector config carries forward by design (see the deliberate
// publicBaseUrl-only clear at clone-create) — so the scrub is a NARROW,
// per-key allowlist, NEVER a broad `connector_config:*` delete (that would
// wipe config the CLI intentionally carries forward).
//
// `instance_identity`: the per-instance attach secret, encrypted under the
// source instance's key. A clone gets its own key, so the inherited ciphertext
// is undecryptable in the clone — the app re-mints a fresh identity on first
// boot when the row is absent. Deleting it forces that re-mint instead of a
// permanent boot-time decrypt failure. (This key is a defensive no-op against
// the cinatra tree grounded here — the marketplace-attach / instance_identity
// feature is not present in it — but is the correct, harmless scrub for the
// general source-key carry-forward gap and for the feature once it lands.)
const SEED_METADATA_SCRUB = [{ schema: "cinatra", key: "instance_identity" }];

/**
 * Pure helper: the narrow allowlist of `cinatra.metadata` rows scrubbed from
 * the seed (and re-scrubbed at clone-create for old already-built seeds).
 * Returned as a fresh array of `{ schema, key }` so callers cannot mutate the
 * module constant. Tested directly: `instance_identity` IS in the list;
 * intentionally-carried connector config (e.g. `connector_config:nango`) is
 * NOT — a guard against over-deletion.
 *
 * @returns {Array<{ schema: string, key: string }>}
 */
function seedMetadataScrubKeys() {
  return SEED_METADATA_SCRUB.map((row) => ({ ...row }));
}

/**
 * DELETE the scrub-allowlist `cinatra.metadata` rows from a connected client,
 * parameterized. Idempotent (a missing row is a no-op). Used by both
 * `refresh-seed` (canonical scrub) and clone-create (idempotent guard for
 * seeds built before this scrub existed). Returns the keys actually requested
 * for scrubbing (for summary output); a DELETE of an absent row is harmless.
 *
 * @param {{ query: (sql: string, params?: unknown[]) => Promise<unknown> }} client
 * @returns {Promise<string[]>} the metadata keys scrubbed
 */
async function scrubSeedMetadata(client) {
  const scrubbed = [];
  for (const { schema, key } of seedMetadataScrubKeys()) {
    await client.query(
      `DELETE FROM ${quoteIdentifier(schema)}.metadata WHERE key = $1`,
      [key],
    );
    scrubbed.push(key);
  }
  return scrubbed;
}
const APP_RUNTIME_MODE_ENV_KEYS = ["CINATRA_RUNTIME_MODE", "APP_RUNTIME_MODE"];
const DEFAULT_DATA_DIRECTORY = "data";
const DEFAULT_BACKUP_DIRECTORY = path.join(DEFAULT_DATA_DIRECTORY, "backups");
const DEFAULT_DOWNLOADS_DIRECTORY = path.join(DEFAULT_DATA_DIRECTORY, "downloads");
const DEFAULT_BACKUP_EXTENSION = ".tar.gz";
const DEFAULT_POSTGRES_CLIENT_IMAGE = "postgres:17-alpine";
const DEFAULT_LOCAL_NANGO_DB_URL = "postgresql://nango:nango@127.0.0.1:5435/nango";

function printHelp() {
  console.log(`Cinatra setup CLI

Usage:
  cinatra install [dev|prod|demo] [--dir <path>] [--ref <main|tag|sha>]
                  [--mode dev|prod|demo] [--repo-url <url>] [--yes] [--force] [--reset-env]
                  [--skip-dev-apps] [--no-infra] [--no-install] [--no-setup] [--no-wayflow]
                  [--no-twenty] [--email-recipient-override <address>]
                  [--pinned-extensions] [--frozen-lockfile] [--no-fetch]
                  [--on-conflict fail|prompt|isolated|stop-existing|attach|external|co-use]
                  [--infra new|external|share] [--instance <slug>] [--app-port <n>]
                  [--port-offset auto|<n>] [--db-url <url>] [--redis-url <url>]
                  [--db-name <name>] [--db-template <name>] [--bullmq-queue <name>]
                  [--nango-url <url>] [--graphiti-url <url>] [--teardown-existing]
                  [--allow-shared-graphiti] [--external-db-disposable] [--resume]
                  [--dry-run] [--status] [--list-instances]
                  [--down [--instance <slug>|--dir <path>] [--teardown-existing] --yes]
  cinatra update [--ref <ref>] [--force] [--docker=auto|always|--no-docker]
  cinatra upgrade [--ref <ref>] [--force] [--docker=auto|always|--no-docker]
  cinatra login --app-url <https://instance> [--profile <name>] [--default]
  cinatra status [--app-url <url>|--profile <name>]
  cinatra logs [--app | --service <name>] [--instance <name>] [--follow|-f]
  cinatra skills reset-repo --yes [--app-url <url>]
  cinatra extensions purge <packageName> --confirm <packageName> --digest <d>
                          [--reason <r>] [--app-url <url>] --yes
  cinatra extensions submit <tarball.tgz> [--description "<text>"]
                          [--app-url <url>|--profile <name>] [--json]
  cinatra extensions reconcile [--plan|--apply] (--app-url <url>|--profile <name>)
                          [--json] [--plan-digest <digest>]
  cinatra extensions list [--json]
  cinatra create-extension <kind> [name] [--scope <scope>] [--display-name <name>]
                           [--description <text>] [--dir <path>] [--force] [--yes]
  cinatra extensions acquire-prod
  cinatra extensions verify-prod [--json]
  cinatra mcp llm-access setup
  cinatra mcp llm-access refresh
  cinatra mcp llm-access verify
  cinatra doctor [--strict] [--fix]
  cinatra agent export <id-or-name> [--file <output.zip>]
  cinatra agent import <file.zip> [--name <override-name>]
  cinatra agents install [<name>[@<range>]] [options]
  cinatra agents list [--lockfile <path>] [--json]
  cinatra agents uninstall <name> [--lockfile <path>] [--keep-db|--keep-lockfile]

  Local host/monorepo bootstrap commands live under \`cinatra instance …\`
  (db migrate, clone/worktree, branch setup/teardown, refresh/tunnel/start,
  backups, reset). Run \`cinatra instance --help\` for the full list.

Commands:
  install           The SINGLE idempotent "make this instance exist / make it
                    healthy" command (cinatra-cli#62) — bootstrap FROM ZERO and
                    re-runnable RECONCILE in one entrypoint. It is the only
                    command that runs before any checkout exists (npx cinatra
                    install) AND the documented way to re-provision an existing
                    one. Checks requirements FIRST (Node 24+, git, pnpm via
                    Corepack, Docker + Compose), then clones the cinatra repo at
                    --ref (default main; the resolved commit SHA is recorded),
                    clones ONLY the repos declared in cinatra.devExtensions
                    (never an org-wide enumeration), creates .env.local, brings
                    up the docker infra, runs pnpm install, and runs the in-repo
                    setup/reconcile phase inside the target. Idempotent:
                    re-running on an existing checkout SKIPS the fresh clone
                    (updates in place) and just re-runs the setup/reconcile
                    phase; a dirty checkout is refused unless --force (stashes).
                    --dir <path>      Install location (default: ./cinatra; prompts on a TTY).
                    --ref <ref>       Branch, tag, or commit to install (default: main).
                    [dev|prod|demo|preview]
                                      Install mode as a POSITIONAL — \`cinatra
                                      install demo\` is equivalent to \`--mode demo\`
                                      (pass it ONE way; conflicting forms like
                                      \`install demo --mode prod\` are refused, as is
                                      any unknown trailing argument).
                    --mode dev|prod|demo|preview
                                      Install mode (default: dev). "demo" is a
                                      strict superset of dev: the same dev base
                                      plus the bundled apps (WordPress/Drupal/
                                      Twenty/Plane) with sample data, pre-connected
                                      (needs a checkout shipping the demo overlay).
                                      "preview" is NOT a runtime mode — it is a
                                      COMPOSITION (cinatra-cli#188): the normal dev
                                      provisioning, then this instance's config wired
                                      into \`cinatra instance preview create\` (build +
                                      boot a local non-production image at the resolved
                                      SHA, health-gated on /api/health). The checkout
                                      stays CINATRA_RUNTIME_MODE=development —
                                      production semantics live only inside the
                                      container — and the created preview is managed by
                                      \`instance preview refresh|start|stop|status|list\`, not by
                                      re-running install (a rerun reconciles the
                                      checkout, reports the existing preview, and points
                                      ref drift at \`refresh\`).
                    --repo-url <url>  Override the cinatra repo remote (HTTPS-token or SSH).
                    --yes             Accept defaults / confirmations (non-interactive / CI).
                    --force           Update a DIRTY checkout (stash first); clone into a non-empty dir.
                    --reset-env       Regenerate .env.local (fresh BETTER_AUTH_SECRET).
                    --skip-dev-apps   Do not clone the WordPress/Drupal dev apps (passed to setup).
                    --no-infra        Do not start docker infra (point at external Postgres/Redis/Nango).
                    --no-install      Clone + env only; skip pnpm install and setup.
                    --no-setup        Clone + install only; skip running setup.
                    --no-wayflow      Do not start the WayFlow agent runtime. An install that
                                      owns a local stack starts it by default, so agents work
                                      out of the box; pass this for a deliberately lean install
                                      (agent runs then fail until you start it by hand).
                    --no-twenty       Do not bring up the Twenty CRM. A dev or preview install
                                      otherwise starts one Twenty CRM shared by every instance
                                      on this machine (http://localhost:3300), seeds two example
                                      contact views in it, and the product connects it at the
                                      first development start. \`--mode demo\` leaves the CRM
                                      to its demo overlay.
                    --email-recipient-override <address>
                                      The address the email safety switch sends every outgoing
                                      email to. A dev, demo or preview install turns that switch
                                      on right after its setup phase (the page
                                      /configuration/development, tab Email), with this address,
                                      else CINATRA_EMAIL_RECIPIENT_OVERRIDE, else
                                      nobody@example.invalid, which no mail system delivers to.
                                      A setting already stored is kept as it is. It prints where
                                      the address came from, never the address. A dev or demo
                                      co-use install does the same after its own setup. Refused
                                      on a prod install, which writes no such setting.
                    For an UNATTENDED install — a CI job or an automated verification runner
                    that creates many instances in a checkout already parked at an exact
                    commit and has to hand it back byte-for-byte clean. All three are off by
                    default; without them the install is unchanged.
                    --pinned-extensions  Sync the dev extension fleet at the checkout's OWN
                                      committed lock shas instead of the repos' tips, in this
                                      install AND in the setup phase it runs. Fail-closed: an
                                      entry that cannot be pinned stops the install. Dev-like
                                      modes only (a prod install acquires its extensions
                                      pinned + integrity-verified already). Under --mode
                                      preview it pins the CHECKOUT's fleet; what the preview
                                      IMAGE acquires is --fleet's business. With the fleet at
                                      that lock the generated extension maps
                                      (src/lib/generated/) cannot legitimately move, so setup
                                      CHECKS them instead of rewriting them: it names the
                                      files that differ and exits 22 — the code the install
                                      exits with too — leaving every tracked file as it
                                      found it.
                    --frozen-lockfile Run EVERY dependency install of the run — this one (a
                                      prod install does two, around the extension
                                      acquisition) and the setup phase's workspace re-link —
                                      as \`pnpm install --frozen-lockfile\`, so a lockfile that
                                      does not match the manifests is a clear refusal instead
                                      of a rewritten tracked file.
                    --no-fetch        Move an EXISTING checkout to --ref without fetching it
                                      from origin; needs an explicit --ref. Refuses, naming
                                      the ref, when that ref is not already resolvable in the
                                      checkout, and refuses when there is no checkout to move
                                      (cloning one IS that fetch). For a checkout already
                                      parked at the commit you want. It suppresses that one
                                      fetch only — companion extension repos and dependencies
                                      are still fetched.
                    When an EXISTING instance already holds the ports, install
                    offers + executes an isolation option (prompts on a TTY):
                    --on-conflict=isolated  Second FULL stack on remapped ports + own app port.
                    --on-conflict=stop-existing  Stop the existing stack, then install on defaults.
                    --on-conflict=attach    Converge on the existing checkout (no second stack).
                    --on-conflict=co-use    Share the running instance's services (separate DB +
                     (--infra=share)        queue; no second stack). Enabled only when the app
                                            isolates login cookies per instance (else it refuses
                                            with the app change needed, pointing at isolated).
                    --infra=external        Point at external Postgres/Redis/Nango (--db-url/
                                            --redis-url/--nango-url/--graphiti-url); no local infra.
                                            Add --db-name AND --db-template to have the instance's
                                            database created from that template, on the server this
                                            install points at, before setup + migrations run.
                    --external-db-disposable Acknowledge that the external database setup +
                                            migrations are pointed at is disposable: the --db-url
                                            one, or the SUPABASE_DB_URL your own environment names
                                            (.env.local, or an exported value, which wins)
                                            (REQUIRED non-interactively; a bare --yes won't arm it).
                    --allow-shared-graphiti With co-use: accept sharing the donor's Graphiti/Neo4j
                                            (org-scoped, not per-instance).
                    --db-name <name>        Create the instance's database under THIS name instead of the
                                            derived one (selects co-use; with --infra=external it names
                                            the database to create there, and needs --db-template).
                                            Lowercase letters, digits and underscores, starting with a
                                            letter, at most 63 bytes; not a reserved name, not one the
                                            CLI creates and drops itself
                                            (cinatra_clone_…/cinatra_inst_…/cinatra_seed…), not the
                                            donor's own database and not the template.
                    --db-template <name>    Create that database FROM this template database instead of
                                            the built-in seed (selects co-use; required beside --db-name
                                            with --infra=external, which has no built-in seed to copy).
                                            It must exist and be marked: ALTER DATABASE … WITH
                                            IS_TEMPLATE true ALLOW_CONNECTIONS false. Checked before
                                            anything is created; an existing database is reused and the
                                            template not used.
                    --bullmq-queue <name>   The instance's job-queue name on the shared Redis (selects
                                            co-use; default: derived from the instance name).
                    --instance <slug>       Name the instance (default: the install-dir basename).
                    --app-port <n>          App port for an isolated instance.
                    --port-offset auto|<n>  Host-port shift for an isolated instance's infra band.
                    --teardown-existing     With stop-existing: also delete the old data volumes (typed confirm).
                    --resume                Reconcile an interrupted (provisioning) install.
                    --dry-run               Show the plan; make no changes.
                    --status                Read-only: this checkout's instance state (registry/live = truth).
                    --list-instances        Read-only: list all recorded instances.
                    --down                  Tear down a recorded instance (--instance <slug>, else --dir,
                                            else this checkout) and RELEASE its port reservations —
                                            the app port and the whole remapped infra band — in one
                                            atomic registry write. Requires --yes non-interactively.
                                            Add --teardown-existing to also delete its data volumes
                                            (typed confirm). Reclaims a STALE row whose checkout is
                                            already gone, refusing while its containers still run
                                            (--force overrides). A failed \`down\` releases NOTHING.
  update            Two-choice update. In a terminal, pick: (1) Update the CLI
  (alias: upgrade)  [default] — \`npm install -g @cinatra-ai/cinatra@latest\`; or
                    (2) Update a Cinatra instance — move THIS checkout forward by
                    type (dev → latest \`origin/main\`; prod → latest \`v*\` release)
                    then run the \`instance refresh\` reconcile (deps + dev DB).
                    Non-interactively (piped/CI) it NEVER prompts: defaults to the
                    instance update (script back-compat) unless --cli. Refuses a
                    dirty/divergent tree unless --force (which stashes /
                    hard-resets, like install).
                    --cli             Update the CLI itself (npm install -g …); then re-run cinatra.
                    --instance        Update the instance (move checkout + reconcile); bypasses the prompt.
                    --ref <ref>       (instance) move to a specific branch/tag/sha instead of the default.
                    --force           (instance) stash a dirty tree / hard-reset a divergent branch first.
                    --docker=auto     (instance) start the bundled docker stack only when owned (default).
                    --docker=always   (instance) force docker compose up -d during the reconcile.
                    --no-docker       (instance) skip the docker step of the reconcile.
                    --dry-run         Describe the chosen action; make no changes.
  skills reset-repo Force-push the entire local skills store to the connected
                    GitHub skills repository (dev mode only). Replaces all repo
                    content with what is currently in data/skills/.
                    --yes             Required — confirms the destructive operation.
                    --app-url <url>   App base URL (default: http://localhost:3000).
  extensions purge  Fully remove an extension EVERYWHERE: every Verdaccio
                    version + DB rows + on-disk dir + WayFlow reload (dev mode
                    only; loopback). Quarantines tarballs+metadata to
                    data/extension-quarantine/ first. Refuses if active
                    dependents reference it. Plan it first via the
                    extensions_purge MCP tool to obtain --digest.
                    <packageName>     Scoped pkg, e.g. @cinatra-ai/foo-agent.
                    --confirm <pkg>   Required — must equal <packageName>.
                    --digest <d>      Required — from the extensions_purge dry-run; must match.
                    --reason <r>      Optional audit reason.
                    --yes             Required — confirms the destructive op.
                    --app-url <url>   App base URL (default: http://localhost:3000).

  extensions submit Submit a built extension tarball to the Cinatra Marketplace
                    for review. Reads the tarball's package.json to derive
                    namespace + extension name + version; computes sha256 +
                    size; base64-encodes; calls extension_submit_for_review
                    on the marketplace. With a marketplace token in the
                    shell env (CINATRA_MARKETPLACE_VENDOR_TOKEN or
                    MARKETPLACE_INSTANCE_TOKEN) it submits directly; without
                    one, --app-url or --profile submits through that instance
                    with its stored login. Submit the extensions it needs first:
                    each one must be published or waiting for approval, and
                    a person approves the needed ones first.
                    Prints version, status, date and link; the reason of a
                    rejection stands on the marketplace. Exit code: 0 received,
                    3 the answer states that it was rejected, 4 nothing
                    arrived at the marketplace, 1 anything else, also a
                    refusal that states no status.
                    <tarball.tgz>     Path to the built .tgz.
                    --description     Optional short description recorded on
                                      the submission row.
                    --app-url <url>   Instance to submit through (or --profile).
                    --profile <name>  Named saved login profile.

  extensions reconcile
                    Plan (default; dry-run) or apply the NON-REQUIRED extension
                    updates the instance's auto-update loop would perform —
                    driven from the same read model + fail-closed gates. A thin
                    authenticated client of the instance's server-side plan/apply
                    surface; it never re-derives the gates locally.
                    --plan            [default] Dry run; print candidates +
                                      per-skip reasons. Read-only; changes nothing.
                    --apply           Execute the planned set (re-planned + fresh
                                      recheck server-side; per-candidate isolated).
                    --app-url <url>   Target instance base URL (or --profile).
                    --profile <name>  Named saved login profile.
                    --plan-digest <d> (--apply) Pin the exact set (CAS); refuse
                                      on drift. Omit to always re-plan.
                    --json            Emit the raw structured result.

  extensions list   List the extensions installed under the extensions/ tree
                    (the layout acquire-prod materializes and dev clones into):
                    name, derived kind, and version. Read-only; no DB/registry.
                    --json            Emit the installed set as JSON.

  create-extension  Scaffold a new Cinatra extension package on disk, ready to
                    author + publish. One of four kinds: agent, connector,
                    artifact, skill. Zero-dependency, offline; the
                    generated repo pins @cinatra-ai/sdk-extensions as an
                    OPTIONAL peer (never installed by this command).
                    <kind>            agent | connector | artifact | skill.
                    [name]            Extension name; the \`-<kind>\` (or \`-skills\`)
                                      suffix is appended if absent. Prompted on a TTY.
                    --scope <scope>   npm scope (default: cinatra-ai; agents, artifacts
                                      and connectors may use any scope, skills a
                                      vendored scope).
                    --display-name    Human display name (README H1).
                    --description     One-line description.
                    --dir <path>      Parent dir to scaffold into (default: cwd).
                    --force           Scaffold into a non-empty directory.
                    --yes, -y         Accept defaults, never prompt.

  extensions acquire-prod
                    Download the production required-extension set into
                    extensions/ from the committed
                    cinatra-required-extensions.lock.json: codeload tarballs
                    pinned to commit SHAs, hardened extraction, tree-hash +
                    package.json verification. No git/gh binary needed.
                    Idempotent; fails loud on any integrity mismatch. Run the
                    workspace \`pnpm install\` afterwards to link the packages —
                    the command prints the exact invocation for this host (the
                    Dockerfile and scripts/setup.sh prod flow do this).

  extensions verify-prod
                    READ-ONLY assertion that the prod required-extension state is
                    COHERENT across all five authorities: the on-disk set
                    (extensions/), the baked seed (cinatra.extensions), the lock
                    (cinatra-required-extensions.lock.json), what the running
                    instance's loader actually registered/activated (the live
                    installed_extension rows), and what WayFlow can see (the
                    materialized agent-OAS trees under the agent runtime mount).
                    Fails NON-mutatingly with a distinct diagnostic per mismatch
                    class (missing-on-disk / extra-seed-owned-dir / lock-mismatch
                    / loader-missing / wayflow-missing); exits non-zero on any
                    mismatch, zero when fully coherent. Never writes/downloads/
                    removes anything. --json for machine output.

  status            Show current setup state (auth tables, user count, MCP config).

  logs              Surface the dev-main app log and/or the bundled docker compose
                    container logs (Postgres/Redis/Nango/…) without hunting for
                    files by hand. Read-only — starts/stops nothing. With NO flag,
                    prints the app log then ALL container logs. Resolves the
                    checkout via the same root as \`instance start\`.
                    --app             Only the app log
                                      (~/.cinatra/clones/dev-main/nextjs.log,
                                      written by \`cinatra instance start\`).
                    --instance <name> Read THAT instance's app log instead of the
                                      single instance's (the same name
                                      \`instance start --instance\` was given).
                    --service <name>  Only that compose service's container log.
                    --follow, -f      Stream live instead of a snapshot. With --app
                                      it \`tail -f\`s the app log; with --service it
                                      follows that container; with neither it prints
                                      the app-log snapshot then follows ALL
                                      containers (docker compose multiplexes them).

  mcp llm-access setup     Provision OAuth clients for OpenAI, Anthropic, and Gemini
                            with restricted MCP permissions (dev only).
  mcp llm-access refresh   Rotate all LLM provider client secrets.
  mcp llm-access verify    Alias for \`cinatra doctor\` (below).

  doctor            READ-ONLY content-editor write-path self-check (the "done"
                    gate). Asserts PASS/FAIL/SKIP, per assertion: LLM MCP access
                    (creds AND public URL, one AND), a token-mint smoke, local +
                    public /api/mcp tools/list (at least one tool, and every
                    local tool on the public list), WordPress + Drupal
                    container/plugin readiness, and dev-app clone presence.
                    Mutates nothing; never prints a token/secret. A check that
                    cannot prove itself because a dependency is down (app, CMS
                    container, public URL) is SKIPPED, never passed — re-run
                    after \`pnpm dev\` is up. This is the authoritative post-boot
                    gate. It also runs (non-fatal) at the tail of the
                    in-repo provisioning phase (\`cinatra install --mode dev\`).
                    --strict          Exit non-zero on any SKIP (default: only FAIL).
                    --fix             Opt-in: before reporting, run SAFE idempotent
                                      remediations for the common FAILs (set the public
                                      MCP URL via \`instance tunnel start\`; re-run the dev
                                      provisioning/reconcile phase), then re-check. Dev-only;
                                      CMS/clone checks are not auto-fixed. The post-fix
                                      report still gates the exit code.

  agent export <id-or-name>
                    Export an agent template to a portable ZIP archive.
                    Accepts a template ID (UUID) or the exact agent name.
                    --file <path>     Output filename (default: data/downloads/cinatra-agent-<slug>-<date>.zip).

  agent import <file.zip>
                    Import an agent template from a ZIP archive created by "agent export".
                    The agent is created in 'draft' status with a new ID.
                    --name <name>     Override the agent name on import.

  agents install [<name>[@<range>]] [options]
                    Resolve and install an agent package tree from Verdaccio.
                    Writes ./cinatra-agents.lock; per-package install delegates
                    to the shared installAgentFromPackage helper (no local fs
                    extraction, no global npm required).
                    --manifest <path>       Read root from a manifest file.
                    --lockfile <path>       Lockfile path (default ./cinatra-agents.lock).
                    --lockfile-only         Write lockfile, skip install side-effects.
                    --dry-run               Print resolved tree; write nothing.
                    --registry-url <url>    Verdaccio registry URL override.
                    --registry-token <tok>  Verdaccio token override.

  agents list       List the agents recorded in ./cinatra-agents.lock (the file
                    "agents install" writes): package, version, and root-vs-
                    dependency role. Read-only; never touches the DB.
                    --lockfile <path>       Lockfile path (default ./cinatra-agents.lock).
                    --json                  Emit the installed set as JSON.

  agents uninstall <name>
                    Counterpart to "agents install": remove an installed agent's
                    template rows (matched on package_name) and its versions from
                    the DB, and prune the lockfile entry. Removes ONLY the named
                    package, never its dependency closure.
                    --lockfile <path>       Lockfile path (default ./cinatra-agents.lock).
                    --keep-db               Prune the lockfile entry only.
                    --keep-lockfile         Delete DB rows only.
`);
}

/**
 * Print the `cinatra instance …` group banner (the command-routing contract; renamed cinatra-cli#61).
 * This is the Class-C local host/monorepo bootstrap surface — the commands a
 * contributor/operator runs from inside a checkout to manage a local Cinatra
 * *instance* (dev OR prod; several take an explicit `dev|prod` mode). It is shown
 * for `cinatra instance --help` and for a bare `cinatra instance` (no subcommand).
 * Every command listed here works LOCALLY and the DB-touching ones
 * (`instance setup`, `instance db migrate`, …) work even when the app server is
 * down — they talk to Postgres + local subprocesses directly, never through the
 * running instance.
 *
 * @param {string} group  Currently only "instance" is supported.
 */
function printGroupHelp(group) {
  if (group !== "instance") {
    printHelp();
    return;
  }
  console.log(`Cinatra instance — local host/monorepo bootstrap commands

These run from inside a cinatra checkout and manage a local Cinatra instance
(dev or prod). The DB-touching commands (\`instance db migrate\`) work even when
the app server is down.

To create OR reconcile an instance, use the single idempotent bootstrap command:
  cinatra install --mode dev|prod|demo   (from-zero OR re-runnable reconcile)
The in-repo provisioning phase (\`setup\`) is now folded into \`install\`; the
commands below manage an EXISTING instance / env slice.

Usage:
  cinatra instance branch setup [--worktree-path <path>] [--slug <slug>] [--port <port>]
                                [--source-env <path>] [--force]
                                [--skip-dev-apps] [--force-dev-apps]
  cinatra instance branch teardown [--worktree-path <path>] [--slug <slug>] --yes
  cinatra instance clone refresh-seed [--source-env <path>]
  cinatra instance clone new [<name>] [--slug <name>] [--worktree-path <path>] [--source-env <path>] [--force]
                             [--skip-dev-apps] [--force-dev-apps]
  cinatra instance clone start [--slug <slug>] [--worktree-path <path>] [--rebuild-wayflow]
                               [--tailscale-host-network]
                               # TS_AUTHKEY is read from env (never a CLI arg, to keep
                               # the secret out of shell history + ps output).
  cinatra instance clone stop [--slug <slug>] [--worktree-path <path>]
  cinatra instance clone status [--slug <slug>] [--worktree-path <path>]
  cinatra instance clone slug-for-worktree --worktree-path <path>
  cinatra instance clone prune [--worktree-path <path>] [--slug <slug>] --yes
  cinatra instance clone list
  cinatra instance preview create [--ref <git-ref>] [--slug <slug>] [--port <port>]
                                 [--bind <address>] [--fleet required|dev] [--rebuild]
                                 [--pin-extension <owner>/<repo>@<sha>]
  cinatra instance preview refresh [--ref <git-ref>] [--slug <slug>] [--bind <address>]
                                 [--fleet required|dev] [--rebuild]
                                 [--pin-extension <owner>/<repo>@<sha>]
                               # --pin-extension builds the image with ONE extension at the
                               # given commit: the one lock entry naming that repository takes
                               # that sha (in the required lock also its packageVersion and
                               # treeSha256); nothing else of the build context changes. A
                               # repository in no lock, in both, listed twice, or only in the
                               # dev lock without --fleet dev is refused before any build. The
                               # pin is part of the image tag, its label and the preview's row;
                               # refresh without it keeps the row's pin.
                               # The build is SKIPPED when the image for the target SHA is
                               # already present locally; --rebuild (--force-build) forces it.
  cinatra instance preview stop [--slug <slug>]
  cinatra instance preview start [--slug <slug>] [--bind <address>] [--recreate]
                               # start re-materializes an ABSENT container from the recorded
                               # image with freshly composed env and NO build; --recreate does
                               # that for a running one (the stale-endpoint fix after a re-band).
                               # CINATRA_PREVIEW_BUILD_TIMEOUT_MS overrides the image-build
                               # budget (default 5400000 = 90m; 1000 .. 21600000 = 1s .. 6h).
                               # CINATRA_PREVIEW_BUILD_MEMORY_MB sets the build's V8 old-space
                               # limit in MB (256 .. 65536; unset keeps the checkout's own).
                               # CINATRA_PREVIEW_BUILD_TYPECHECK=1 restores the in-build tsc
                               # (skipped by default, as the CI image build does).
                               # CINATRA_PREVIEW_BUILD_CPUS sets the build's page-data WORKER
                               # COUNT directly — 3 means three workers (1 .. 256). A MANY-CORE
                               # builder needs it: unset, the build defaults to
                               # os.cpus().length - 1 workers, and a docker --cpus cap does not
                               # change what that call reports.
                               # CINATRA_PREVIEW_BUILD_BUNDLER=turbopack|webpack picks the
                               # bundler; webpack fails on the V8 heap the MEMORY_MB lever moves,
                               # the default fails on native memory it does not.
                               # CINATRA_PREVIEW_BUILD_CACHE=auto|off picks the builder: auto
                               # builds through \`docker buildx\` with a local layer cache when
                               # buildx is installed (a warm rebuild then reports CACHED for the
                               # unchanged layers), off pins the classic builder. The cache lives
                               # in ~/.cinatra/preview-build-cache; CINATRA_PREVIEW_BUILD_CACHE_DIR
                               # moves it, and pruning it is deleting that directory.
                               # Env-only so they apply to \`install --mode preview\` too.
                               # --fleet required|dev picks the EXTENSION FLEET the image
                               # acquires (default required). dev becomes the build-arg
                               # CINATRA_EXTENSION_FLEET=dev, so the dev fleet is IN the image
                               # and a proof run has agents to run. It is recorded on the
                               # preview's row, printed by status, reused by refresh, and a
                               # refresh that names a DIFFERENT fleet is refused. A dev-fleet
                               # preview is a PROOF INSTANCE, never a deployment.
                               # --bind <address> publishes the container's port on ONE interface
                               # (\`--bind 127.0.0.1\` for loopback-only) instead of every one.
                               # Unset is unchanged (0.0.0.0). CINATRA_PREVIEW_BIND_HOST is the
                               # env form; the flag wins. The bind is recorded on the preview's
                               # row, so refresh and start --recreate re-publish identically
                               # (on start, a CHANGED bind needs --recreate: docker
                               # cannot move a running container's publish). The value
                               # is an IP literal — docker refuses a hostname.
  cinatra instance preview status [--slug <slug>]
  cinatra instance preview list
  cinatra instance execution set-mode <remote|local-dev|disabled> [--sandbox-broker-url <url>]
                                 [--sandbox-broker-secret <secret>] [--sandbox-broker-token <token>]
                                 [--sandbox-provenance-key <key>] [--sandbox-image <name@sha256:...>]
                                 [--sandbox-network <name>] [--sandbox-egress <default_internet|allowlist|none>]
                                 [--sandbox-egress-allow <host,host>]
  cinatra instance execution doctor [--strict]
  cinatra instance execution status
  cinatra instance execution pull [--execution-mode <mode>] [--sandbox-image <ref>]
  cinatra instance execution verify [--strict]
  cinatra instance execution prune [--yes]
  cinatra instance execution gc [--yes]
  cinatra instance db migrate [--down] [--count=N] [--dir <abs> --namespace <ns>]
  cinatra instance db upgrade-preflight [--instance <slug>] [--service <name>] [--target <service>=<version>] [--json]
  cinatra instance db upgrade-major --service <name> [--instance <slug>] [--target <version>] [--backup-dir <dir>] [--yes] [--json]
  cinatra instance refresh [--docker=auto|always|--no-docker] [--with-dev-apps]
  cinatra instance tunnel start
  cinatra instance verify-exposure up [--proxy-port <n>]
  cinatra instance verify-exposure status
  cinatra instance verify-exposure check [--origin <url>] [--refused-status <n>]
  cinatra instance verify-exposure down
                               # Publishes ONLY the app's /api/mcp callback path on a
                               # tunnel of its own, behind a loopback access-logging
                               # proxy, for a real from-the-outside verification check.
                               # Reach for \`instance tunnel\` instead when you need the
                               # WHOLE dev app published for general dev use.
  cinatra instance tunnel stop
  cinatra instance tunnel status
  cinatra instance start [--instance <name>] [--port <n>] [--runtime-port <n>]
                         [--bind <address>] [--clean|--no-clean]
                               # --instance <name> starts a SECOND instance beside the
                               # first: its own runtime directory, pid file, log, lock,
                               # container and queue name. --port / --runtime-port name
                               # its app and agent-runtime ports (else its own
                               # .env.local), and --bind 127.0.0.1 makes it
                               # loopback-only. A name or a port another running
                               # instance already holds is refused by name.
  cinatra instance stop [--instance <name>]
  cinatra instance restart [--instance <name>] [--port <n>] [--runtime-port <n>]
                           [--bind <address>] [--clean|--no-clean]
  cinatra instance wordpress start|stop
  cinatra instance drupal start|stop
  cinatra instance wayflow start|stop
  cinatra instance wayflow start --instance <name> --runtime-port <n>
                                 [--app-url <scheme://host:port>]
                                 [--image <tag> | --rebuild]
                                 [--container <name>] [--bind <address>]
  cinatra instance wayflow stop --instance <name>
  cinatra instance a2a start|stop
  cinatra instance backup create [--file <path>]
  cinatra instance backup import [--file <path>|<filename>] [--yes]
  cinatra instance backup export-api-configs [--file <path>]
  cinatra instance backup import-api-configs [--file <path>|<filename>] [--yes]
  cinatra instance reset --yes [--full] [--rebuild-env] [--backup|--no-backup]
                         [--purge-app-data|--keep-app-data] [--file <path>]

Commands:
  instance branch setup
                      Provision an isolated dev environment for the current git
                      worktree (.env.local + cinatra_<slug> schema), behind a
                      worktree-name collision guard.
  instance branch teardown
                      Drop the isolated cinatra_<slug> schema. Requires --yes.
  instance clone refresh-seed
                      (Re)build the cinatra_seed template database that
                      \`instance clone new\` templates from.
  instance clone new  Create + provision a DORMANT deep-fork clone (own worktree,
                      own DB on a dedicated port band). Created stopped.
  instance clone start|stop|status
                      Run / halt / inspect a registered clone.
  instance clone prune
                      Destroy a clone (drop DB, clean Redis, release slot, remove
                      the managed worktree). Requires --yes.
  instance clone list List registered clones (slug, ports, database, state).
  instance clone slug-for-worktree
                      Registry lookup for shell hooks (resolve a worktree → slug).
  instance preview create|refresh
                      Build + boot a LOCAL, non-production image at a resolved
                      source SHA (CINATRA_RUNTIME_MODE=production, provenance
                      local-image:<sha>) for local verification — NEVER a
                      production deploy (cinatra-ai/cinatra#1580). create builds
                      + boots + health-gates on /api/health; refresh rebuilds at
                      a new SHA, reuses the durable volume, and cleans up the
                      superseded image. Requires CINATRA_ENCRYPTION_KEY at boot.

                      BUILD BUDGET: the image build is bounded, defaulting to
                      90 minutes (5400000 ms) — sized for a COLD build, which
                      runs the checkout's whole multi-stage Dockerfile (two
                      pnpm installs, extensions acquire-prod, the required-OAS
                      seed, manifest regen, the esbuild bundles, next build,
                      then the runtime-stage copies). On a slow or loaded host
                      that can still be too short, so raise it with

                        CINATRA_PREVIEW_BUILD_TIMEOUT_MS=<milliseconds>

                      accepted range 1000 .. 21600000 (1s .. 6h). It is env-only
                      (not a flag) so the same lever applies to create, refresh
                      AND \`install --mode preview\`. A malformed or out-of-range
                      value is a hard error, never a silent fallback — and the
                      maximum is finite by design, so the timeout always still
                      bounds a genuinely HUNG build. A build cancelled by the
                      budget is partly resumable: a re-run reuses every layer
                      that COMPLETED and restarts at the interrupted step — but
                      that step starts over, so if one single step is longer
                      than the budget, retrying alone will never get past it and
                      the budget has to be raised.

                      BUILD MEMORY: a build that dies OUT OF MEMORY is not a
                      budget problem — a larger timeout only lets it die slower.
                      Set the image build's V8 old-space limit with

                        CINATRA_PREVIEW_BUILD_MEMORY_MB=<megabytes>

                      accepted range 256 .. 65536. It becomes the build-arg
                      NODE_OPTIONS=--max-old-space-size=<MB>. UNSET is the
                      default and passes nothing, so the resolved SHA's own
                      Dockerfile keeps its ceiling (cinatra's bakes in 4096).

                      Know what this does and does not bound. It is V8's old
                      space: decisive for "JavaScript heap out of memory", which
                      it fixes by being RAISED. It does NOT bound Turbopack's
                      native allocator, the container's total memory, or build
                      concurrency. So a NATIVE "cannot allocate memory" is a
                      different failure, and an exit-code-137 kill only says
                      something sent SIGKILL — neither names its own cause.
                      Check Docker/host memory pressure first; more VM RAM may
                      help, but a native wall has been measured that survived
                      4 GB to 14 GB. The two levers below are what address it.
                      Mind the PHASE: the worker count bounds what runs AFTER
                      compile (page-data collection / static generation), so it
                      does not fix a death DURING compile — that is what the
                      bundler choice addresses.

                      BUILD WORKERS: the build runs page-data collection across
                      a pool of worker processes, and this lever IS that count —
                      <n> in means exactly <n> workers, not one fewer. Only the
                      UNSET default is derived, as os.cpus().length - 1, and a
                      docker --cpus or --cpuset-cpus cap does NOT change what
                      that call reports. So an UNTUNED many-core builder keeps a
                      wide worker pool however narrow its CPU quota is, and each
                      worker is a whole extra node process with its own heap.
                      Set the count with

                        CINATRA_PREVIEW_BUILD_CPUS=<workers>

                      accepted range 1 .. 256; 3 gives three workers. It becomes
                      the build-arg CINATRA_BUILD_CPUS=<n>. UNSET passes nothing,
                      so the resolved SHA keeps its own default worker count.

                      BUILD BUNDLER: the default bundler dies on NATIVE memory,
                      which no NODE_OPTIONS value bounds. The other one dies on
                      the V8 heap, which CINATRA_PREVIEW_BUILD_MEMORY_MB does
                      move. Switch with

                        CINATRA_PREVIEW_BUILD_BUNDLER=turbopack|webpack

                      which becomes the build-arg CINATRA_BUILD_BUNDLER. UNSET
                      passes nothing and the resolved SHA keeps its own choice.

                      EXTENSION FLEET: a preview image acquires only the
                      REQUIRED extensions, while a dev boot syncs the dev fleet
                      — so a proof run dispatched on a preview has no agent to
                      run. Build the image with the dev fleet instead:

                        cinatra instance preview create --fleet dev

                      accepted values required|dev, default required. dev
                      becomes the build-arg CINATRA_EXTENSION_FLEET=dev;
                      required passes nothing, so the resolved SHA's own default
                      stands. The choice is RECORDED on the preview's registry
                      row (status prints fleet=<value>), so a later
                      start/refresh reuses it and a refresh naming a different
                      fleet is refused rather than silently rebuilding the
                      instance as something else. A dev-fleet preview is a PROOF
                      INSTANCE for capture/verification hosts — never a
                      deployment.

                      Neither is a cure. The checkout documents a builder-memory
                      floor, and a builder far below it fails on both bundler
                      paths. These levers make a many-core build TUNABLE from the
                      CLI; they do not remove that floor.

                      IN-BUILD TYPECHECK: preview forwards CI=true to the image
                      build, matching how the CI image is built — it skips the
                      checkout's redundant in-build tsc and cuts build cost.
                      That trade is real: the checkout keeps CI empty so an
                      ad-hoc build retains the typecheck, and a preview can be
                      pointed at ANY resolved SHA, including one no required
                      typecheck job has ever seen. Set

                        CINATRA_PREVIEW_BUILD_TYPECHECK=1

                      to put the in-build check back for such a SHA. CI is a
                      generic signal, so this switch can affect more than the
                      typecheck alone.

                      All four are env-only (not flags), like the budget, so the
                      same levers apply to create, refresh AND \`install --mode
                      preview\`; all four are hard errors on a malformed value,
                      raised before any state is claimed. They reach the build as
                      --build-arg, so they only bite on a SHA whose Dockerfile
                      declares the matching ARG. The build says so out loud when
                      it does not, and it builds anyway.
  instance preview status|list
                      Show a preview's (or all previews') resolved SHA, built
                      image tag, provenance, durable volume, and state.
  instance db migrate Apply the additive bootstrap + versioned core migration
                      chain. WORKS WHEN THE APP IS DOWN — talks to Postgres
                      directly, so it can repair a broken-schema instance.
                      --down / --count=N / --dir <abs> --namespace <ns>.
  instance db upgrade-preflight
                      Read-only: detect each stateful service's deployed
                      data-format version (ledger → probe → marker) and report
                      whether recreating its container is safe. Fails CLOSED on
                      unknown/unreadable versions; never recreates anything.
  instance db upgrade-major
                      Guarded Postgres major upgrade (logical dump → fresh
                      target-major volume → restore) for --service. Fails CLOSED
                      on an unsupported/downgrade/unknown hop; the old volume is
                      preserved until post-verify, ledger-transactional. Prints a
                      dry-run plan by default; --yes executes.
  instance refresh    Reconcile your local dev environment (deps + dev DB schema)
                      to the code on disk. Dev mode only; never touches git.
                      --with-dev-apps: opt in to dev-app reconciliation (skipped
                      by default to keep refresh fast).
  instance tunnel start|stop|status
                      Manage the dev-main Tailscale Funnel.
  instance start|stop|restart
                      Start / stop / restart a local dev instance (host-native
                      \`pnpm dev\` on port 3000). With \`--instance <name>\` this is
                      one of SEVERAL instances on the machine: it owns its runtime
                      directory, pid file, log, lock, container and queue name, and
                      takes \`--port\` / \`--runtime-port\` (else its own .env.local)
                      plus \`--bind <address>\` (\`--bind 127.0.0.1\` = loopback only).
                      Without it: the single instance, unchanged.
  instance wordpress start|stop / instance drupal start|stop
                      Start or stop ONLY the named CMS dev container (single
                      compose service; preserves its named volumes).
  instance wayflow start|stop
                      Start or stop the shared WayFlow agent runtime container
                      (serves every installed agent on :3010). \`start\` first
                      regenerates docker/wayflow/.wayflow.env from .env.local so
                      the bridge token matches the app, then builds + starts the
                      single \`wayflow\` compose service. Agent runs fail with
                      ECONNREFUSED until this runtime is up.
                      With \`--instance <name>\` it starts or stops ONE
                      instance's OWN runtime container instead of the shared
                      one, so several instances can run side by side on one
                      machine — each on the host port you name
                      (\`--runtime-port <n>\`, taken as given), under its own
                      container name, calling back to that instance's app.
                      \`--app-url <scheme://host:port>\` is that callback
                      address — scheme, host and port, nothing else — and is
                      honoured EXACTLY as you write it, so it must be reachable
                      FROM INSIDE the container: the command proves that with
                      its own probe, run inside the container it started. Left
                      out, the address comes from the instance's own .env.local
                      and, naming this machine's loopback, is dialled through
                      the container's gateway to the host. \`--image <tag>\`
                      runs an image you built or pulled yourself; it is never
                      pulled and never built here, so an absent one is refused.
                      \`--rebuild\` (not with \`--image\`) builds this checkout's
                      own image again, labelled with the checkout's commit, and
                      replaces a running container even when it is healthy.
                      \`--container <name>\` names the container, and \`stop\`
                      reads that name back; left out it is
                      \`cinatra-instance-<name>-wayflow-1\` in compose project
                      \`cinatra-instance-<name>\`. The runtime port is
                      published on this machine's loopback; \`--bind <address>\`
                      names another interface by its IP address (\`localhost\`
                      is the loopback), and \`stop\` takes no \`--bind\`. The
                      bridge token and the context attest key are read from the
                      instance's .env.local by key and handed to the container
                      at launch; a missing one is refused by name before
                      anything starts. It returns only
                      once the runtime answers AND the container can reach the
                      app — asked inside it with node, or python3 when the
                      image has no node — refusing with that address named
                      when it cannot; a re-run against a healthy container
                      writes nothing.
  instance a2a start|stop
                      Start or stop the A2A dev test peers on THIS checkout's
                      ISOLATED stack (the \`a2a-peers\` compose profile), and wire
                      CINATRA_A2A_DEV_PEER_URLS to their remapped ports so they
                      surface at /agents. Requires an isolated install.
  instance backup create|import|export-api-configs|import-api-configs
                      Local backup bundle + API-config export/import (pg_dump/psql).
  instance reset      Reset the development environment. Requires --yes; dev only.
                      --full removes Docker volumes / node_modules / .next and
                      rebuilds from scratch.

Run \`cinatra instance <command> --help\` for a single command's synopsis,
or \`cinatra --help\` for the top-level command list.
`);
}

/**
 * Print a single matched subcommand's usage (synopsis + summary) and nothing
 * else. This is the body of the `<cmd> --help|-h` short-circuit in `runCli`: it
 * runs INSTEAD of the handler, so no side effect occurs. The text is
 * deliberately minimal (synopsis + one-line summary + a pointer to the full
 * banner) — it does not need to enumerate every flag, it only must NOT execute.
 *
 * For a hidden / removed descriptor (e.g. the dispatch-only `setup` no-mode
 * entry or the removed `mcp tunnel` stub) there is no public command to
 * advertise, so we fall back to the full banner rather than print a synopsis
 * for something the help surface intentionally does not list.
 *
 * @param {import("./command-table.mjs").CommandDescriptor} descriptor
 */
// Optional richer per-command help bodies, keyed by descriptor id. A command
// whose own docs promise `--help` enumerates its kinds/flags (e.g.
// `create-extension`) supplies a detailed block here so that promise is true;
// every other command keeps the minimal synopsis. The block is printed AFTER the
// `Usage:` synopsis and BEFORE the "see cinatra --help" pointer.
const COMMAND_HELP_DETAILS = {
  update: `Two-choice update (cinatra-cli#60):
  1. Update the CLI       [default in a terminal] — npm install -g @cinatra-ai/cinatra@latest,
                          then re-run cinatra (the running process holds the old code).
  2. Update an instance   move THIS checkout forward by type, then reconcile deps + dev DB:
                            dev  → fast-forward to the latest origin/main
                            prod → move to the latest v* release tag

Interactive (TTY): a picker (↑/↓ or 1/2, Enter); default highlighted = update the CLI.
Non-interactive (piped/CI): never prompts — defaults to the INSTANCE update (script
back-compat) unless --cli. Explicit flags always bypass the prompt.

Options:
  --cli                Update the CLI itself (mutually exclusive with the instance flags).
  --instance           Update the instance (move checkout + reconcile).
  --ref <ref>          (instance) move to a specific branch/tag/sha instead of the type default.
  --force              (instance) stash a dirty tree / hard-reset a divergent branch first.
  --docker=auto|always (instance) docker behavior during the dev reconcile (default: auto).
  --no-docker          (instance) skip the docker step of the reconcile.
  --dry-run            Describe the chosen action; make no changes.

Examples:
  cinatra update                 # TTY: pick CLI or instance; non-TTY: update the instance
  cinatra update --cli           # update the CLI (npm install -g …)
  cinatra update --instance      # update the instance (dev→origin/main, prod→release)
  cinatra update --ref <tag-or-sha>  # update the instance to a specific ref
  cinatra update --cli --dry-run     # show what the CLI update would run`,
  "reset.dev": `Reset the development environment. Requires --yes. Development mode only.

Options:
  --full               Tear everything down (containers AND volumes) and rebuild
                       from scratch. Not combinable with the app-data flags.
  --rebuild-env        (--full) Rebuild .env.local from the running infrastructure.
  --backup|--no-backup Create a full backup first, or skip it. Prompts if unset.
  --file <path>        (--backup) Write the backup bundle to this path.
  --purge-app-data     Drop the app schema too: campaigns, drafts, blog data,
                       source data, skills, notifications and related records.
  --keep-app-data      Keep that data. Reset only the auth tables.

What --purge-app-data does to the local registry (cinatra-cli#208):
  The app mints one registry user per instance namespace and keeps the generated
  password in its own database. Purging the database throws that password away,
  so the reset also removes the registry users this instance owned — otherwise
  the next onboarding collides with its own leftovers at /setup/name. The
  registry service restarts afterwards, because it keeps removed users in memory
  until it does.
  Package storage is never touched: published packages survive the reset.
  Registry users this instance did not own stay. --keep-app-data removes none of
  them, because the app keeps the password that matches them. --full needs no
  reconcile at all: it removes the registry volume outright.`,
  "extensions.reconcile": `Operator-facing planner/executor for the instance's NON-REQUIRED extension
updates — the same set the boot-seeded auto-update loop would touch, driven from
the same read model + fail-closed gates. This command is a THIN AUTHENTICATED
CLIENT of the instance's server-side plan/apply surface; it never re-derives the
gates locally, so a dry run cannot be faked by stubbing execution.

Modes:
  --plan     [default] Dry run — print the would-update candidates
             (package → current → target) and each skipped package with its
             reason. Read-only (GET); changes NOTHING. Add --json for the
             stable/parseable form an external dispatch lever gates on.
  --apply    Execute the planned set through the instance's merged update
             dispatch. The server RE-PLANS immediately before dispatch (fresh
             pre-dispatch recheck; may only SHRINK the set), applies each
             candidate in ISOLATION, and audits both the initiating operator
             and the system executor. Runs on demand even when the daily
             auto-update scheduler is OFF; every per-target gate still applies.

Options:
  --app-url <url>      Target instance base URL (e.g. https://instance, or a
                       loopback dev box). Required (or --profile).
  --profile <name>     Use a named saved login profile instead of --app-url.
  --plan-digest <d>    (--apply) Pin the exact candidate set: the server refuses
                       to apply if the recomputed plan's digest differs (a
                       lightweight CAS). Omit to always re-plan against live state.
  --json               Emit the raw structured plan/apply result.

Fail-closed reasons surfaced (never silent): read-model-unwired, ambiguous-install-scope,
state-drift, abi-incompatible, signature-readiness, deny-listed, and more.
Exit code: an --apply with any FAILED candidate exits 1 (audit-write failures are
non-fatal and only reported).`,
  "create-extension": `Kinds:
  agent       An OpenAgentSpec Flow + co-located skills (first-party scope).
  connector   A capability/MCP provider with a register(ctx) server entry (any scope).
  artifact    A semantic-artifact descriptor (first-party scope).
  skill       A pure-content SKILL.md package (first-party or vendored scope).

Options:
  --scope <scope>          npm scope (default: cinatra-ai)
  --assistant              (agent only) also ship a cinatra/config.json assistant
                           declaration — an agent-kind assistant the host adopts
                           as a first-class chat assistant
  --display-name <name>    human display name (README H1)
  --description <text>     one-line description
  --dir <path>             parent directory to scaffold into (default: cwd)
  --force                  scaffold into a non-empty directory
  --yes, -y                accept defaults, never prompt

Examples:
  cinatra create-extension agent invoice-extractor
  cinatra create-extension agent support-bot --assistant
  cinatra create-extension connector stripe --scope acme
  cinatra create-extension skill pdf-tools --scope anthropics`,
  "db.upgrade-preflight": `Read-only preflight for a stateful-service major upgrade (cinatra-cli#128).

For each stateful service (Postgres/MariaDB/Neo4j/redis/valkey/rabbitmq/…) it
detects the DEPLOYED data-format version — recorded ledger version first (the
PRIMARY source, bound to the volume's identity), then a live probe, then an
authoritative raw on-disk marker (Postgres PG_VERSION) — and reports whether
recreating that container is safe. A supported pending upgrade STOPS with the
sanctioned migration command; a downgrade is BLOCKED; an unknown/unreadable
version, a ledger/volume mismatch, or an interrupted migration FAILS CLOSED. An
empty volume or a disabled profile is an explicit non-finding. Never recreates a
container — it only inspects. Exit code: 0 = safe, 1 = at least one blocking
finding.

Detection targets come from the checkout's own compose config (the image each
service WOULD deploy on a recreate) merged over the recorded ledger; outside a
checkout, pass --instance and (optionally) --target hops to model.

Options:
  --instance <slug>            Instance to check (default: resolved from the checkout).
  --service <name>             Check only this service (repeatable).
  --target <service>=<version> Model a proposed hop (overrides the derived target).
  --json                       Emit the raw structured report.`,
  "db.upgrade-major": `Guarded Postgres major-version upgrade (cinatra-cli#129).

The sanctioned migration the preflight's STOP points to. For --service it
resolves the deployed major + target through the same detection chain
(ledger → probe → PG_VERSION marker), gates eligibility against the supported
matrix (a downgrade / unsupported hop / unknown version FAILS CLOSED before any
mutation), then runs the guarded logical dump → fresh target-major volume →
restore. The mount layout follows each major (pg≤17 legacy .../data, pg≥18 the
parent mount). The old volume is PRESERVED until the restored target verifies;
the deployed-version ledger is part of the transaction (the target entry commits
only after post-verify; any abort restores the source entry). Covers all four
Postgres instances (platform / nango / twenty / plane), incl. the nango 15→17
case-scoped exception (cinatra-ai/cinatra#1417).

Default is a DRY RUN (prints the plan); --yes executes. The destructive mechanics
run through the product's guarded frame (scripts/upgrade/postgres-upgrade-major.sh),
so run inside your cinatra checkout.

Exit codes: 0 upgraded (or a no-op) · 2 usage · 3 fail-closed refusal (no
mutation) · 4 interrupted (pending ledger journal retained) · 5 rolled back
(source intact).

Options:
  --service <name>    The Postgres service to upgrade (required).
  --instance <slug>   Instance (default: resolved from the checkout).
  --target <version>  Override the target major (default: the pinned image's).
  --backup-dir <dir>  Where to retain the checksummed dump.
  --yes               Execute (default is a dry run).
  --json              Emit the structured plan/result.`,
};

// cinatra-cli#62: the in-repo provisioning phase ids that are now folded into
// `cinatra install --mode dev|prod`. Their `--help` must NOT advertise the
// internal `setup` path (it is no longer a documented top-level command) — it
// steers the operator to the single idempotent bootstrap/reconcile entrypoint.
const SETUP_PHASE_IDS = new Set(["setup", "setup.dev|prod", "setup.nango"]);

function printSetupPhaseHelp() {
  console.log(
    `\`cinatra setup …\` was folded into the single idempotent bootstrap command (cinatra-cli#62).\n\n` +
      `Usage: cinatra install --mode dev|prod\n\n` +
      `  Bootstrap a new instance FROM ZERO, or re-run on an existing checkout to\n` +
      `  RECONCILE it (it skips the fresh clone and re-runs the in-repo setup phase).\n\n` +
      `Run "cinatra install --help" for the full flag list, or "cinatra --help" for everything.`,
  );
}

function printCommandHelp(descriptor) {
  // cinatra-cli#62: `--help` for any folded setup phase (the hidden internal
  // `instance setup …` forms) steers to `cinatra install --mode dev|prod` instead
  // of advertising the now-internal `setup` path.
  if (SETUP_PHASE_IDS.has(descriptor.id)) {
    printSetupPhaseHelp();
    return;
  }
  if (descriptor.hidden || !descriptor.summary) {
    // No standalone help row for hidden/summary-less descriptors (the no-mode
    // setup forms, the removed `mcp tunnel` stub) — show the full command list
    // instead of inventing a synopsis.
    printHelp();
    return;
  }
  const command = descriptor.path.join(" ");
  console.log(`Usage: cinatra ${command}\n\n  ${descriptor.summary}\n`);
  const detail = COMMAND_HELP_DETAILS[descriptor.id];
  if (detail) console.log(`${detail}\n`);
  console.log(`Run "cinatra --help" for the full command list and flags.`);
}

async function promptYesNo(question) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      `${question} Unable to prompt in a non-interactive session. ` +
        `Re-run with --purge-app-data or --keep-app-data.`,
    );
  }

  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    while (true) {
      const answer = (await readline.question(`${question} [y/N] `)).trim().toLowerCase();
      if (answer === "y" || answer === "yes") {
        return true;
      }
      if (answer === "" || answer === "n" || answer === "no") {
        return false;
      }
    }
  } finally {
    readline.close();
  }
}

function parseEnvFile(filePath) {
  if (!existsSync(filePath)) {
    return {};
  }

  const raw = readFileSync(filePath, "utf8");
  const env = {};

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const equalsIndex = trimmed.indexOf("=");
    if (equalsIndex === -1) {
      continue;
    }

    const key = trimmed.slice(0, equalsIndex).trim();
    let value = trimmed.slice(equalsIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    env[key] = value;
  }

  return env;
}

function normalizeRuntimeMode(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  return normalized === "production" || normalized === "prod" ? "production" : "development";
}

// Fail-CLOSED development allowlist for a RAW .env.local mode value, shared by the
// privileged guards (host dev-start refusal + prod update lifecycle). The CLI only
// ever WRITES CINATRA_RUNTIME_MODE=development or =production — demo is the
// orthogonal CINATRA_INSTALL_PROFILE axis layered on a development runtime, never a
// runtime-mode value (install.mjs RUNTIME_MODE = { dev, prod, demo→development }).
// So "clearly names development" is the safe test: everything else — production in
// EVERY spelling and any unrecognized value — fails closed. A production BLOCKLIST
// (exact match, or even a leading-"prod" check) can never be watertight, because
// parseEnvFile preserves a raw value verbatim: an inline `# comment` after `=` is
// not stripped (`production # live`), and only a MATCHED surrounding quote pair is
// removed (`"production" # live` keeps its opening quote, `` `production` `` keeps
// a backtick). This is exactly why runDevRefresh already uses a strict dev
// allowlist rather than a prod blocklist. Match "dev"/"development" as a COMPLETE
// TOKEN — optionally wrapped in a MATCHED quote pair and/or trailed by an inline
// `# comment` (both shapes parseEnvFile can leave in the raw value) — NOT an
// unbounded prefix, so "devil", "device", or "development-production" do not read
// as development (case-insensitive).
export function isDevelopmentModeValue(rawMode) {
  return /^(["']?)\s*(?:development|dev)\s*\1(?:\s*#.*)?$/i.test(String(rawMode ?? "").trim());
}

function normalizeOptionalUrl(value) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) {
    return null;
  }

  try {
    const url = new URL(trimmed);
    if (!["http:", "https:"].includes(url.protocol)) {
      return null;
    }
    // Origin-only — getPublicMcpServerUrl() appends /api/mcp on read, so a
    // stored URL with a path would yield e.g. https://h/api/mcp/api/mcp.
    if (url.pathname !== "/" && url.pathname !== "") {
      return null;
    }
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

/**
 * Refuse a destructive/mutating verb against a remote (non-loopback) target
 * before any network call. Delegates to the login module's
 * target-origin guard via a lazy import (keeps the heavy module out of the
 * top-level import graph). A null/loopback `appUrl` is allowed.
 *
 * @param {string|undefined} appUrl the raw `--app-url` value (pre-default)
 * @param {string} verb a human label for the refused operation
 */
async function assertRemoteDestructiveRefused(appUrl, verb) {
  const { assertDestructiveTargetAllowed } = await import("./login.mjs");
  assertDestructiveTargetAllowed(appUrl, verb);
}

// True only for a real cinatra MONOREPO ROOT — a directory that carries the
// pnpm workspace manifest AND the never-removed internal `@cinatra-ai/migrations`
// package manifest. This is the sentinel that lets `getRepoRoot()` distinguish
// "running inside the monorepo" from "running standalone from the published,
// esbuild-bundled `cinatra` tarball" (where the bundled file lives at e.g.
// node_modules/cinatra/dist/… and `../../..` would otherwise point at an
// arbitrary node_modules ancestor).
//
// The marker deliberately does NOT gate on `packages/cli` (this CLI's own
// package goes external at P1/P2, cinatra#402; the in-repo sentinel must survive
// that removal) and NOT on the root package name `cinatra` alone (it collides
// with the published `cinatra` bin package name, so a stray standalone install
// could satisfy it). It anchors on `packages/migrations` — the internal runner
// package that always rides the monorepo — by its exact package name.
//
// This also holds in the production runtime image, where this command must
// resolve /app: `pnpm-workspace.yaml` arrives via Next's output-file tracing and
// `packages/migrations/package.json` is copied in explicitly (Dockerfile runtime
// stage), so getRepoRoot resolves /app exactly as the old packages/cli marker
// did. The root `cinatra.apiVersion` is intentionally NOT a marker here: Next
// rewrites /app/package.json in the standalone image, so it would not survive.
//
// Cheap, sync, git-free, and NOT satisfiable by a stray node_modules ancestor:
// it requires the workspace file AND the migrations package's exact name. Any
// read/parse error (missing file, malformed JSON) fails closed to `false`.
function isCinatraRepoRoot(dir) {
  try {
    if (!existsSync(path.join(dir, "pnpm-workspace.yaml"))) {
      return false;
    }
    const migrationsPkgPath = path.join(dir, "packages", "migrations", "package.json");
    if (!existsSync(migrationsPkgPath)) {
      return false;
    }
    return JSON.parse(readFileSync(migrationsPkgPath, "utf8"))?.name === "@cinatra-ai/migrations";
  } catch {
    return false;
  }
}

// Walk UP from `fromDir` (inclusive) to the filesystem root, returning the
// first ancestor that is a valid cinatra monorepo root, or `null` if none.
// Bounded: `path.dirname(root) === root` is the fixpoint that stops the loop at
// "/" (or a drive root on Windows), so it can never spin.
function findCinatraRepoRootUpward(fromDir) {
  let dir = path.resolve(fromDir);
  for (;;) {
    if (isCinatraRepoRoot(dir)) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

// Resolve the cinatra monorepo root for repo-bound commands (setup, db, clone,
// dev, backup, doctor, status, …) — every one of these reads `<root>/.env.local`
// via `collectEnvironment()` and/or anchors docker-compose `cwd`, backup dirs,
// and migration dirs at the root.
//
//   IN-REPO (the dominant case): the module-relative candidate `../../..` from
//   packages/cli/src/index.mjs IS the monorepo root, so `isCinatraRepoRoot`
//   passes and it is returned immediately — behavior is unchanged from the
//   prior one-line module-relative implementation.
//
//   STANDALONE (published `cinatra` tarball, esbuild-bundled): the candidate is
//   NOT a cinatra root (no packages/migrations/package.json beside it), so we resolve
//   the operator's actual checkout in priority order, and if we cannot find a
//   valid one we FAIL with a clear, actionable message instead of silently
//   returning a wrong path (which previously made `collectEnvironment` read a
//   non-existent `.env.local` → a misleading "SUPABASE_DB_URL missing" / wrong
//   docker cwd). A global `--repo` flag is intentionally deferred to a later
//   additive PR; `CINATRA_REPO_ROOT` + the cwd-walk fully cover the need here.
function getRepoRoot() {
  const moduleRelativeCandidate = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../..",
  );
  if (isCinatraRepoRoot(moduleRelativeCandidate)) {
    return moduleRelativeCandidate;
  }

  // --- standalone resolution -----------------------------------------------
  const envOverride = process.env.CINATRA_REPO_ROOT?.trim();
  if (envOverride) {
    const resolved = path.resolve(envOverride);
    if (!isCinatraRepoRoot(resolved)) {
      throw new Error(
        `CINATRA_REPO_ROOT="${envOverride}" (resolved to ${resolved}) is not a cinatra checkout ` +
          `(missing pnpm-workspace.yaml or packages/migrations/package.json). Point it at the root of a cloned cinatra repo.`,
      );
    }
    return resolved;
  }

  const fromCwd = findCinatraRepoRootUpward(process.cwd());
  if (fromCwd) {
    return fromCwd;
  }

  throw new Error(
    "This cinatra command must run from inside a cinatra checkout (it needs the repo's " +
      ".env.local, docker compose files, and migration sources). cd into your cloned cinatra " +
      "repo, or set CINATRA_REPO_ROOT=<path-to-checkout>.",
  );
}

// Resolve the migration runner from the operator's checkout (NOT bundled in the
// published thin CLI). Memoized per checkout root so repeated command paths in a
// single process don't re-resolve. Every caller already has `repoRoot` in scope
// (it comes from `getRepoRoot()` / a worktree path); a resolution failure throws
// the actionable checkout-resolve message rather than a load-time crash.
const __migrationsByRoot = new Map();
async function loadMigrations(repoRoot) {
  const key = path.resolve(repoRoot);
  let cached = __migrationsByRoot.get(key);
  if (!cached) {
    const mod = await importFromCheckout(repoRoot, "@cinatra-ai/migrations");
    cached = {
      runCoreMigrations: mod.runCoreMigrations,
      runNamespacedMigrations: mod.runNamespacedMigrations,
      isFreshCoreSchema: mod.isFreshCoreSchema,
    };
    __migrationsByRoot.set(key, cached);
  }
  return cached;
}

function buildTimestampLabel() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function sanitizeBackupFilename(value) {
  // Collapse runs of disallowed chars to a single "-", then strip leading/
  // trailing dashes via a LINEAR char-index trim. The previous `/^-+|-+$/g`
  // is an anchored greedy repetition that is polynomial-ReDoS on all-dash
  // input (CodeQL js/polynomial-redos, high) — pre-existing, surfaced here by
  // line-shift; remediated in place. Behavior is unchanged: collapse, then
  // trim only leading/trailing dashes (interior dashes preserved).
  const collapsed = String(value).trim().replace(/[^a-z0-9._-]+/gi, "-");
  let start = 0;
  let end = collapsed.length;
  while (start < end && collapsed.charCodeAt(start) === 45) start++; // 45 = "-"
  while (end > start && collapsed.charCodeAt(end - 1) === 45) end--;
  return collapsed.slice(start, end) || `cinatra-backup-${buildTimestampLabel()}${DEFAULT_BACKUP_EXTENSION}`;
}

function normalizeBackupFilename(value) {
  const sanitized = sanitizeBackupFilename(value);
  const lower = sanitized.toLowerCase();

  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz") || lower.endsWith(".sql")) {
    return sanitized;
  }

  return `${sanitized}${DEFAULT_BACKUP_EXTENSION}`;
}

function defaultBackupFilePath(repoRoot) {
  return path.join(repoRoot, DEFAULT_BACKUP_DIRECTORY, `cinatra-backup-${buildTimestampLabel()}${DEFAULT_BACKUP_EXTENSION}`);
}

function resolveBackupFilePath(repoRoot, value) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) {
    return defaultBackupFilePath(repoRoot);
  }

  if (path.isAbsolute(trimmed)) {
    return trimmed;
  }

  if (trimmed.includes("/") || trimmed.includes("\\")) {
    return path.resolve(repoRoot, trimmed);
  }

  return path.join(repoRoot, DEFAULT_BACKUP_DIRECTORY, normalizeBackupFilename(trimmed));
}

function readOptionValue(argv, flag) {
  // `--flag=value` form. Checked first so it is never silently ignored —
  // Without this form, a destructive `clone prune --slug=target --yes`
  // can fall through to the positional / current-branch slug and drop
  // the WRONG clone.
  const eqPrefix = `${flag}=`;
  const eqArg = argv.find((a) => typeof a === "string" && a.startsWith(eqPrefix));
  if (eqArg !== undefined) {
    const value = eqArg.slice(eqPrefix.length);
    if (!value) {
      throw new Error(`Missing value for ${flag}.`);
    }
    return value;
  }

  const index = argv.indexOf(flag);
  if (index === -1) {
    return null;
  }

  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${flag}.`);
  }

  return value;
}

function quoteIdentifier(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function requiredEnv(env, key) {
  const value = env[key]?.trim();
  if (!value) {
    throw new Error(`Missing ${key}. Configure it in the environment or .env.local before running the CLI.`);
  }
  return value;
}

function collectEnvironment(repoRoot) {
  const envPath = path.join(repoRoot, ".env.local");
  const fileEnv = parseEnvFile(envPath);

  return {
    ...fileEnv,
    ...process.env,
  };
}

function readConfiguredRuntimeMode(env) {
  for (const key of APP_RUNTIME_MODE_ENV_KEYS) {
    if (typeof env[key] === "string" && env[key].trim().length > 0) {
      return normalizeRuntimeMode(env[key]);
    }
  }

  return "development";
}

// cinatra-cli#146: decide whether a host dev-start (`cinatra instance start` →
// `pnpm dev`) is allowed for a checkout, from its RAW .env.local values. This is
// the pure, spawn-free decision seam behind the fail-closed prod refusal.
//
// Fail-CLOSED development allowlist: production runs the pinned published release
// image (production-runtime contract), never a host `pnpm dev`. Host dev-start is
// allowed ONLY for a checkout with NO explicit mode key (the historical dev
// default, dev-start byte-for-byte unchanged) or one that clearly names a
// development runtime (isDevelopmentModeValue — which also covers a demo install,
// whose runtime mode is development). Everything else — production in any spelling,
// or an unrecognized value — refuses. Callers MUST pass the RAW file values
// (parseEnvFile), never a process.env overlay, so a shell
// `CINATRA_RUNTIME_MODE=development` override cannot coax a real production
// checkout into a host dev boot — mirroring the `runDevRefresh` raw-file guard.
export function evaluateHostDevStartMode(fileEnv = {}) {
  const fileMode = APP_RUNTIME_MODE_ENV_KEYS.map((key) =>
    typeof fileEnv?.[key] === "string" ? fileEnv[key].trim() : "",
  ).find((value) => value.length > 0);
  // Fail-CLOSED allowlist: allow host dev-start ONLY for a checkout with no
  // explicit mode (the historical dev default, dev-start unchanged) or one that
  // clearly names a development runtime. Everything else — production in any
  // spelling, or an unrecognized value — refuses, so a real production checkout
  // can never host-boot `pnpm dev`, regardless of comment/quote punctuation.
  if (!fileMode || isDevelopmentModeValue(fileMode)) {
    return { allowed: true, mode: "development", fileMode: fileMode ?? null };
  }
  return { allowed: false, mode: "production", fileMode };
}

// I/O wrapper for the guard above: reads the checkout's RAW .env.local and, for a
// production-mode checkout, throws the shared image-lifecycle guidance (exiting
// nonzero). A missing file or a non-production mode is allowed, so dev/demo
// `instance start`/`restart` is unchanged.
function assertHostDevStartAllowed(repoRoot) {
  const envPath = path.join(repoRoot, ".env.local");
  const fileEnv = existsSync(envPath) ? parseEnvFile(envPath) : {};
  const decision = evaluateHostDevStartMode(fileEnv);
  if (!decision.allowed) {
    throw new Error(
      [
        `Refusing to start a host dev server: ${envPath} is a production-mode checkout ` +
          `(CINATRA_RUNTIME_MODE=${decision.fileMode}). A host \`pnpm dev\` is not a supported ` +
          "production runtime.",
        ...prodRuntimeGuidanceLines({ indent: "  " }),
      ].join("\n"),
    );
  }
}

// Lazy `pg` (the command-routing contract). `pg` is a CJS module; under some loaders its
// namespace exposes `Client` on `.default`, under others on the namespace
// itself — normalize before reading `.Client`. Memoized so repeated DB
// operations in one process pay the import cost once.
let __pgClientCtor;
async function getPgClientCtor() {
  if (!__pgClientCtor) {
    const mod = await import("pg");
    const ns = mod.default ?? mod;
    __pgClientCtor = ns.Client ?? mod.Client;
    if (!__pgClientCtor) {
      throw new Error("cinatra: failed to load the pg Client constructor.");
    }
  }
  return __pgClientCtor;
}

async function createClient(connectionString) {
  const Client = await getPgClientCtor();
  return new Client({
    connectionString,
  });
}

/** Run a user-facing step with inherited output: bounded from its spawn by
 *  `timeoutMs` (the step class, 60 min, as install.mjs's `runOrThrow`). At the
 *  bound the command's process group is ended, or, when a stdio is a
 *  terminal, only the command itself (child-bound-watchdog.mjs). Success is exit status 0
 *  only; a timeout throws `fallbackError` with the named failure (code
 *  CHILD_TIMEOUT), and a spawn error or a signal throws `fallbackError` with
 *  its reason. */
function runCommandOrThrow(command, args, fallbackError, { timeoutMs = boundFor("step"), ...options } = {}) {
  const result = spawnBounded(spawnSync, command, args, { stdio: "inherit", env: process.env, ...options }, timeoutMs);
  if (childTimedOut(result)) {
    const err = new Error(`${fallbackError} (${childTimeoutError(command, args, timeoutMs).message})`);
    err.code = "CHILD_TIMEOUT";
    throw err;
  }
  if (result.error) throw new Error(`${fallbackError} (${result.error.message})`);
  if (childResultRefused(result)) throw new Error(`${fallbackError} (killed by ${result.signal ?? "a signal"})`);
  if (result.status !== 0) throw new Error(fallbackError);
}

/** True iff `command <args>` exits 0. The probe is bounded from its spawn
 *  (the read class, 60 s); a probe that outlives its bound is a named throw
 *  (code CHILD_TIMEOUT), never "not installed". */
function commandExists(command, args = ["--version"], { timeoutMs = boundFor("read") } = {}) {
  const result = spawnBounded(spawnSync, command, args, { stdio: "ignore", env: process.env }, timeoutMs);
  if (childTimedOut(result)) throw childTimeoutError(command, args, timeoutMs);
  return !childResultRefused(result) && result.status === 0;
}

// An EXACT pnpm version pin, per the semver grammar (numeric identifiers carry
// no leading zeros; a prerelease is dot-separated identifiers, never empty), plus
// Corepack's optional `+<integrity>` suffix. Anchored, so nothing beyond a
// version can ride along into the argv handed to `npm exec`.
const PNPM_PIN_RE =
  /^pnpm@((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?)(?:\+[0-9A-Za-z.-]+)?$/;

// The checkout's OWN pinned pnpm, in a spec `npm exec` can resolve.
//
// `packageManager` is Corepack's format — `<name>@<version>` with an OPTIONAL
// `+<integrity>` suffix (cinatra pins `pnpm@11.1.2+sha512.…`). npm has no such
// spec, so the suffix is stripped. Deliberately conservative: only a well-formed
// **pnpm** pin yields a spec — a yarn/npm pin, a range, a missing field or an
// unreadable manifest returns null, and the caller keeps its previous behavior.
function readPinnedPnpmSpec(repoRoot) {
  if (!repoRoot) return null;
  try {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    const pin = typeof pkg.packageManager === "string" ? pkg.packageManager.trim() : "";
    const match = PNPM_PIN_RE.exec(pin);
    return match ? `pnpm@${match[1]}` : null;
  } catch {
    return null;
  }
}

// How to invoke `pnpm install` on THIS machine. Mirrors the selection in
// src/install.mjs, in strict preference order:
//
//   1. Corepack present  → `corepack pnpm install`. The canonical invocation:
//      Corepack reads `packageManager` itself, so the pin is honored exactly.
//   2. Corepack absent, bare `pnpm` on PATH → `pnpm install` (cinatra-cli#205).
//   3. Neither → `npm exec -y -- pnpm@<pin> install`, resolving the pin from the
//      checkout's own `packageManager` (cinatra-cli#207). **Node 25 removed the
//      bundled Corepack**, and on that line the `pnpm` shim Corepack used to
//      provide is gone with it — so "neither tool" is the ORDINARY state of a
//      current-Node host, not an exotic one. npm ships with every Node line, so
//      this tier always exists, and going through the pin keeps the install as
//      reproducible as tier 1.
//
// Only when the pin cannot be read (or npm is somehow absent) does this fall
// back to attempting the canonical `corepack pnpm install`, so the loud failure
// still names the command to enable — the pre-existing degradation.
//
// `repoRoot` is what carries the pin; a caller that has no checkout in hand can
// omit it and keeps exactly the tier-1/tier-2 behavior it had before.
// `frozenLockfile` appends `--frozen-lockfile` on EVERY tier. It is how
// `cinatra install --frozen-lockfile` reaches the SECOND dependency install of
// its own run: the install spawns `instance setup <mode>`, and that child
// re-links the workspace after its extension sync / prod acquisition. Without
// it here, a run that asked for a frozen install could still rewrite the
// tracked lockfile from inside the child. Default false — every other caller
// (`update`, `instance refresh`, the standalone re-link) keeps its plain
// install byte for byte.
function resolvePnpmInstallInvocation({
  exists = commandExists,
  repoRoot = null,
  readPin = readPinnedPnpmSpec,
  frozenLockfile = false,
} = {}) {
  const extra = frozenLockfile ? ["--frozen-lockfile"] : [];
  const suffix = frozenLockfile ? " --frozen-lockfile" : "";
  if (exists("corepack", ["--version"])) {
    return {
      command: "corepack",
      args: ["pnpm", "install", ...extra],
      label: `corepack pnpm install${suffix}`,
    };
  }
  if (exists("pnpm", ["--version"])) {
    return { command: "pnpm", args: ["install", ...extra], label: `pnpm install${suffix}` };
  }
  const spec = repoRoot ? readPin(repoRoot) : null;
  if (spec && exists("npm", ["--version"])) {
    return {
      command: "npm",
      args: ["exec", "-y", "--", spec, "install", ...extra],
      label: `npm exec -y -- ${spec} install${suffix}`,
      pinned: spec,
    };
  }
  return {
    command: "corepack",
    args: ["pnpm", "install", ...extra],
    label: `corepack pnpm install${suffix}`,
  };
}

function createTempDirectory(prefix) {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

function removePathIfExists(targetPath) {
  rmSync(targetPath, { recursive: true, force: true });
}

/** Poll a compose service's own readiness command until it exits 0. Each
 *  probe is bounded from its spawn (the probe class, 15 s): a probe that
 *  hangs, times out or dies by a signal is a failed attempt, never ready.
 *  The 1 s pause between attempts is `pauseSync` (child-bound.mjs): kept in
 *  this thread with no child, so it never ends early. */
function waitForService(repoRoot, service, readyCommand, readyArgs, label, maxAttempts = 30) {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const result = spawnBounded(
      spawnSync,
      "docker",
      ["compose", "exec", "-T", service, ...readyCommand, ...readyArgs],
      { stdio: "ignore", cwd: repoRoot },
      boundFor("probe"),
    );
    if (!childResultRefused(result) && result.status === 0) {
      return;
    }
    pauseSync(1);
  }
  throw new Error(`${label} did not become ready within ${maxAttempts} seconds.`);
}

function waitForPostgres(repoRoot) {
  waitForService(repoRoot, "postgres", ["pg_isready", "-U", "postgres"], [], "Postgres");
}

function waitForRedis(repoRoot) {
  waitForService(repoRoot, "redis", ["redis-cli", "ping"], [], "Redis");
}

/** Poll nango's health endpoint until curl exits 0. The 2 s pause between
 *  attempts is `pauseSync` (child-bound.mjs): kept in this thread with no
 *  child, so it never ends early (cinatra-cli#306). */
function waitForNango(repoRoot, maxAttempts = 60) {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const response = spawnSync("curl", ["-sf", "http://127.0.0.1:3003/health"], {
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 3000,
      });
      if (response.status === 0) {
        return;
      }
    } catch {
      // ignore
    }
    pauseSync(2);
  }
  throw new Error(`Nango server did not become ready within ${maxAttempts * 2} seconds.`);
}

/**
 * cinatra-cli#211 — once the local stack is up, reconcile this checkout's
 * `NANGO_SECRET_KEY` against the environment key nango-server seeded into
 * nango-db (the only value it authenticates; a fresh install never had one, so
 * every Nango-backed connector save 401'd). Mints when absent, heals a malformed
 * value, and NEVER rotates a valid one — see src/nango-secret-key.mjs.
 *
 * `adoptDivergent` is passed ONLY by `reset --full`, which just destroyed the
 * nango volume — see the planner's contract.
 *
 * Non-fatal by contract: the reconcile never throws, and an unexpected throw is
 * still contained here rather than failing a refresh/reset that otherwise worked.
 */
function reconcileNangoSecretKey(repoRoot, { adoptDivergent = false } = {}) {
  try {
    return ensureNangoSecretKey({
      envPath: path.join(repoRoot, ".env.local"),
      transport: createComposeNangoDbTransport({ cwd: repoRoot }),
      adoptDivergent,
    });
  } catch (err) {
    console.log(
      `  ⚠ Could not reconcile NANGO_SECRET_KEY (${err instanceof Error ? err.message : err}) — ` +
        "Nango-backed connectors may fail with HTTP 401 until it is set.",
    );
    return null;
  }
}

function flushRedis(repoRoot) {
  const result = spawnSync("docker", ["compose", "exec", "-T", "redis", "redis-cli", "FLUSHALL"], {
    stdio: "inherit",
    cwd: repoRoot,
  });
  if (result.status !== 0) {
    console.log("Warning: Could not flush Redis. Is the Redis container running?");
  }
}

function cleanBuildArtifacts(repoRoot) {
  for (const dir of [".next", "generated"]) {
    const fullPath = path.join(repoRoot, dir);
    if (existsSync(fullPath)) {
      rmSync(fullPath, { recursive: true, force: true });
      console.log(`  Removed ${dir}/`);
    }
  }
}

// ---------------------------------------------------------------------------
// cinatra-cli#105 — HEAD-stamped `.next` auto-clean for the dev-main lifecycle.
//
// A stale Next.js/Turbopack `.next` build cache can keep serving OLD client
// chunks after the app checkout is synced to a newer HEAD (the documented
// remedy in the app repo is `rm -rf .next && pnpm dev`). These helpers move
// that remedy into `instance start` / `restart`: stamp the full HEAD sha that
// `.next` was built against, and on the next start/restart purge `.next` iff the
// checkout HEAD has moved since (or an explicit `--clean` is passed). Detecting
// staleness at the single choke point every start passes through covers
// `cinatra update`, `cinatra install`, AND a manual `git pull` uniformly.
//
// Scope is `.next` ONLY — deliberately NOT `cleanBuildArtifacts` (which also
// drops top-level `generated/`, not proven safe to remove on an ordinary dev
// start). The stamp lives INSIDE `.next` so any purge — ours, `--clean`, or a
// manual `rm -rf .next` — clears it, so a rebuild always re-stamps from scratch.
// ---------------------------------------------------------------------------

// Marker file, inside `.next`, holding the full HEAD sha `.next` was built at.
const NEXT_BUILD_HEAD_STAMP = ".cinatra-build-head";

function nextBuildDir(repoRoot) {
  return path.join(repoRoot, ".next");
}

function nextBuildStampPath(repoRoot) {
  return path.join(nextBuildDir(repoRoot), NEXT_BUILD_HEAD_STAMP);
}

// Full HEAD sha of the checkout, or null when it cannot be resolved (not a git
// checkout / git unavailable). Pure read — never mutates the repo.
function readCheckoutHeadSha(repoRoot) {
  const res = spawnSync("git", ["-C", repoRoot, "rev-parse", "HEAD"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (res.status !== 0) return null;
  const sha = (res.stdout ?? "").trim();
  return /^[0-9a-f]{40}$/i.test(sha) ? sha : null;
}

// The HEAD sha `.next` was last built against, or null if unstamped/unreadable.
function readNextBuildStamp(repoRoot) {
  const stampPath = nextBuildStampPath(repoRoot);
  if (!existsSync(stampPath)) return null;
  try {
    const sha = readFileSync(stampPath, "utf8").trim();
    return /^[0-9a-f]{40}$/i.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

// Remove ONLY `.next` (never `generated/`). Idempotent; no-op when absent.
// Returns true when a `.next` was actually removed.
function cleanNextBuildCache(repoRoot) {
  const dir = nextBuildDir(repoRoot);
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

// Record the current HEAD as the sha `.next` was built at. No-op unless `.next`
// exists (the marker is written INTO it so a later purge clears it). Best-effort
// — a missing stamp only costs one extra auto-clean on the next start.
function stampNextBuildHead(repoRoot) {
  if (!existsSync(nextBuildDir(repoRoot))) return;
  const sha = readCheckoutHeadSha(repoRoot);
  if (!sha) return;
  try {
    writeFileSync(nextBuildStampPath(repoRoot), `${sha}\n`, { mode: 0o600 });
  } catch {
    /* best-effort */
  }
}

// Decide whether `.next` is stale relative to the checkout HEAD:
//   - no `.next`              → nothing to clean            → { stale:false }
//   - HEAD unresolvable       → cannot prove staleness      → { stale:false }
//   - stamp absent OR != HEAD → the source moved since build → { stale:true }
//   - stamp == HEAD           → fresh                       → { stale:false }
function evaluateNextStaleness(repoRoot) {
  if (!existsSync(nextBuildDir(repoRoot))) {
    return { stale: false, reason: "no-next", currentHead: null, stampedHead: null };
  }
  const currentHead = readCheckoutHeadSha(repoRoot);
  if (!currentHead) {
    return { stale: false, reason: "head-unresolved", currentHead: null, stampedHead: null };
  }
  const stampedHead = readNextBuildStamp(repoRoot);
  if (stampedHead == null) {
    return { stale: true, reason: "unstamped", currentHead, stampedHead: null };
  }
  if (stampedHead !== currentHead) {
    return { stale: true, reason: "head-moved", currentHead, stampedHead };
  }
  return { stale: false, reason: "fresh", currentHead, stampedHead };
}

// Parse the `.next` clean directive from an `instance start|restart` argv:
//   `--clean`    → "force" (purge unconditionally)
//   `--no-clean` → "off"   (suppress the HEAD-moved auto-purge)
//   neither      → "auto"  (purge only when the checkout HEAD moved)
// `--clean` and `--no-clean` together are contradictory and rejected.
function parseNextCleanDirective(argv) {
  const list = Array.isArray(argv) ? argv : [];
  const force = list.includes("--clean");
  const suppress = list.includes("--no-clean");
  if (force && suppress) {
    throw new Error("`--clean` and `--no-clean` are mutually exclusive.");
  }
  return force ? "force" : suppress ? "off" : "auto";
}

// Apply the clean directive right before a dev-main (re)start, once no managed
// server holds `.next` (the caller guarantees stop-first / not-running). Prints
// what it did. Never throws for the "already absent" case.
function applyNextCleanBeforeStart(repoRoot, directive) {
  if (directive === "off") return;
  if (directive === "force") {
    console.log(
      cleanNextBuildCache(repoRoot)
        ? "  Cleaned .next (forced by --clean)."
        : "  .next already absent (--clean requested; nothing to remove).",
    );
    return;
  }
  // "auto" — purge only when the checkout HEAD moved since `.next` was built.
  const { stale, reason } = evaluateNextStaleness(repoRoot);
  if (!stale) return;
  cleanNextBuildCache(repoRoot);
  console.log(
    reason === "head-moved"
      ? "  Checkout HEAD moved since .next was built — cleaned stale .next before starting."
      : "  .next was not HEAD-stamped — cleaned it to avoid serving stale client chunks.",
  );
}

// `instance reset --full`: DESTRUCTIVE — the dependency tree is removed before
// the install runs, so the install command must be one that actually exists on
// this host. A hardcoded bare `pnpm install` deleted node_modules and then
// failed on any host without pnpm on PATH — which on Node 25, where Corepack
// (and with it Corepack's `pnpm` shim) is no longer bundled, is the ORDINARY
// state (cinatra-cli#207). The removal is done in-process rather than through
// `sh -c` so the two halves cannot be reordered or word-split.
// The reset path's dependency install. This site has always invoked BARE pnpm;
// that is preserved exactly while a pnpm is on PATH, so nothing about the
// current Node line moves. Only when pnpm is absent does it fall through to the
// shared selection.
function resolveResetInstallInvocation({ repoRoot, exists = commandExists } = {}) {
  return exists("pnpm", ["--version"])
    ? { command: "pnpm", args: ["install"], label: "pnpm install" }
    : resolvePnpmInstallInvocation({ repoRoot, exists });
}

// FAIL CLOSED, and fail EARLY. `instance reset --full` tears the docker stack
// down WITH ITS VOLUMES, cleans build artifacts, and deletes node_modules —
// all before it reinstalls. If no install command can exist on this host, the
// reset would leave an instance with neither its data nor its dependencies. So
// prove the installer is runnable BEFORE the first destructive step, not at the
// install itself. Only one invocation can be returned unproven — the canonical
// corepack degradation — so that is exactly what this refuses (cinatra-cli#207).
function assertResetInstallPossible({ repoRoot, exists = commandExists } = {}) {
  const invocation = resolveResetInstallInvocation({ repoRoot, exists });
  if (invocation.command !== "corepack" || exists("corepack", ["--version"])) return invocation;
  throw new Error(
    `Refusing to run a full reset: nothing on this host could reinstall dependencies for ${repoRoot} ` +
      `afterwards. Corepack is not installed (Node 25 no longer bundles it), pnpm is not on PATH, and this ` +
      `checkout declares no exact pnpm \`packageManager\` pin to run through \`npm exec\`. Install pnpm ` +
      `(\`npm install -g pnpm\`), or add a \`"packageManager": "pnpm@<version>"\` pin to the checkout, then ` +
      `re-run. Nothing has been torn down.`,
  );
}

function reinstallDependencies(repoRoot, { spawn = spawnSync, exists = commandExists, rm = rmSync } = {}) {
  // Re-asserted here too: this function is what actually deletes the tree, so it
  // must be safe to call on its own, not only via the guarded reset path.
  const invocation = assertResetInstallPossible({ repoRoot, exists });
  for (const dir of ["node_modules", ".pnpm-store"]) {
    rm(path.join(repoRoot, dir), { recursive: true, force: true });
  }
  console.log("  Removed node_modules/ and .pnpm-store/");
  const result = spawn(invocation.command, invocation.args, {
    stdio: "inherit",
    cwd: repoRoot,
  });
  if (result.status !== 0) {
    throw new Error(`Failed to reinstall dependencies (${invocation.label}).`);
  }
}

// ===========================================================================
// Execution plane — install/update/doctor modes + L0 image lifecycle
// (cinatra-cli#174, exec-plane S4; epic cinatra-ai/cinatra#1705)
// ===========================================================================
//
// The CLI lifecycle layer over the MERGED core activation (cinatra#2144 S1b +
// cinatra#2143 slice B). The pure decision/argv logic lives in
// `execution-mode.mjs` (unit-tested without a docker daemon, and carrying the
// grounding citation for every env key); the docker / HTTP / postgres
// orchestration lives here.
//
// TWO STORES, BOTH REQUIRED — this is the whole reason #174 exists:
//   1. `.env.local`  — the rollout flag, broker URL + secret, service token,
//      provenance key and L0 image ref. Exactly the keys the merged activation
//      reads; nothing invented.
//   2. the instance DATABASE — the placement MODE lives in the platform
//      metadata store under `connector_config:execution_plane`, because
//      `readExecutionPlaneSettings()` is what the boot phase consults. An
//      instance with perfect env and no settings row boots `disabled`.
//
// SECRET DISCIPLINE: minted secrets go straight into `.env.local`. Nothing here
// ever prints one — status/doctor report presence, never a value.

const EXECUTION_PROBE_TIMEOUT_MS = 20000;
const EXECUTION_HTTP_TIMEOUT_MS = 5000;

/** Mint a loop-owned internal secret (64 hex chars). Never logged. */
function mintExecutionSecret() {
  return randomBytes(32).toString("hex");
}

// Read-only docker capture (never inherits stdio into the terminal).
function executionDockerCapture(args, { cwd } = {}) {
  const r = spawnSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: EXECUTION_PROBE_TIMEOUT_MS,
    ...(cwd ? { cwd } : {}),
  });
  return {
    status: r.status,
    stdout: (r.stdout ?? "").trim(),
    stderr: (r.stderr ?? "").trim(),
    timedOut: r.error?.code === "ETIMEDOUT" || r.signal === "SIGTERM",
    error: r.error,
  };
}

/** The resolved image Id of a present L0 image, or null. */
function resolveL0Digest(imageRef) {
  let args;
  try {
    args = l0DigestInspectArgs(imageRef); // throws on an unsafe ref
  } catch {
    return null; // a hand-edited invalid ref ⇒ reported degraded, never a crash
  }
  const r = executionDockerCapture(args);
  if (r.status !== 0) return null;
  return parseInspectedDigest(r.stdout);
}

/** The registry RepoDigests of a present image (empty for a local build). */
function resolveL0RepoDigests(imageRef) {
  let args;
  try {
    args = l0RepoDigestsInspectArgs(imageRef);
  } catch {
    return [];
  }
  const r = executionDockerCapture(args);
  return r.status === 0 ? parseRepoDigests(r.stdout) : [];
}

/**
 * Run the CLI's mirror of the BOOT HANDSHAKE: one hardened container over the
 * L0 image running `printf cinatra-exec-handshake`, judged by the boot phase's
 * own predicate (exit 0, exited, exact stdout).
 */
function runHandshakeProbe(imageRef) {
  let args;
  try {
    args = handshakeProbeRunArgs({ imageRef, name: `cinatra-cli-handshake-${process.pid}` });
  } catch (err) {
    return { probe: { ok: false, reason: `unsafe image reference: ${err.message}` }, wallMs: null };
  }
  const startedAt = Date.now();
  const r = executionDockerCapture(args);
  const wallMs = Date.now() - startedAt;
  const probe = evaluateHandshakeProbe({
    ran: r.error === undefined || r.status !== null,
    exitCode: r.status,
    stdout: r.stdout,
    timedOut: r.timedOut,
  });
  if (!probe.ok && r.stderr) probe.reason = `${probe.reason} (${r.stderr.slice(0, 160)})`;
  return { probe, wallMs };
}

// A bounded HTTP GET; true only on a 2xx (reachable-but-broken is not healthy).
async function executionHttpOk(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EXECUTION_HTTP_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** The broker health URL for a configured base. */
function brokerHealthUrl(brokerUrl) {
  const u = new URL(String(brokerUrl));
  u.search = "";
  u.hash = "";
  u.pathname = `${u.pathname.replace(/\/+$/, "")}/health`;
  return u.toString();
}

// ---------------------------------------------------------------------------
// The two stores
// ---------------------------------------------------------------------------

/** Apply execution env upserts to `.env.local` (create-less; install owns creation). */
function applyExecutionEnvUpserts(repoRoot, upserts) {
  if (!upserts || upserts.length === 0) return false;
  const envPath = path.join(repoRoot, ".env.local");
  if (!existsSync(envPath)) return false;
  writeFileSync(envPath, applyEnvUpsertsToBody(readFileSync(envPath, "utf8"), upserts));
  return true;
}

/**
 * Read the persisted execution-plane SETTINGS row the boot phase consults.
 * Returns `{ settings, readable }` — an unreachable DB is reported honestly
 * rather than silently defaulting to `disabled` (which would make `doctor`
 * claim the instance is inert when it may not be).
 */
async function readExecutionSettingsRow(env) {
  const connectionString = env.SUPABASE_DB_URL;
  const schemaName = env.SUPABASE_SCHEMA?.trim() || "cinatra";
  if (!connectionString) {
    return { settings: normalizeExecutionSettings(null), readable: false };
  }
  let client;
  try {
    client = await createClient(connectionString);
    await client.connect();
    const raw = await readMetadataValue(client, schemaName, EXECUTION_SETTINGS_METADATA_KEY, null);
    return { settings: normalizeExecutionSettings(raw), readable: true, present: raw !== null };
  } catch {
    return { settings: normalizeExecutionSettings(null), readable: false };
  } finally {
    if (client) await client.end().catch(() => {});
  }
}

/** Persist the execution-plane settings row (the mode the boot phase reads). */
async function writeExecutionSettingsRow(env, settings) {
  const connectionString = env.SUPABASE_DB_URL;
  const schemaName = env.SUPABASE_SCHEMA?.trim() || "cinatra";
  if (!connectionString) {
    throw new Error(
      "Cannot persist the execution-plane mode: SUPABASE_DB_URL is not configured for this instance. The MODE lives " +
        `in the instance database (metadata key \`${EXECUTION_SETTINGS_METADATA_KEY}\`), not in .env.local — an ` +
        "env-only write would leave the boot phase reading the default `disabled`.",
    );
  }
  const client = await createClient(connectionString);
  try {
    await client.connect();
    await writeMetadataValue(client, schemaName, EXECUTION_SETTINGS_METADATA_KEY, settings);
  } finally {
    await client.end().catch(() => {});
  }
}

/** Read the CLI-owned image pin record (never read by the app). */
function readExecutionPinRecord(repoRoot) {
  const file = path.join(repoRoot, PIN_RECORD_REL);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** Record the acquired image pin so `doctor` can detect drift since acquisition. */
function writeExecutionPinRecord(repoRoot, record) {
  const file = path.join(repoRoot, PIN_RECORD_REL);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ ...record, recordedAt: new Date().toISOString() }, null, 2)}\n`);
}

// ---------------------------------------------------------------------------
// L0 image lifecycle — pull / verify / prune
// ---------------------------------------------------------------------------

/**
 * Acquire the L0 image for a mode: local-dev BUILDS from the checkout
 * Dockerfile, remote PULLS the digest pin, disabled SKIPS. Records the resolved
 * digest as the pin.
 */
function acquireL0Image({ repoRoot, executionMode, imageRef = null, log = console.log }) {
  const dockerfileAbs = path.join(repoRoot, L0_DOCKERFILE_REL);
  const plan = planImageAcquisition({ executionMode, imageRef, dockerfileExists: existsSync(dockerfileAbs) });
  if (plan.action === "skip") {
    log(`  Sandbox image: skipped (${plan.reason})`);
    return { action: "skip", imageRef: null, digest: null };
  }
  if (plan.action === "pull") {
    log(`  Sandbox image: pulling digest-pinned ${plan.imageRef}…`);
    runCommandOrThrow("docker", l0PullArgs(plan.imageRef), `Failed to pull the sandbox L0 image ${plan.imageRef}.`, {
      cwd: repoRoot,
    });
    const digest = resolveL0Digest(plan.imageRef);
    log(`  Sandbox image: pulled${digest ? ` (${digest.slice(0, 19)}…)` : ""}.`);
    return { action: "pull", imageRef: plan.imageRef, digest };
  }
  const buildContextAbs = path.join(repoRoot, L0_BUILD_CONTEXT_REL);
  log(`  Sandbox image: building ${plan.imageRef} from ${L0_DOCKERFILE_REL}…`);
  runCommandOrThrow(
    "docker",
    l0BuildArgs({ imageRef: plan.imageRef, dockerfile: dockerfileAbs, buildContext: buildContextAbs }),
    "Failed to build the sandbox L0 image.",
    { cwd: repoRoot },
  );
  const digest = resolveL0Digest(plan.imageRef);
  if (!digest) throw new Error("Built the sandbox L0 image but could not resolve its digest for the pin record.");
  log(`  Sandbox image: built ${plan.imageRef} (digest ${digest.slice(0, 19)}… recorded).`);
  return { action: "build", imageRef: plan.imageRef, digest };
}

/** `cinatra instance execution image pull` — acquire + record the pin. */
async function runExecutionImagePull(rest) {
  const repoRoot = getRepoRoot();
  const envPath = path.join(repoRoot, ".env.local");
  const fileEnv = existsSync(envPath) ? parseEnvFile(envPath) : {};
  const cfg = readExecutionEnv(fileEnv);
  const flags = parseExecutionModeFlags(rest);
  const { settings } = await readExecutionSettingsRow(fileEnv);

  const mode = flags.mode ?? (settings.mode === "disabled" ? "local-dev" : settings.mode);
  if (mode === "disabled") {
    console.log("Execution mode is `disabled` — nothing to acquire. Pass --execution-mode=local-dev|remote to change it.");
    return;
  }
  const imageRef = flags.imageRef ?? cfg.imageRef;
  const acquired = acquireL0Image({ repoRoot, executionMode: mode, imageRef, log: console.log });
  if (acquired.digest) {
    writeExecutionPinRecord(repoRoot, { mode, imageRef: acquired.imageRef, digest: acquired.digest, action: acquired.action });
  }
  console.log(`✓ L0 image ready (${acquired.action}); pin recorded in ${PIN_RECORD_REL}.`);
}

/**
 * `cinatra instance execution image verify` — prove the image the instance is
 * configured to run is present, matches its recorded pin, and can actually run
 * the boot handshake command under the hardened profile.
 */
async function runExecutionImageVerify(rest) {
  const strict = rest.includes("--strict");
  const repoRoot = getRepoRoot();
  const envPath = path.join(repoRoot, ".env.local");
  const fileEnv = existsSync(envPath) ? parseEnvFile(envPath) : {};
  const cfg = readExecutionEnv(fileEnv);
  const { settings } = await readExecutionSettingsRow(fileEnv);
  const ref = effectiveImageRef(cfg.imageRef);
  const pin = readExecutionPinRecord(repoRoot);

  const resolved = resolveL0Digest(ref);
  const repoDigests = resolved ? resolveL0RepoDigests(ref) : [];
  const imageCheck = classifyL0Image({
    mode: settings.mode,
    imageRef: cfg.imageRef,
    resolvedDigest: resolved,
    recordedDigest: pin?.digest ?? null,
    repoDigests,
  });

  console.log(`L0 sandbox image verification (mode: ${settings.mode}, ref: ${ref}):`);
  printExecutionCheck(imageCheck);

  if (resolved) {
    const { probe, wallMs } = runHandshakeProbe(ref);
    printExecutionCheck(
      classifyHandshakeStatus({
        mode: settings.mode,
        imagePresent: true,
        probe,
        imageDigest: resolved,
        wallMs,
      }),
    );
    if (strict && !probe.ok) process.exitCode = 1;
  } else if (strict) {
    process.exitCode = 1;
  }
}

/**
 * `cinatra instance execution image prune` — reap SUPERSEDED L0 images.
 * Read-only plan unless `--yes`. Never `-f`: an image backing a live sandbox
 * container must win over the prune.
 */
async function runExecutionImagePrune(rest) {
  const repoRoot = getRepoRoot();
  const envPath = path.join(repoRoot, ".env.local");
  const fileEnv = existsSync(envPath) ? parseEnvFile(envPath) : {};
  const cfg = readExecutionEnv(fileEnv);
  const ref = effectiveImageRef(cfg.imageRef);
  const keepDigest = resolveL0Digest(ref);

  const listed = executionDockerCapture(l0ImageListArgs(L0_IMAGE_REPO));
  if (listed.status !== 0) {
    console.log(`No ${L0_IMAGE_REPO} images found (or Docker is unavailable) — nothing to prune.`);
    return;
  }
  // Images backing a RUNNING container are never candidates.
  const inUse = executionDockerCapture(["ps", "--format", "{{.Image}}"]);
  const inUseIds = inUse.status === 0 ? inUse.stdout.split("\n").map((s) => s.trim()).filter(Boolean) : [];

  const plan = planImagePrune({
    images: parseImageList(listed.stdout),
    keepDigest,
    keepRef: ref,
    inUseIds,
  });

  if (plan.remove.length === 0) {
    console.log(`Nothing to prune: ${plan.reason}`);
    return;
  }
  if (!rest.includes("--yes")) {
    console.log(`Would reap ${plan.remove.length} superseded L0 image(s) (re-run with --yes):`);
    for (const img of plan.remove) console.log(`  - ${img.ref} (${img.id.slice(0, 19)}…)`);
    console.log(`  Keeping: ${plan.keep.map((k) => k.ref).join(", ") || "(none)"}`);
    return;
  }
  let removed = 0;
  let skipped = 0;
  for (const img of plan.remove) {
    const r = executionDockerCapture(l0RemoveArgs(img.id));
    if (r.status === 0) removed += 1;
    else {
      skipped += 1;
      console.warn(`  ⚠ Could not remove ${img.ref} (in use or already gone): ${r.stderr.slice(0, 120)}`);
    }
  }
  console.log(`Reaped ${removed}/${plan.remove.length} superseded L0 image(s)${skipped ? `; ${skipped} skipped` : ""}.`);
}

// ---------------------------------------------------------------------------
// `cinatra instance execution set-mode` — the update path for the mode choice
// ---------------------------------------------------------------------------

/**
 * Switch an existing instance's execution mode, writing BOTH stores. This is
 * the `update` half of the deliverable: the same contract `install` writes, on
 * an instance that already exists.
 */
async function runExecutionSetMode(rest) {
  const repoRoot = getRepoRoot();
  const envPath = path.join(repoRoot, ".env.local");
  if (!existsSync(envPath)) {
    throw new Error("No .env.local in this checkout — run `cinatra install` (or `cinatra instance setup dev`) first.");
  }
  const fileEnv = parseEnvFile(envPath);
  const flags = parseExecutionModeFlags(rest);
  const positional = rest.find((a) => typeof a === "string" && !a.startsWith("-"));
  const mode = normalizeExecutionMode(flags.mode ?? positional ?? DEFAULT_EXECUTION_MODE);

  const current = readExecutionEnv(fileEnv);
  const { settings: currentSettings, readable } = await readExecutionSettingsRow(fileEnv);
  const alreadyProvisioned =
    current.rolloutOn || current.brokerUrl !== null || current.brokerSecretPresent || (readable && currentSettings.mode !== "disabled");

  const plan = planExecutionEnv({
    mode,
    appOrigin: resolveLocalOrigin(fileEnv),
    brokerUrl: flags.brokerUrl,
    brokerSecret: flags.brokerSecret,
    serviceToken: flags.serviceToken,
    provenanceKey: flags.provenanceKey,
    imageRef: flags.imageRef,
    sandboxNetwork: flags.sandboxNetwork,
    egressMode: flags.egressMode ?? currentSettings.egressMode,
    egressAllowlist: flags.egressAllowlist ?? currentSettings.egressAllowlist,
    alreadyProvisioned,
    mintSecret: mintExecutionSecret,
  });

  applyExecutionEnvUpserts(repoRoot, plan.upserts);
  if (plan.settings) await writeExecutionSettingsRow(fileEnv, plan.settings);

  console.log(`Execution mode set to \`${plan.mode}\`.`);
  if (plan.upserts.length > 0) {
    const written = plan.upserts.filter((u) => u.value !== null).map((u) => u.key);
    const cleared = plan.upserts.filter((u) => u.value === null).map((u) => u.key);
    if (written.length > 0) console.log(`  .env.local keys written: ${written.join(", ")}`);
    if (cleared.length > 0) console.log(`  .env.local keys cleared: ${cleared.join(", ")}`);
  }
  if (plan.minted.length > 0) {
    console.log(`  Minted internal secrets (values never printed): ${plan.minted.join(", ")}`);
  }
  if (plan.settings) console.log(`  Settings row \`${EXECUTION_SETTINGS_METADATA_KEY}\` set to mode=${plan.settings.mode}.`);
  for (const note of plan.notes) console.log(`  ${note}`);
  if (plan.mode === "local-dev") {
    console.log("  Next: `cinatra instance execution image pull`, then restart the instance so the boot handshake runs.");
  }
}

// ---------------------------------------------------------------------------
// The execution doctor — the five checks, each with an actionable message
// ---------------------------------------------------------------------------

/**
 * Probe the LIVE surface and classify. Returns the ordered check array. Every
 * non-pure boundary (docker, HTTP, the settings row) is injectable so the
 * hermetic suite can drive each induced failure without a daemon.
 */
async function gatherExecutionDoctor({
  repoRoot,
  env,
  fetchImpl = executionHttpOk,
  dockerImpl = executionDockerCapture,
  settingsImpl = readExecutionSettingsRow,
  handshakeImpl = runHandshakeProbe,
} = {}) {
  const cfg = readExecutionEnv(env);
  const { settings, readable } = await settingsImpl(env);
  const mode = settings.mode;
  const ref = effectiveImageRef(cfg.imageRef);
  const pin = repoRoot ? readExecutionPinRecord(repoRoot) : null;

  // 1 — mode detection (both stores).
  const modeCheck = classifyExecutionModeCheck({
    mode,
    rolloutOn: cfg.rolloutOn,
    rolloutRaw: cfg.rolloutRaw,
    settingsReadable: readable,
    clientReadiness: cfg.clientReadiness,
    provenanceKeyPresent: cfg.provenanceKeyPresent,
    required: cfg.required,
  });

  // 2 — broker reachability. remote → the configured broker; local-dev → the
  // app process that OWNS the in-process broker.
  let reachable = null;
  if (mode === "remote" && cfg.brokerUrl) {
    reachable = await fetchImpl(brokerHealthUrl(cfg.brokerUrl));
  } else if (mode === "local-dev") {
    reachable = await fetchImpl(`${resolveLocalOrigin(env)}/api/health`);
  }
  const brokerCheck = classifyBrokerReachability({
    mode,
    brokerUrl: cfg.brokerUrl,
    brokerSecretPresent: cfg.brokerSecretPresent,
    reachable,
  });

  // 4 — L0 image, resolved BY DIGEST (computed before 3: the handshake needs it).
  let resolvedDigest = null;
  let repoDigests = [];
  if (mode !== "disabled") {
    let inspectArgs = null;
    try {
      inspectArgs = l0DigestInspectArgs(ref);
    } catch {
      inspectArgs = null;
    }
    if (inspectArgs) {
      const r = dockerImpl(inspectArgs);
      resolvedDigest = r.status === 0 ? parseInspectedDigest(r.stdout) : null;
    }
    if (resolvedDigest) {
      const rd = dockerImpl(l0RepoDigestsInspectArgs(ref));
      repoDigests = rd.status === 0 ? parseRepoDigests(rd.stdout) : [];
    }
  }
  const imageCheck = classifyL0Image({
    mode,
    imageRef: cfg.imageRef,
    resolvedDigest,
    recordedDigest: pin?.digest ?? null,
    repoDigests,
  });

  // 3 — handshake, mirroring the boot probe.
  let probe = null;
  let wallMs = null;
  if (mode === "local-dev" && resolvedDigest) {
    ({ probe, wallMs } = handshakeImpl(ref));
  }
  const handshakeCheck = classifyHandshakeStatus({
    mode,
    imagePresent: resolvedDigest !== null,
    probe,
    imageDigest: resolvedDigest,
    wallMs,
  });

  // 5 — gateway container state.
  let networkExists = false;
  let networkInternal = false;
  let gatewayRunning = null;
  let gatewayHealthy = null;
  if (mode === "local-dev" && settings.egressMode !== "none") {
    const net = dockerImpl(networkInternalInspectArgs(cfg.sandboxNetwork));
    networkExists = net.status === 0;
    networkInternal = net.stdout.trim() === "true";
    const gw = dockerImpl(containerRunningArgs(GATEWAY_CONTAINER_NAME));
    gatewayRunning = gw.status === 0 && gw.stdout.length > 0;
    if (gatewayRunning) {
      const portMap = dockerImpl(["port", GATEWAY_CONTAINER_NAME, String(GATEWAY_ADMIN_PORT)]);
      const firstMap = portMap.status === 0 ? (portMap.stdout.split("\n")[0] || "").trim() : "";
      const hostPort = firstMap.match(/:(\d+)$/);
      gatewayHealthy = hostPort ? await fetchImpl(`http://127.0.0.1:${hostPort[1]}${GATEWAY_HEALTH_PATH}`) : false;
    }
  }
  const gatewayCheck = classifyGatewayContainer({
    mode,
    egressMode: settings.egressMode,
    networkExists,
    networkInternal,
    gatewayRunning,
    gatewayHealthy,
    appRunning: mode === "local-dev" ? reachable : null,
    sandboxNetwork: cfg.sandboxNetwork,
  });

  return [modeCheck, brokerCheck, handshakeCheck, imageCheck, gatewayCheck];
}

// Render one execution check. healthy ✓ / degraded ⚠ / disabled ○.
function printExecutionCheck(c) {
  const glyph = c.verdict === "healthy" ? "✓" : c.verdict === "disabled" ? "○" : "⚠";
  console.log(`  ${glyph} [${c.verdict.toUpperCase()}] ${c.label}: ${c.detail}`);
  if (c.verdict === "degraded" && c.remediation) console.log(`        ↳ ${c.remediation}`);
}

/**
 * `cinatra instance execution doctor` — the execution-plane self-check.
 * `--strict` exits non-zero on any degraded check.
 */
async function runExecutionDoctor(rest) {
  const repoRoot = getRepoRoot();
  const envPath = path.join(repoRoot, ".env.local");
  const env = existsSync(envPath) ? parseEnvFile(envPath) : {};
  const strict = rest.includes("--strict");

  const checks = await gatherExecutionDoctor({ repoRoot, env });
  const { counts, overall } = summarizeExecutionDoctor(checks);
  const { settings } = await readExecutionSettingsRow(env);

  console.log(`Cinatra execution-plane self-check (mode: ${settings.mode}):`);
  for (const c of checks) printExecutionCheck(c);
  console.log(
    `  Summary: ${counts.healthy} healthy, ${counts.degraded} degraded, ${counts.disabled} disabled — overall ${overall.toUpperCase()}.`,
  );
  if (strict && counts.degraded > 0) process.exitCode = 1;
}

/** `cinatra instance execution status` — read-only posture. Never prints a secret. */
async function runExecutionStatus(rest) {
  void rest;
  const repoRoot = getRepoRoot();
  const envPath = path.join(repoRoot, ".env.local");
  const env = existsSync(envPath) ? parseEnvFile(envPath) : {};
  const cfg = readExecutionEnv(env);
  const { settings, readable } = await readExecutionSettingsRow(env);
  const ref = effectiveImageRef(cfg.imageRef);
  const pin = readExecutionPinRecord(repoRoot);

  console.log("Cinatra execution-plane status:");
  console.log(`  Mode (settings row):  ${readable ? settings.mode : "unknown (settings row unreadable)"}`);
  console.log(`  Rollout flag:         ${cfg.rolloutOn ? `${ROLLOUT_ENV_KEY}=on` : `${ROLLOUT_ENV_KEY} unset — no boot phase exists`}`);
  console.log(`  Client config:        ${cfg.clientReadiness.state}${cfg.clientReadiness.reason ? ` (${cfg.clientReadiness.reason})` : ""}`);
  // Redact any hand-edited `user:password@` before display (the write path
  // refuses one, but `.env.local` is an operator-editable file).
  console.log(`  Broker URL:           ${cfg.brokerUrl ? redactUrlCredentials(cfg.brokerUrl) : "(unset)"}`);
  // Presence only — SECRET_EXECUTION_ENV_KEYS values are never rendered.
  console.log(
    `  Secrets present:      ${SECRET_EXECUTION_ENV_KEYS.map((k) => {
      const present =
        (k === "EXECUTION_BROKER_SECRET" && cfg.brokerSecretPresent) ||
        (k === "EXECUTION_BROKER_SERVICE_TOKEN" && cfg.serviceTokenPresent) ||
        (k === "EXECUTION_ENVIRONMENT_PROVENANCE_KEY" && cfg.provenanceKeyPresent);
      return `${k}=${present ? "set" : "MISSING"}`;
    }).join(", ")}`,
  );
  console.log(`  Egress tier:          ${settings.egressMode}${settings.egressAllowlist.length ? ` (${settings.egressAllowlist.join(", ")})` : ""}`);
  console.log(`  L0 image:             ${ref}${resolveL0Digest(ref) ? " (present)" : " (not present)"}`);
  console.log(`  Recorded pin:         ${pin?.digest ?? "(none recorded)"}`);
  console.log(`  Sandbox network:      ${cfg.sandboxNetwork}`);
  if (settings.mode === "disabled") {
    console.log("  The execution plane is disabled — models stay usable; nothing is provisioned on this host.");
  }
}

/** `cinatra instance execution gc` — reap orphaned L2 workspace volumes. Dev-only. */
async function runExecutionGc(rest) {
  const repoRoot = getRepoRoot();
  const envPath = path.join(repoRoot, ".env.local");
  const fileEnv = existsSync(envPath) ? parseEnvFile(envPath) : {};
  const fileMode = APP_RUNTIME_MODE_ENV_KEYS.map((k) => (typeof fileEnv[k] === "string" ? fileEnv[k].trim() : "")).find(
    (v) => v.length > 0,
  );
  // Fail CLOSED: destructive + dev-only.
  if (!fileMode || !isDevelopmentModeValue(fileMode)) {
    throw new Error(
      "`cinatra instance execution gc` is development-only and refuses to run without an explicit development " +
        ".env.local (CINATRA_RUNTIME_MODE=development). Workspace-volume reaping in production is a deployment-layer concern.",
    );
  }
  const list = executionDockerCapture(workspaceVolumeLsArgs());
  const volumes = list.status === 0 ? list.stdout.split("\n").map((l) => l.trim()).filter(Boolean) : [];
  if (volumes.length === 0) {
    console.log("No detached L2 sandbox workspace volumes to reap.");
    return;
  }
  if (!rest.includes("--yes")) {
    console.log(`Would reap ${volumes.length} L2 sandbox workspace volume(s) not attached to a running container (re-run with --yes):`);
    for (const v of volumes) console.log(`  - ${v}`);
    console.log("  (Docker refuses to remove a volume attached to a running sandbox, so an in-flight job's workspace is protected.)");
    return;
  }
  let removed = 0;
  let failed = 0;
  for (const v of volumes) {
    const r = executionDockerCapture(["volume", "rm", v]);
    if (r.status === 0) {
      removed += 1;
    } else {
      failed += 1;
      console.warn(`  ⚠ Could not remove ${v} (in use or already gone): ${r.stderr.slice(0, 120)}`);
    }
  }
  console.log(`Reaped ${removed}/${volumes.length} detached L2 sandbox workspace volume(s)${failed ? `; ${failed} skipped (in use / error)` : ""}.`);
  if (failed > 0) process.exitCode = 1;
}

function rebuildEnvLocal(repoRoot) {
  const secret = randomBytes(32).toString("hex");
  // Required secrets — omitting these leaves the rebuilt env broken: an empty
  // NANGO_ENCRYPTION_KEY makes Nango connect-sessions throw a masked 500, and an
  // empty CINATRA_BRIDGE_TOKEN makes the wayflow /api/llm-bridge callback 403.
  const nangoEncryptionKey = randomBytes(32).toString("base64");
  const bridgeToken = randomBytes(32).toString("hex");

  const lines = [
    "# Generated by: cinatra instance reset --full --rebuild-env",
    `# Date: ${new Date().toISOString()}`,
    "",
    "BETTER_AUTH_URL=http://localhost:3000",
    "NEXT_PUBLIC_BETTER_AUTH_URL=http://localhost:3000",
    `BETTER_AUTH_SECRET=${secret}`,
    `CINATRA_BRIDGE_TOKEN=${bridgeToken}`,
    "CINATRA_RUNTIME_MODE=development",
    "",
    "SUPABASE_DB_URL=postgresql://postgres:postgres@127.0.0.1:5434/postgres",
    "",
    "NANGO_SERVER_URL=http://localhost:3003",
    "NANGO_DATABASE_URL=postgresql://nango:nango@127.0.0.1:5435/nango",
    `NANGO_ENCRYPTION_KEY=${nangoEncryptionKey}`,
    "",
    "# Graphiti (Objects Layer). Matches docker-compose port 8000.",
    "GRAPHITI_URL=http://localhost:8000",
    "",
  ];

  const envPath = path.join(repoRoot, ".env.local");
  writeFileSync(envPath, lines.join("\n") + "\n");

  console.log("  .env.local rebuilt.");

  return envPath;
}

function isLegacySqlBackupPath(filePath) {
  return filePath.toLowerCase().endsWith(".sql");
}

function isArchiveBackupPath(filePath) {
  const lower = filePath.toLowerCase();
  return lower.endsWith(".tar.gz") || lower.endsWith(".tgz");
}

function getNangoDatabaseUrl(env) {
  const candidates = [
    env.NANGO_DATABASE_URL,
    env.NANGO_DB_URL,
  ];

  for (const candidate of candidates) {
    const value = String(candidate ?? "").trim();
    if (value) {
      return value;
    }
  }

  return DEFAULT_LOCAL_NANGO_DB_URL;
}

function readEnvFileIfPresent(filePath) {
  return existsSync(filePath) ? parseEnvFile(filePath) : {};
}

function normalizeUrlOrNull(value) {
  return normalizeOptionalUrl(value);
}

async function discoverBootstrapNangoSettings(env, runtimeMode) {
  const explicitSecretKey = String(env.NANGO_SECRET_KEY ?? "").trim();
  const explicitServerUrl = normalizeUrlOrNull(env.NANGO_SERVER_URL);

  // If both the secret key and server URL are explicitly set, use them directly.
  if (explicitSecretKey && explicitServerUrl) {
    return {
      secretKey: explicitSecretKey,
      serverUrl: explicitServerUrl,
      source: "environment",
    };
  }

  // Resolve server URL from env, local Nango .env, or default.
  const localEnv = readEnvFileIfPresent("/tmp/nango/.env");
  const serverUrl =
    explicitServerUrl ??
    normalizeUrlOrNull(localEnv.NANGO_SERVER_URL) ??
    normalizeUrlOrNull(localEnv.NANGO_PUBLIC_SERVER_URL) ??
    normalizeUrlOrNull("http://localhost:3003");

  // If the secret key is explicitly set, use it with the resolved server URL.
  if (explicitSecretKey) {
    return {
      secretKey: explicitSecretKey,
      serverUrl,
      source: "environment",
    };
  }

  // Try to discover the secret key from the Nango database.
  const nangoDatabaseUrl = getNangoDatabaseUrl(env);
  if (!nangoDatabaseUrl) {
    return {
      secretKey: null,
      serverUrl,
      source: serverUrl ? "local-env" : "none",
    };
  }

  const client = await createClient(nangoDatabaseUrl);

  try {
    await client.connect();
    const environmentName = runtimeMode === "production" ? "prod" : "dev";
    const result = await client.query(
      `
        select secret_key, name
        from nango._nango_environments
        where deleted = false
          and name = $1
        order by account_id asc, id asc
        limit 1
      `,
      [environmentName],
    );

    const secretKey = typeof result.rows[0]?.secret_key === "string" ? result.rows[0].secret_key.trim() : "";

    return {
      secretKey: secretKey || null,
      serverUrl,
      source: secretKey ? "local-nango-db" : serverUrl ? "local-env" : "none",
    };
  } catch {
    return {
      secretKey: null,
      serverUrl,
      source: serverUrl ? "local-env" : "none",
    };
  } finally {
    await client.end().catch(() => null);
  }
}

/**
 * Resolve the Nango settings for the Tailscale OAuth (Design C) PROXY path.
 *
 * Distinct from `discoverBootstrapNangoSettings` on ONE security-critical point:
 * the secret key is read from the environment ONLY (`NANGO_PROXY_SECRET_KEY`),
 * and NEVER discovered from the local Nango database. The clone worker's OAuth
 * mint must run under an `environment:proxy`-scoped key (no
 * `connections:read_credentials`) — load-bearing, because a `read_credentials`
 * call on the Tailscale `TWO_STEP` connection echoes the OAuth `clientSecret` in
 * cleartext. Falling back to the DB-discovered admin secret (as the API-key path
 * legitimately does) would silently hand the worker an over-scoped key and
 * defeat the isolation. So OAuth mode FAILS CLOSED when this key is absent.
 *
 * The server URL is NOT a secret, so it reuses the normal non-DB discovery
 * (env → local Nango `.env` → default).
 *
 * @param {NodeJS.ProcessEnv} env
 * @returns {{ serverUrl: string | null, secretKey: string | null }}
 */
function discoverProxyNangoSettings(env) {
  // Dedicated proxy-scoped key only — no general NANGO_SECRET_KEY fallback, no
  // DB lookup. Ops provisions this on the clone worker at activation.
  const secretKey = String(env.NANGO_PROXY_SECRET_KEY ?? "").trim();
  const localEnv = readEnvFileIfPresent("/tmp/nango/.env");
  const serverUrl =
    normalizeUrlOrNull(env.NANGO_SERVER_URL) ??
    normalizeUrlOrNull(localEnv.NANGO_SERVER_URL) ??
    normalizeUrlOrNull(localEnv.NANGO_PUBLIC_SERVER_URL) ??
    normalizeUrlOrNull("http://localhost:3003");
  return { serverUrl, secretKey: secretKey || null };
}

function getPostgresClientImage(env) {
  const configured = String(env.CINATRA_POSTGRES_CLIENT_IMAGE ?? "").trim();
  return configured || DEFAULT_POSTGRES_CLIENT_IMAGE;
}

function rewriteConnectionStringForDocker(connectionString) {
  try {
    const parsed = new URL(connectionString);

    if (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") {
      parsed.hostname = process.platform === "linux" ? "127.0.0.1" : "host.docker.internal";
    }

    return parsed.toString();
  } catch {
    return connectionString;
  }
}

// Rewrite a Postgres connection string to point at a different database on the
// SAME server. Used by the clone commands:
//   - `adminConnString(url)` → forces the db path to `/postgres` (the
//     maintenance DB) so CREATE/DROP/ALTER DATABASE never run while connected
//     to the database being mutated.
//   - `connStringForDatabase(url, name)` → arbitrary db (e.g. `/cinatra_seed`).
// Throws on an unparseable URL — the clone commands cannot proceed safely
// without a known-good connection string.
function connStringForDatabase(connectionString, databaseName) {
  let parsed;
  try {
    parsed = new URL(connectionString);
  } catch {
    throw new Error(
      `Could not parse SUPABASE_DB_URL as a connection URL. Clone commands require a ` +
        `postgresql:// URL so they can target a specific database.`,
    );
  }
  parsed.pathname = `/${databaseName}`;
  return parsed.toString();
}

function adminConnString(connectionString) {
  return connStringForDatabase(connectionString, "postgres");
}

function runPostgresCommand(repoRoot, env, executable, args, fallbackError, options = {}) {
  if (commandExists(executable)) {
    runCommandOrThrow(executable, args, fallbackError, options);
    return;
  }

  if (!commandExists("docker")) {
    throw new Error(
      `${fallbackError} Neither ${executable} nor Docker is available. Install the Postgres CLI tools or make Docker available.`,
    );
  }

  const image = getPostgresClientImage(env);
  const dockerArgs = ["run", "--rm"];
  const patchedArgs = [...args];
  let mountDirectory = null;

  for (let index = 0; index < patchedArgs.length; index += 1) {
    const value = patchedArgs[index];

    if (value.startsWith("--file=")) {
      const absolutePath = path.resolve(options.cwd ?? repoRoot, value.slice("--file=".length));
      mountDirectory = path.dirname(absolutePath);
      patchedArgs[index] = `--file=/workspace/${path.basename(absolutePath)}`;
      continue;
    }

    if (value === "-f" && typeof patchedArgs[index + 1] === "string") {
      const absolutePath = path.resolve(options.cwd ?? repoRoot, patchedArgs[index + 1]);
      mountDirectory = path.dirname(absolutePath);
      patchedArgs[index + 1] = `/workspace/${path.basename(absolutePath)}`;
      index += 1;
      continue;
    }

    if (value.startsWith("postgresql://") || value.startsWith("postgres://")) {
      patchedArgs[index] = rewriteConnectionStringForDocker(value);
    }
  }

  if (mountDirectory) {
    dockerArgs.push("-v", `${mountDirectory}:/workspace`);
  }

  if (process.platform === "linux") {
    dockerArgs.push("--network", "host");
  }

  dockerArgs.push(image, executable, ...patchedArgs);
  runCommandOrThrow("docker", dockerArgs, fallbackError, { cwd: repoRoot });
}

async function readAuthTableState(client) {
  const result = await client.query(
    `
      select tablename
      from pg_tables
      where schemaname = 'public'
        and tablename = any($1::text[])
    `,
    [AUTH_TABLES],
  );

  const present = new Set(result.rows.map((row) => String(row.tablename)));
  const missing = AUTH_TABLES.filter((tableName) => !present.has(tableName));

  return {
    present: AUTH_TABLES.filter((tableName) => present.has(tableName)),
    missing,
  };
}

async function readUserCount(client) {
  const tableState = await readAuthTableState(client);
  if (!tableState.present.includes("user")) {
    return 0;
  }

  const result = await client.query(`select count(*)::text as count from public."user"`);
  return Number(result.rows[0]?.count ?? "0");
}

// DB-derived JWKS health for `gatherStatus` / `cinatra status`. This is a
// PRESENCE read only — it does NOT mint a token (status is a no-network read),
// so it cannot prove decryptability. The authoritative decrypt probe + self-
// heal lives in `ensureDecryptableJwks` (runSetup, dev). Returns the key count
// (or null when the jwks table is absent — fresh/unmigrated schema).
async function readJwksRowCount(client) {
  const tableState = await readAuthTableState(client);
  if (!tableState.present.includes("jwks")) {
    return null;
  }
  const result = await client.query(`select count(*)::text as count from public."jwks"`);
  return Number(result.rows[0]?.count ?? "0");
}

async function ensureStoreSchema(client, schemaName) {
  await client.query(`create schema if not exists ${quoteIdentifier(schemaName)}`);

  for (const tableName of STORE_TABLES) {
    const pkColumn = tableName === "metadata" ? "key" : "id";
    const definition =
      tableName === "metadata"
        ? "(key text primary key, value text not null)"
        : "(id text primary key, payload text not null)";
    await client.query(
      `create table if not exists ${quoteIdentifier(schemaName)}.${quoteIdentifier(tableName)} ${definition}`,
    );

    // Ensure the primary key exists (may be missing from legacy backup imports).
    const pkCheck = await client.query(
      `
        select 1 from information_schema.table_constraints
        where table_schema = $1 and table_name = $2 and constraint_type = 'PRIMARY KEY'
        limit 1
      `,
      [schemaName, tableName],
    );
    if (pkCheck.rows.length === 0) {
      await client.query(
        `alter table ${quoteIdentifier(schemaName)}.${quoteIdentifier(tableName)} add primary key (${quoteIdentifier(pkColumn)})`,
      );
    }
  }

  await ensureRichSchemas(client, schemaName);
}

// Creates RICH_TABLES with their full column definitions on a fresh DB, and
// idempotently adds any columns/indexes added in newer cinatra versions to
// existing DBs. Without this step, demos and prods initialized at an older
// version stay schema-drifted and the app blows up at runtime with 42703
// (column does not exist) — which on a server action surfaces as
// "An unexpected response was received from the server."
async function ensureRichSchemas(client, schemaName) {
  const qualifiedSchema = quoteIdentifier(schemaName);
  for (const table of RICH_TABLES) {
    const qualifiedTable = `${qualifiedSchema}.${quoteIdentifier(table.name)}`;
    await client.query(`create table if not exists ${qualifiedTable} ${table.create}`);
    for (const [column, definition] of Object.entries(table.columns ?? {})) {
      await client.query(
        `alter table ${qualifiedTable} add column if not exists ${quoteIdentifier(column)} ${definition}`,
      );
    }
    for (const index of table.indexes ?? []) {
      await client.query(
        `create unique index if not exists ${quoteIdentifier(index.name)} on ${qualifiedTable} ${index.sql}`,
      );
    }
  }
}

async function readMetadataValue(client, schemaName, key, fallback) {
  const result = await client.query(
    `select value from ${quoteIdentifier(schemaName)}.metadata where key = $1 limit 1`,
    [key],
  );
  const raw = result.rows[0]?.value;

  if (!raw) {
    return fallback;
  }

  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function writeMetadataValue(client, schemaName, key, value) {
  await client.query(
    `
      insert into ${quoteIdentifier(schemaName)}.metadata (key, value)
      values ($1, $2)
      on conflict (key) do update
      set value = excluded.value
    `,
    [key, JSON.stringify(value)],
  );
}

function isLocalhostUrl(url) {
  if (!url) return false;
  try {
    const hostname = new URL(url).hostname;
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

async function ensureMcpSettings(client, schemaName, publicBaseUrl, options = {}) {
  const current = await readMetadataValue(client, schemaName, MCP_SETTINGS_KEY, {});
  const currentPublicBaseUrl = normalizeOptionalUrl(current?.publicBaseUrl);
  // Preserve any existing operator-supplied URL across a setup re-run. The only
  // dead source is "cli" (the retired cloudflared quick tunnel — that process
  // no longer runs); every other source ("manual" from the dev tab, plus
  // legacy "external" / "tailscale-funnel" / similar operator-managed rows) is
  // a live URL and must NOT be clobbered by a setup re-run.
  //
  // cinatra#260 Step 3 — OWNERSHIP-GATED preserve. When the later
  // `ensureDevPublicMcpUrl` step is the authority for the auto-provisioned
  // dev-main Funnel (dev mode + no operator URL), the "preserve existing"
  // branch must NOT carry forward an auto-provisioned URL whose liveness has
  // not yet been re-validated — a dead `tailscale-auto`/`tailscale-funnel`
  // hostname would otherwise survive the re-run. Those sources are released
  // here; the Step-3 helper re-validates by source/ownership and rewrites or
  // replaces. Operator-managed ("manual") + legacy sources still carry forward.
  const autoProvisionedSource =
    current?.publicBaseUrlSource === "tailscale-auto" ||
    current?.publicBaseUrlSource === "tailscale-funnel";
  const releaseForOwnershipReValidation =
    options.ownershipGated === true && autoProvisionedSource;
  const currentIsUsable =
    current?.publicBaseUrlSource !== "cli" &&
    !releaseForOwnershipReValidation &&
    Boolean(currentPublicBaseUrl);
  // Never auto-promote a localhost URL to "manual" — `publicBaseUrl` falls
  // back to BETTER_AUTH_URL which defaults to http://localhost:3000. Marking
  // localhost as the public MCP URL would point hosted LLM MCP clients at
  // 127.0.0.1, where they can never reach Cinatra.
  const incomingIsUsable = publicBaseUrl && !isLocalhostUrl(publicBaseUrl);
  const nextPublicBaseUrl = currentIsUsable
    ? currentPublicBaseUrl
    : incomingIsUsable
      ? publicBaseUrl
      : null;

  return {
    current,
    next: {
      publicBaseUrl: nextPublicBaseUrl,
      publicBaseUrlSource: nextPublicBaseUrl ? "manual" : "unknown",
      selfClient: current?.selfClient ?? null,
      updatedAt: new Date().toISOString(),
    },
  };
}

async function ensureNangoSettings(client, schemaName, input) {
  const current = await readMetadataValue(client, schemaName, NANGO_SETTINGS_KEY, {});
  const nextSecretKey =
    typeof input?.secretKey === "string" && input.secretKey.trim().length > 0
      ? input.secretKey.trim()
      : typeof current?.secretKey === "string" && current.secretKey.trim().length > 0
        ? current.secretKey.trim()
        : undefined;
  const nextServerUrl =
    normalizeUrlOrNull(input?.serverUrl) ??
    normalizeUrlOrNull(current?.serverUrl) ??
    undefined;

  if (!nextSecretKey && !nextServerUrl) {
    return {
      configured: false,
      source: input?.source ?? "none",
      administration: current,
    };
  }

  const next = {
    ...current,
    ...(nextSecretKey ? { secretKey: nextSecretKey } : {}),
    ...(nextServerUrl ? { serverUrl: nextServerUrl } : {}),
  };

  await writeMetadataValue(client, schemaName, NANGO_SETTINGS_KEY, next);

  return {
    configured: Boolean(next.secretKey || next.serverUrl),
    source: input?.source ?? "unknown",
    administration: next,
  };
}

function createClientSecret() {
  return randomBytes(24).toString("base64url");
}

// Better Auth's EXACT client-secret hash recipe (SHA-256, base64url). MUST stay
// byte-identical to the `clientSecretHashed` derivation in the oauthClient
// upserts below — the verify-before-reuse check (hashClientSecret(plaintext) ===
// row.clientSecret) compares against the SAME function the writer used, so a
// hash-recipe drift can never cause a false rotation.
function hashClientSecret(plaintext) {
  return createHash("sha256").update(plaintext, "utf8").digest("base64url");
}

// Normalize a stored jsonb array column (grantTypes / scopes) that pg may hand
// back as a parsed array OR (when stored as a json string) a string. Used by
// the verify-before-reuse checks so a metadata/row drift in either shape is
// compared apples-to-apples.
function asStringArray(value) {
  if (Array.isArray(value)) {
    return value.map((v) => String(v));
  }
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function sameUnorderedStringSet(a, b) {
  const sa = asStringArray(a);
  const sb = asStringArray(b);
  if (sa.length !== sb.length) return false;
  const setA = new Set(sa);
  return sb.every((v) => setA.has(v));
}

function sameExactStringArray(a, b) {
  const sa = asStringArray(a);
  const sb = asStringArray(b);
  if (sa.length !== sb.length) return false;
  return sa.every((v, i) => v === sb[i]);
}

/**
 * Verify-before-reuse predicate for a managed `client_credentials` OAuth client.
 *
 * Reuse the stored plaintext secret ONLY when ALL hold:
 *   - a `clientSecret` plaintext is present in metadata
 *   - the oauthClient row exists
 *   - hashClientSecret(plaintext) === row.clientSecret (Better Auth's exact
 *     recipe — same fn the writer uses, so no false rotation)
 *   - grantTypes === ["client_credentials"] (exact)
 *   - scopes match the expected set (unordered)
 *   - disabled === false
 *
 * Returns a boolean only; never logs/echoes the secret. The caller mints fresh
 * and rewrites BOTH halves (metadata plaintext + hashed row) in a transaction
 * when this returns false.
 *
 * @param {object} args
 * @param {string|null} args.plaintext           stored plaintext secret (metadata)
 * @param {object|undefined} args.row            oauthClient row { clientSecret, grantTypes, scopes, disabled }
 * @param {string[]} args.expectedScopes         the scopes this managed client must carry
 */
function canReuseClientCredentials({ plaintext, row, expectedScopes }) {
  if (typeof plaintext !== "string" || plaintext.length === 0) return false;
  if (!row) return false;
  if (typeof row.clientSecret !== "string" || row.clientSecret.length === 0) return false;
  if (hashClientSecret(plaintext) !== row.clientSecret) return false;
  if (!sameExactStringArray(row.grantTypes, ["client_credentials"])) return false;
  if (!sameUnorderedStringSet(row.scopes, expectedScopes)) return false;
  // `disabled` is a boolean column; treat any non-false value as disabled.
  if (row.disabled !== false) return false;
  return true;
}

async function ensureSelfMcpClient(client, schemaName, mcpSettings) {
  const existingClientResult = await client.query(
    `
      select "id", "clientSecret", "createdAt", "grantTypes", "scopes", "disabled"
      from public."oauthClient"
      where "clientId" = $1
      limit 1
    `,
    [SELF_MCP_CLIENT_ID],
  );

  const existingClient = existingClientResult.rows[0];
  // Read plaintext from metadata only — oauthClient stores hashed secrets (SHA-256 base64url),
  // so storedSecret from oauthClient cannot be reused as a plaintext secret.
  const configuredSecret =
    typeof mcpSettings.current?.selfClient?.clientSecret === "string" && mcpSettings.current.selfClient.clientSecret.length > 0
      ? mcpSettings.current.selfClient.clientSecret
      : null;
  // Verify-before-reuse: keep the stored plaintext ONLY when the metadata half
  // and the oauthClient row still agree (same secret hash + grant/scope/enabled
  // shape). Any drift between the two tables → mint fresh and rewrite both
  // halves in one transaction so they can never diverge again.
  const reuseSelfSecret = canReuseClientCredentials({
    plaintext: configuredSecret,
    row: existingClient,
    expectedScopes: SELF_MCP_CLIENT_SCOPES,
  });
  const clientSecret = reuseSelfSecret ? configuredSecret : createClientSecret();
  // Hash the secret before storing in oauthClient (Better Auth uses SHA-256 base64url).
  const clientSecretHashed = hashClientSecret(clientSecret);
  const now = new Date();
  const createdAt = existingClient?.createdAt instanceof Date ? existingClient.createdAt : now;
  const metadata = {
    managedBy: "cinatra-cli",
    purpose: "self-mcp-access",
  };

  const nextSettings = {
    ...mcpSettings.next,
    selfClient: {
      clientId: SELF_MCP_CLIENT_ID,
      clientSecret,
      clientName: SELF_MCP_CLIENT_NAME,
      scope: SELF_MCP_CLIENT_SCOPE,
      tokenEndpointAuthMethod: "client_secret_basic",
      grantTypes: ["client_credentials"],
      createdAt: createdAt.toISOString(),
      updatedAt: now.toISOString(),
      managedBy: "cli",
    },
    updatedAt: now.toISOString(),
  };

  // Write all three statements (legacy-row cleanup + hashed oauthClient row +
  // plaintext metadata) in ONE transaction so the two tables can never diverge:
  // the stale-row DELETE must roll back alongside the upsert/metadata write, or
  // a later failure could leave metadata pointing at a row already deleted.
  await client.query("begin");
  try {
    // Drop legacy/stale self-client rows that point at the old clientId / name
    // but are NOT the canonical self client we are about to (re)write.
    await client.query(
      `
        delete from public."oauthClient"
        where "clientId" <> $1
          and (
            "referenceId" = 'cinatra-app'
            or "name" = $2
            or "clientId" = $3
          )
      `,
      [SELF_MCP_CLIENT_ID, SELF_MCP_CLIENT_NAME, mcpSettings.current?.selfClient?.clientId ?? ""],
    );

    await client.query(
      `
        insert into public."oauthClient" (
          "id",
          "clientId",
          "clientSecret",
          "disabled",
          "skipConsent",
          "enableEndSession",
          "subjectType",
          "scopes",
          "userId",
          "createdAt",
          "updatedAt",
          "name",
          "redirectUris",
          "postLogoutRedirectUris",
          "tokenEndpointAuthMethod",
          "grantTypes",
          "responseTypes",
          "public",
          "type",
          "requirePKCE",
          "referenceId",
          "metadata"
        )
        values (
          $1,
          $2,
          $3,
          false,
          true,
          false,
          'public',
          $4::jsonb,
          null,
          $5,
          $6,
          $7,
          $8::jsonb,
          $9::jsonb,
          $10,
          $11::jsonb,
          $12::jsonb,
          false,
          'web',
          false,
          'cinatra-app',
          $13::jsonb
        )
        on conflict ("clientId") do update
        set
          "clientSecret" = excluded."clientSecret",
          "disabled" = excluded."disabled",
          "skipConsent" = excluded."skipConsent",
          "enableEndSession" = excluded."enableEndSession",
          "subjectType" = excluded."subjectType",
          "scopes" = excluded."scopes",
          "updatedAt" = excluded."updatedAt",
          "name" = excluded."name",
          "redirectUris" = excluded."redirectUris",
          "postLogoutRedirectUris" = excluded."postLogoutRedirectUris",
          "tokenEndpointAuthMethod" = excluded."tokenEndpointAuthMethod",
          "grantTypes" = excluded."grantTypes",
          "responseTypes" = excluded."responseTypes",
          "public" = excluded."public",
          "type" = excluded."type",
          "requirePKCE" = excluded."requirePKCE",
          "referenceId" = excluded."referenceId",
          "metadata" = excluded."metadata"
      `,
      [
        existingClient?.id ?? randomUUID(),
        SELF_MCP_CLIENT_ID,
        clientSecretHashed,
        JSON.stringify(SELF_MCP_CLIENT_SCOPES),
        createdAt,
        now,
        SELF_MCP_CLIENT_NAME,
        JSON.stringify([]),
        JSON.stringify([]),
        "client_secret_basic",
        JSON.stringify(["client_credentials"]),
        JSON.stringify([]),
        JSON.stringify(metadata),
      ],
    );

    await writeMetadataValue(client, schemaName, MCP_SETTINGS_KEY, nextSettings);
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }

  return nextSettings.selfClient;
}

// ---------------------------------------------------------------------------
// LLM MCP access — pre-configured OAuth clients for LLM providers (dev only)
// ---------------------------------------------------------------------------

const LLM_MCP_SETTINGS_KEY = "connector_config:llm_mcp_access";

const LLM_MCP_PROVIDERS = [
  { id: "openai", clientId: "cinatra-llm-openai", name: "Cinatra LLM (OpenAI)" },
  { id: "anthropic", clientId: "cinatra-llm-anthropic", name: "Cinatra LLM (Anthropic)" },
  { id: "gemini", clientId: "cinatra-llm-gemini", name: "Cinatra LLM (Gemini)" },
];

// Scopes for LLM provider MCP access. Deliberately narrower than the self-client.
const LLM_MCP_CLIENT_SCOPES = ["mcp:connect"];
const LLM_MCP_CLIENT_SCOPE = LLM_MCP_CLIENT_SCOPES.join(" ");

// MCP primitives that LLMs are explicitly blocked from calling.
// These protect auth, settings, permissions, background jobs, and system internals.
const LLM_MCP_BLOCKED_TOOL_PATTERNS = [
  "permissions.",       // org admin operations — role changes, member removal
  ".system.",           // system-level internals
  ".jobs.",             // background job runners
  "process_due",        // scheduled follow-up processors
  "apollo.jobs.",       // Apollo background jobs
];

/**
 * Provision (or refresh) OAuth clients for each LLM provider so they can
 * access the Cinatra MCP server. Each provider gets its own client with
 * restricted scopes and an explicit tool blocklist stored in metadata.
 *
 * Dev-only: this function is a no-op in production.
 */
async function ensureLlmMcpAccess(client, schemaName, mcpSettings, mode) {
  if (mode === "prod") {
    return null;
  }

  const existing = await readMetadataValue(client, schemaName, LLM_MCP_SETTINGS_KEY, {});
  const now = new Date();
  const providers = {};

  // Write BOTH halves (every provider's hashed oauthClient row + the plaintext
  // metadata index) in ONE transaction so the two tables can never diverge — a
  // partial write that rewrote a row but not the metadata (or vice versa) is
  // exactly the two-table drift this guards.
  await client.query("begin");
  try {
    for (const provider of LLM_MCP_PROVIDERS) {
      const existingProvider = existing?.providers?.[provider.id];
      const existingSecret =
        typeof existingProvider?.clientSecret === "string" && existingProvider.clientSecret.length > 0
          ? existingProvider.clientSecret
          : null;

      // Look up existing OAuth client row (widened for verify-before-reuse).
      const existingClientResult = await client.query(
        `select "id", "createdAt", "clientSecret", "grantTypes", "scopes", "disabled" from public."oauthClient" where "clientId" = $1 limit 1`,
        [provider.clientId],
      );
      const existingRow = existingClientResult.rows[0];

      // Verify-before-reuse: keep the stored plaintext ONLY when the metadata
      // half and the oauthClient row still agree (same secret hash + grant/
      // scope/enabled shape). Any drift → mint fresh and rewrite both halves.
      const reuseSecret = canReuseClientCredentials({
        plaintext: existingSecret,
        row: existingRow,
        expectedScopes: LLM_MCP_CLIENT_SCOPES,
      });
      const clientSecret = reuseSecret ? existingSecret : createClientSecret();
      // Hash the secret before storing in oauthClient (Better Auth uses SHA-256 base64url).
      const clientSecretHashed = hashClientSecret(clientSecret);

      const createdAt = existingRow?.createdAt instanceof Date ? existingRow.createdAt : now;
      const metadata = {
        managedBy: "cinatra-cli",
        purpose: "llm-mcp-access",
        provider: provider.id,
        blockedToolPatterns: LLM_MCP_BLOCKED_TOOL_PATTERNS,
      };

      await client.query(
        `
          insert into public."oauthClient" (
            "id", "clientId", "clientSecret", "disabled", "skipConsent", "enableEndSession",
            "subjectType", "scopes", "userId", "createdAt", "updatedAt", "name",
            "redirectUris", "postLogoutRedirectUris", "tokenEndpointAuthMethod",
            "grantTypes", "responseTypes", "public", "type", "requirePKCE",
            "referenceId", "metadata"
          )
          values (
            $1, $2, $3, false, true, false, 'public', $4::jsonb, null, $5, $6, $7,
            $8::jsonb, $9::jsonb, $10, $11::jsonb, $12::jsonb, false, 'web', false,
            $13, $14::jsonb
          )
          on conflict ("clientId") do update
          set
            "clientSecret" = excluded."clientSecret",
            "disabled" = excluded."disabled",
            "skipConsent" = excluded."skipConsent",
            "scopes" = excluded."scopes",
            "updatedAt" = excluded."updatedAt",
            "name" = excluded."name",
            "tokenEndpointAuthMethod" = excluded."tokenEndpointAuthMethod",
            "grantTypes" = excluded."grantTypes",
            "referenceId" = excluded."referenceId",
            "metadata" = excluded."metadata"
        `,
        [
          existingRow?.id ?? randomUUID(),
          provider.clientId,
          clientSecretHashed,
          JSON.stringify(LLM_MCP_CLIENT_SCOPES),
          createdAt,
          now,
          provider.name,
          JSON.stringify([]),
          JSON.stringify([]),
          "client_secret_basic",
          JSON.stringify(["client_credentials"]),
          JSON.stringify([]),
          `cinatra-llm-${provider.id}`,
          JSON.stringify(metadata),
        ],
      );

      providers[provider.id] = {
        clientId: provider.clientId,
        clientSecret,
        clientName: provider.name,
        scope: LLM_MCP_CLIENT_SCOPE,
        blockedToolPatterns: LLM_MCP_BLOCKED_TOOL_PATTERNS,
        createdAt: createdAt.toISOString(),
        updatedAt: now.toISOString(),
      };
    }

    const settings = {
      providers,
      updatedAt: now.toISOString(),
    };

    await writeMetadataValue(client, schemaName, LLM_MCP_SETTINGS_KEY, settings);
    await client.query("commit");
    return settings;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Self-healing decryptable JWKS (dev only) — cinatra#260 Step 1
// ---------------------------------------------------------------------------
//
// Better Auth encrypts each `public.jwks` private key with BETTER_AUTH_SECRET.
// If the secret rotated (or a stale row survived a reset) the key can no longer
// be decrypted, and EVERY `client_credentials` token mint fails with a 500 whose
// body carries the exact Better Auth message "Failed to decrypt private key".
// Because Better Auth's `signJWT` only ever reads the LATEST key
// (`getLatestKey` sorts createdAt DESC and takes [0]) and lazily regenerates via
// `createJwk` when no usable key exists, deleting the proven-bad latest row lets
// the next mint regenerate a fresh key under the ACTIVE secret.
//
// This is a self-heal, not a re-derivation: we never touch Better Auth's
// symmetric crypto. The probe is the authoritative source of truth — one real
// token mint at the local OAuth token endpoint. The DELETE fires ONLY on the
// definite decrypt error; transient/connection/other-status outcomes never
// delete anything (loud-but-non-fatal). Dev-only by call site.

const JWKS_DECRYPT_ERROR_MARKER = "Failed to decrypt private key";

// Resolve the local origin the dev app serves on. Mirrors
// packages/mcp-server/src/llm-credentials.ts getLocalTokenEndpointUrl WITHOUT
// importing it (CLI must not pull server-only modules) — same precedence so the
// token issuer matches what the MCP server expects.
function resolveLocalOrigin(env) {
  const raw =
    env.BETTER_AUTH_URL ??
    env.NEXT_PUBLIC_BETTER_AUTH_URL ??
    "http://localhost:3000";
  // strip trailing slashes via a LINEAR char-index trim — an anchored greedy
  // slash-repetition (`/\/+$/`) is polynomial-ReDoS on many trailing slashes
  // (CodeQL js/polynomial-redos, high).
  const s = String(raw).trim();
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--; // 47 = "/"
  return s.slice(0, end);
}

// Bounded timeout for the token-mint probe. A reachable-but-stalled token route
// must NOT hang `cinatra instance setup dev` — on timeout we classify "app-down" (the
// JWKS state is unknown, so we never heal/delete) and let setup continue.
const TOKEN_MINT_PROBE_TIMEOUT_MS = 5000;

// cinatra#260 Step 3 — finite safety bounds for the Docker steps invoked by
// the dev-tunnel auto-bring-up path (`cinatra instance setup dev` → ensureDevPublicMcpUrl
// → runDevTunnel("start")). These are NOT normal-case limits (a cold image
// build legitimately takes minutes); they exist so a HUNG docker can never
// block setup indefinitely. On timeout spawnSync kills the child and returns
// `error.code === "ETIMEDOUT"`, surfaced as a soft-failed bring-up.
const WAYFLOW_BUILD_TIMEOUT_MS = 600_000; // 10m — cold image build ceiling
const COMPOSE_UP_TIMEOUT_MS = 120_000; // 2m — `compose up -d tailscale` ceiling
// Ceiling for `compose down`. It runs on the cinatra-cli#176 cleanup path of a
// command that is ALREADY failing, so a hung teardown would hang the failure
// itself; the operator is told to finish the stop by hand instead.
const COMPOSE_DOWN_TIMEOUT_MS = 120_000; // 2m — `compose down` ceiling
// Per-`docker compose exec … tailscale status` ceiling. A single status read
// is sub-second; cap it so a HUNG exec is killed and the polling loop's
// `timeoutMs` deadline always stays reachable (a stuck exec must never make
// `waitForTailscaleFunnelUrl` — and thus setup — hang).
const TAILSCALE_STATUS_SPAWN_TIMEOUT_MS = 10_000; // 10s
// Ceiling for the fast docker-CLI metadata probes (`compose version`,
// `compose ps`, `image inspect`) that the setup auto-bring-up path now reaches
// before the build/up/status calls. Sub-second normally; a hung docker CLI is
// killed so `cinatra instance setup dev` can never block on these probes.
const DOCKER_CLI_PROBE_TIMEOUT_MS = 15_000; // 15s

/**
 * Mint one real `client_credentials` token at the local OAuth token endpoint
 * and classify the outcome. Pure HTTP — no server-only imports, no secret in
 * the returned value or any log.
 *
 * @returns {Promise<{ outcome: "ok" | "decrypt-error" | "app-down" | "error", status?: number }>}
 *   - "ok"            mint returned a real access_token → JWKS decryptable, nothing to heal
 *   - "decrypt-error" 5xx whose body carries the exact decrypt marker → heal
 *   - "app-down"      the local app / token endpoint is unreachable OR timed out → skip
 *   - "error"         any other non-2xx, a 2xx without access_token, or unexpected failure → warn, do NOT heal
 */
async function probeTokenMint({ origin, clientId, clientSecret, scope, timeoutMs = TOKEN_MINT_PROBE_TIMEOUT_MS }) {
  const tokenEndpoint = `${origin}/api/auth/oauth2/token`;
  const resource = `${origin}/api/mcp`;
  const controller = new AbortController();
  // The timer covers the ENTIRE operation — request AND body read — and is
  // cleared only at the very end. A server that sends headers then stalls the
  // body would otherwise hang `cinatra instance setup dev` indefinitely once the timer
  // was cleared after fetch() resolved. The abort signal propagates to the body
  // stream, so response.json()/text() reject with AbortError on a body stall.
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response;
    try {
      const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
      response = await fetch(tokenEndpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: `Basic ${basic}`,
        },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          scope,
          resource,
        }),
        signal: controller.signal,
      });
    } catch {
      // fetch threw → the endpoint is unreachable (app not running, DNS/connect
      // failure) OR the request phase timed out (AbortError). NEVER heal on a
      // transport failure or stall — the JWKS state is unknown, setup must not hang.
      return { outcome: "app-down" };
    }

    if (response.ok) {
      // An authoritative mint must return a real access_token. A misrouted 200
      // (HTML page, empty body, or a JSON without access_token) is NOT proof the
      // signing key is decryptable — treat it as a non-healing "error", not "ok".
      let tokenData = null;
      try {
        tokenData = await response.json();
      } catch (err) {
        // A body-read abort (the timer fired while the body stalled) is a stall,
        // not a malformed body → classify "app-down" (never heal/delete).
        if (err && (err.name === "AbortError" || controller.signal.aborted)) {
          return { outcome: "app-down" };
        }
        tokenData = null;
      }
      if (tokenData && typeof tokenData.access_token === "string" && tokenData.access_token.length > 0) {
        return { outcome: "ok", status: response.status };
      }
      return { outcome: "error", status: response.status };
    }

    let bodyText = "";
    try {
      bodyText = await response.text();
    } catch (err) {
      if (err && (err.name === "AbortError" || controller.signal.aborted)) {
        return { outcome: "app-down" };
      }
      bodyText = "";
    }

    // The ONE condition that authorizes a DELETE: a server error (5xx) whose body
    // carries Better Auth's exact decrypt message. A 4xx (bad/disabled client,
    // wrong scope) is NOT a JWKS problem and must never delete a key.
    if (response.status >= 500 && bodyText.includes(JWKS_DECRYPT_ERROR_MARKER)) {
      return { outcome: "decrypt-error", status: response.status };
    }

    return { outcome: "error", status: response.status };
  } finally {
    clearTimeout(timer);
  }
}

// Delete the LATEST jwks row (the only one Better Auth's signJWT reads). Scoped
// to the single proven-bad row by createdAt DESC, not a blanket truncate, so a
// concurrently-good key is never collateral. Returns the number of rows deleted.
async function deleteLatestJwksRow(client) {
  const result = await client.query(
    `
      delete from public."jwks"
      where "id" = (
        select "id" from public."jwks"
        order by "createdAt" desc
        limit 1
      )
    `,
  );
  return result.rowCount ?? 0;
}

/**
 * Idempotent self-heal for an undecryptable JWKS (dev only).
 *
 * Probes authoritatively via a real token mint. On the definite decrypt error
 * (and ONLY then) deletes the proven-bad latest jwks row so Better Auth's lazy
 * createJwk regenerates under the active BETTER_AUTH_SECRET on the next mint,
 * then re-probes once (bounded single retry). Loud-but-non-fatal: every failure
 * path warns and returns a status object — it NEVER aborts setup.
 *
 * Sequenced AFTER ensureSelfMcpClient (it needs a valid client_credentials
 * client to mint). Skips with a warning when the local app / token endpoint is
 * not running — `cinatra instance setup dev` does not guarantee the server is up.
 *
 * SECRET BOUNDARY: never logs the client secret or any minted token. Statuses
 * and counts only.
 *
 * @returns {Promise<{ status: string, deleted?: number, retriedOk?: boolean }>}
 */
async function ensureDecryptableJwks(client, env, selfClient) {
  const clientId = selfClient?.clientId;
  const clientSecret = selfClient?.clientSecret;
  const scope = selfClient?.scope ?? SELF_MCP_CLIENT_SCOPE;
  if (!clientId || !clientSecret) {
    console.warn(
      "⚠ JWKS self-heal skipped: no self MCP client credentials available to probe with.",
    );
    return { status: "skipped-no-client" };
  }

  const origin = resolveLocalOrigin(env);
  const probe = await probeTokenMint({ origin, clientId, clientSecret, scope });

  if (probe.outcome === "ok") {
    return { status: "healthy" };
  }

  if (probe.outcome === "app-down") {
    console.warn(
      `⚠ JWKS self-heal skipped: the local app/token endpoint at ${origin} is not reachable or timed out ` +
        "(setup does not start the server). Re-run `cinatra instance setup dev` once `pnpm dev` is up so the token-mint " +
        "probe can verify (and, if needed, self-heal) JWKS decryptability.",
    );
    return { status: "skipped-app-down" };
  }

  if (probe.outcome === "error") {
    console.warn(
      `⚠ JWKS self-heal: token mint returned HTTP ${probe.status} without the decrypt-error signature — ` +
        "not a JWKS-decrypt fault, leaving keys untouched. If MCP token mints keep failing, investigate the OAuth client/scope.",
    );
    return { status: "probe-error", deleted: 0 };
  }

  // outcome === "decrypt-error": the ONE case that authorizes a heal.
  console.warn(
    "⚠ JWKS self-heal: the local token endpoint reported \"Failed to decrypt private key\" — " +
      "the stored signing key cannot be decrypted under the active BETTER_AUTH_SECRET. " +
      "Deleting the proven-bad latest key so Better Auth regenerates it on the next mint.",
  );

  let deleted = 0;
  try {
    deleted = await deleteLatestJwksRow(client);
  } catch (err) {
    console.warn(
      `⚠ JWKS self-heal: failed to delete the undecryptable key: ${err && err.message ? err.message : err}. ` +
        "Leaving setup otherwise complete; remove the stale public.jwks row manually if MCP token mints keep failing.",
    );
    return { status: "delete-failed", deleted: 0 };
  }

  if (deleted === 0) {
    console.warn(
      "⚠ JWKS self-heal: decrypt error reported but no jwks row was present to delete — " +
        "leaving setup otherwise complete; re-run once the app is up.",
    );
    return { status: "decrypt-error-no-row", deleted: 0 };
  }

  // Bounded single retry: confirm regeneration produced a decryptable key.
  const retry = await probeTokenMint({ origin, clientId, clientSecret, scope });
  if (retry.outcome === "ok") {
    console.log(`- JWKS self-heal: removed ${deleted} undecryptable key; a fresh key was regenerated and verified.`);
    return { status: "healed", deleted, retriedOk: true };
  }

  console.warn(
    `⚠ JWKS self-heal: removed ${deleted} undecryptable key, but the verification mint did not succeed ` +
      `(outcome=${retry.outcome}${retry.status ? `, HTTP ${retry.status}` : ""}). ` +
      "Better Auth should regenerate on the next mint; re-run `cinatra instance setup dev` once the app has served a request to re-verify.",
  );
  return { status: "healed-unverified", deleted, retriedOk: false };
}

async function ensureDefaultOrganization(client) {
  const { rows } = await client.query(
    `SELECT id FROM public.organization WHERE slug = 'default' LIMIT 1`
  );
  if (rows.length > 0) {
    return { created: false, id: rows[0].id };
  }
  const { rows: inserted } = await client.query(
    `INSERT INTO public.organization (id, name, slug, "createdAt")
     VALUES (gen_random_uuid()::text, 'Default', 'default', NOW())
     RETURNING id`
  );
  return { created: true, id: inserted[0].id };
}

/**
 * Refresh LLM MCP access — regenerates all client secrets.
 */
async function refreshLlmMcpAccess(client, schemaName, mcpSettings) {
  // Clear existing secrets to force regeneration
  await writeMetadataValue(client, schemaName, LLM_MCP_SETTINGS_KEY, {});
  return ensureLlmMcpAccess(client, schemaName, mcpSettings, "dev");
}

async function runLlmMcpAccessSetup() {
  const repoRoot = getRepoRoot();
  const env = collectEnvironment(repoRoot);
  const runtimeMode = readConfiguredRuntimeMode(env);

  if (runtimeMode === "production") {
    throw new Error("LLM MCP access pre-configuration is only available in development mode.");
  }

  const connectionString = requiredEnv(env, "SUPABASE_DB_URL");
  const schemaName = env.SUPABASE_SCHEMA?.trim() || "cinatra";
  const client = await createClient(connectionString);
  await client.connect();

  try {
    const mcpSettings = await readMetadataValue(client, schemaName, MCP_SETTINGS_KEY, {});
    const result = await ensureLlmMcpAccess(client, schemaName, { current: mcpSettings, next: mcpSettings }, "dev");

    if (!result) {
      console.log("LLM MCP access is not available in production mode.");
      return;
    }

    console.log("LLM MCP access configured for development:");
    for (const provider of LLM_MCP_PROVIDERS) {
      const p = result.providers[provider.id];
      console.log(`- ${provider.name}: client=${p.clientId}`);
    }
    console.log(`\nBlocked tool patterns: ${LLM_MCP_BLOCKED_TOOL_PATTERNS.join(", ")}`);
  } finally {
    await client.end();
  }
}

async function runLlmMcpAccessRefresh() {
  const repoRoot = getRepoRoot();
  const env = collectEnvironment(repoRoot);
  const runtimeMode = readConfiguredRuntimeMode(env);

  if (runtimeMode === "production") {
    throw new Error("LLM MCP access pre-configuration is only available in development mode.");
  }

  const connectionString = requiredEnv(env, "SUPABASE_DB_URL");
  const schemaName = env.SUPABASE_SCHEMA?.trim() || "cinatra";
  const client = await createClient(connectionString);
  await client.connect();

  try {
    const mcpSettings = await readMetadataValue(client, schemaName, MCP_SETTINGS_KEY, {});
    const result = await refreshLlmMcpAccess(client, schemaName, { current: mcpSettings, next: mcpSettings });

    if (!result) {
      console.log("LLM MCP access is not available in production mode.");
      return;
    }

    console.log("LLM MCP access credentials refreshed:");
    for (const provider of LLM_MCP_PROVIDERS) {
      const p = result.providers[provider.id];
      console.log(`- ${provider.name}: client=${p.clientId} (secret rotated)`);
    }
  } finally {
    await client.end();
  }
}

async function runBetterAuthMigrate(repoRoot, authConfig) {
  // The bundled `better-auth migrate` CLI cannot load src/lib/auth.ts — that
  // module barrel-imports the whole Next.js app (server-only, React, app
  // aliases) and is not loadable outside the bundler. Apply the migration
  // programmatically via the standalone runner instead.
  //
  // Prefer the self-contained bundle when present (Docker/prod): the Next
  // standalone runtime image prunes better-auth (only the runner uses it, not
  // the server), so the loose .mts cannot resolve it there. The Docker build
  // emits scripts/better-auth-migrate.bundle.mjs with better-auth + pg inlined.
  // In dev the bundle is absent → fall back to the .mts (Node type-stripping).
  const bundlePath = path.join(repoRoot, "scripts", "better-auth-migrate.bundle.mjs");
  const runnerPath = existsSync(bundlePath)
    ? bundlePath
    : path.join(repoRoot, "scripts", "better-auth-migrate.mts");
  const { runBetterAuthMigration } = await import(pathToFileURL(runnerPath).href);
  await runBetterAuthMigration(authConfig);
}

function createBackupFile(repoRoot, env, connectionString, filePath, schemas) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const schemaArgs = Array.isArray(schemas) && schemas.length > 0
    ? schemas.map((s) => `--schema=${s}`)
    : [];
  runPostgresCommand(
    repoRoot,
    env,
    "pg_dump",
    [
      "--format=plain",
      "--clean",
      "--if-exists",
      "--no-owner",
      "--no-privileges",
      ...schemaArgs,
      `--file=${filePath}`,
      connectionString,
    ],
    "Backup creation failed. Make sure pg_dump is installed and the database is reachable.",
    { cwd: repoRoot },
  );
}

function importBackupFile(repoRoot, env, connectionString, filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`Backup file not found: ${filePath}`);
  }

  runPostgresCommand(
    repoRoot,
    env,
    "psql",
    ["-v", "ON_ERROR_STOP=1", "-d", connectionString, "-f", filePath],
    "Backup import failed. Make sure psql is installed, the database is reachable, and the backup file is valid.",
    { cwd: repoRoot },
  );
}

function preCleanSchemas(repoRoot, env, connectionString, schemas) {
  const statements = schemas
    .map((s) => `DROP SCHEMA IF EXISTS ${quoteIdentifier(s)} CASCADE;`)
    .concat("CREATE SCHEMA IF NOT EXISTS public;")
    .join(" ");

  runPostgresCommand(
    repoRoot,
    env,
    "psql",
    ["-d", connectionString, "-c", statements],
    "Pre-import schema cleanup failed. Make sure psql is installed and the database is reachable.",
    { cwd: repoRoot },
  );
}

const PG_SYSTEM_SCHEMAS = new Set(["pg_catalog", "information_schema", "pg_toast"]);

/**
 * Derive the set of schemas a plain `pg_dump` will (re)create, read FROM THE DUMP
 * FILE itself — the restore contract, not a live query. Used to pre-clean a DB
 * before restoring a full-database `--clean --if-exists` dump (cinatra-cli#68).
 *
 * Why dump-derived, not a live `pg` query of the target DB: the dump is the exact
 * source of truth for what WILL be recreated. A live query can drop a schema the
 * dump won't restore, or miss one the dump WILL restore (leaving the `--clean`
 * `ALTER TABLE ... DROP CONSTRAINT` of an *inherited* partition-child pkey to
 * fight live objects — the original failure: `cannot drop inherited constraint`).
 * Dropping the schemas the dump recreates makes every `--clean` statement a no-op.
 *
 * `public` is ALWAYS included: it pre-exists so `pg_dump` emits no `CREATE SCHEMA
 * public`, yet it may hold tables (Nango keeps `knex_migrations` there) and stale
 * partition children — so it must be cleaned too. `preCleanSchemas` re-creates an
 * empty `public` afterward.
 *
 * Identifier parsing handles both pg_dump forms — unquoted (`CREATE SCHEMA nango;`)
 * and quoted with doubled-quote escaping (`CREATE SCHEMA "weird""schema";`).
 *
 * @param {string} dumpPath
 * @returns {string[]} unique schema names, always including `public`
 */
function extractSchemasFromDump(dumpPath) {
  const contents = readFileSync(dumpPath, "utf8");
  const schemas = new Set(["public"]);
  // `CREATE SCHEMA [IF NOT EXISTS] (<quoted> | <unquoted>);` at statement start.
  const pattern = /^\s*CREATE SCHEMA (?:IF NOT EXISTS )?(?:"((?:[^"]|"")+)"|([A-Za-z_][A-Za-z0-9_$]*))\s*;/gm;

  let match;
  while ((match = pattern.exec(contents)) !== null) {
    const quoted = match[1];
    const unquoted = match[2];
    const name = quoted !== undefined ? quoted.replaceAll('""', '"') : unquoted;
    if (!name || PG_SYSTEM_SCHEMAS.has(name)) {
      continue;
    }
    schemas.add(name);
  }

  return [...schemas];
}

function readBackupManifest(extractedBundleRoot) {
  const manifestPath = path.join(extractedBundleRoot, "manifest.json");
  if (!existsSync(manifestPath)) {
    return null;
  }

  try {
    return JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return null;
  }
}

function copyDataDirectoryIntoBundle(repoRoot, bundleRoot) {
  const sourceDataDirectory = path.join(repoRoot, DEFAULT_DATA_DIRECTORY);
  if (!existsSync(sourceDataDirectory)) {
    return false;
  }

  const destinationDataDirectory = path.join(bundleRoot, "files", DEFAULT_DATA_DIRECTORY);
  cpSync(sourceDataDirectory, destinationDataDirectory, {
    recursive: true,
    filter(source) {
      const relativePath = path.relative(sourceDataDirectory, source);
      if (!relativePath || relativePath === ".") {
        return true;
      }

      const basename = path.basename(source);
      if (isBackupArtifactName(basename)) {
        return false;
      }

      return true;
    },
  });

  return true;
}

function isBackupArtifactName(filename) {
  const lower = String(filename).toLowerCase();
  const isArchive = lower.endsWith(".sql") || lower.endsWith(".tar.gz") || lower.endsWith(".tgz");
  if (!isArchive) {
    return false;
  }

  return lower.startsWith("cinatra-backup-") || lower.startsWith("data-only-backup-");
}

function findLatestBackupFile(repoRoot) {
  const backupDirectory = path.join(repoRoot, DEFAULT_BACKUP_DIRECTORY);
  if (!existsSync(backupDirectory)) {
    return null;
  }

  const candidates = readdirSync(backupDirectory)
    .filter((name) => {
      const lower = name.toLowerCase();
      return lower.startsWith("cinatra-backup-") && (lower.endsWith(".tar.gz") || lower.endsWith(".tgz"));
    })
    .sort()
    .reverse();

  return candidates.length > 0 ? path.join(backupDirectory, candidates[0]) : null;
}

function restoreDataDirectoryFromBundle(repoRoot, extractedBundleRoot) {
  const restoredDataDirectory = path.join(extractedBundleRoot, "files", DEFAULT_DATA_DIRECTORY);
  if (!existsSync(restoredDataDirectory)) {
    return false;
  }

  const destinationDataDirectory = path.join(repoRoot, DEFAULT_DATA_DIRECTORY);
  const preservedBackupFiles = [];

  if (existsSync(destinationDataDirectory)) {
    for (const entry of readdirSync(destinationDataDirectory, { withFileTypes: true })) {
      if (!entry.isFile() || !isBackupArtifactName(entry.name)) {
        continue;
      }

      const sourcePath = path.join(destinationDataDirectory, entry.name);
      const tempPath = path.join(extractedBundleRoot, "__preserved_backups__", entry.name);
      mkdirSync(path.dirname(tempPath), { recursive: true });
      cpSync(sourcePath, tempPath);
      preservedBackupFiles.push({ tempPath, filename: entry.name });
    }
  }

  removePathIfExists(destinationDataDirectory);
  cpSync(restoredDataDirectory, destinationDataDirectory, { recursive: true });

  for (const preserved of preservedBackupFiles) {
    cpSync(preserved.tempPath, path.join(destinationDataDirectory, preserved.filename));
  }

  return true;
}

function writeBackupManifest(bundleRoot, manifest) {
  writeFileSync(path.join(bundleRoot, "manifest.json"), JSON.stringify(manifest, null, 2));
}

function createBackupBundle(repoRoot, env, appConnectionString, filePath) {
  if (isLegacySqlBackupPath(filePath)) {
    throw new Error('Full backups now use a bundle archive. Please choose a filename ending in ".tar.gz" or ".tgz".');
  }

  mkdirSync(path.dirname(filePath), { recursive: true });

  const schemaName = env.SUPABASE_SCHEMA?.trim() || "cinatra";
  const appSchemas = [schemaName, "public"];

  const tempDirectory = createTempDirectory("cinatra-backup-");
  const postgresDirectory = path.join(tempDirectory, "postgres");
  mkdirSync(postgresDirectory, { recursive: true });

  try {
    const appDumpPath = path.join(postgresDirectory, "cinatra.sql");
    createBackupFile(repoRoot, env, appConnectionString, appDumpPath, appSchemas);

    const nangoDatabaseUrl = getNangoDatabaseUrl(env);
    let includesNangoDatabase = false;
    if (nangoDatabaseUrl) {
      createBackupFile(repoRoot, env, nangoDatabaseUrl, path.join(postgresDirectory, "nango.sql"));
      includesNangoDatabase = true;
    }

    const includesDataDirectory = copyDataDirectoryIntoBundle(repoRoot, tempDirectory);

    writeBackupManifest(tempDirectory, {
      format: "cinatra-backup-bundle",
      version: 1,
      createdAt: new Date().toISOString(),
      includes: {
        cinatraDatabase: true,
        cinatraDatabaseSchemas: appSchemas,
        nangoDatabase: includesNangoDatabase,
        dataDirectory: includesDataDirectory,
      },
    });

    runCommandOrThrow(
      "tar",
      ["-czf", filePath, "-C", tempDirectory, "."],
      "Backup creation failed. Make sure tar is installed and the backup path is writable.",
      { cwd: repoRoot },
    );
  } finally {
    removePathIfExists(tempDirectory);
  }
}

function importBackupBundle(repoRoot, env, appConnectionString, filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`Backup file not found: ${filePath}`);
  }

  const tempDirectory = createTempDirectory("cinatra-backup-import-");

  try {
    runCommandOrThrow(
      "tar",
      ["-xzf", filePath, "-C", tempDirectory],
      "Backup import failed. Make sure tar is installed and the backup archive is valid.",
      { cwd: repoRoot },
    );

    // --- Pre-flight validation: check all prerequisites before touching any database ---

    const cinatraDumpPath = path.join(tempDirectory, "postgres", "cinatra.sql");
    if (!existsSync(cinatraDumpPath)) {
      throw new Error("Backup bundle is missing postgres/cinatra.sql.");
    }

    const nangoDumpPath = path.join(tempDirectory, "postgres", "nango.sql");
    let nangoDatabaseUrl = null;
    let nangoSchemas = null;
    if (existsSync(nangoDumpPath)) {
      nangoDatabaseUrl = getNangoDatabaseUrl(env);
      if (!nangoDatabaseUrl) {
        throw new Error(
          "This backup bundle contains a Nango database dump, but NANGO_DATABASE_URL or NANGO_DB_URL is not configured. " +
            "Set one of these environment variables, or remove postgres/nango.sql from the bundle to skip the Nango import.",
        );
      }
      // Derive the Nango schemas to pre-clean from the dump itself (the restore
      // contract). The Nango dump is a FULL-DB dump created with
      // `--clean --if-exists`; without a pre-clean those statements run against
      // the LIVE Nango DB and fail on inherited partition-child pkeys
      // (`cannot drop inherited constraint`, cinatra-cli#68). Read in pre-flight
      // (before any DB mutation) so a malformed dump aborts the whole import.
      nangoSchemas = extractSchemasFromDump(nangoDumpPath);
    }

    // --- Determine schemas to pre-clean ---

    const manifest = readBackupManifest(tempDirectory);
    const schemaName = env.SUPABASE_SCHEMA?.trim() || "cinatra";
    const schemas = manifest?.includes?.cinatraDatabaseSchemas ?? [schemaName, "public"];

    // --- Import ---

    preCleanSchemas(repoRoot, env, appConnectionString, schemas);
    importBackupFile(repoRoot, env, appConnectionString, cinatraDumpPath);

    if (nangoDatabaseUrl) {
      // Mirror the app-DB pre-clean for Nango: DROP the dump's schemas CASCADE so
      // the dump's own `--clean` ALTER/DROP statements become no-ops, then restore
      // into the cleaned DB (cinatra-cli#68).
      preCleanSchemas(repoRoot, env, nangoDatabaseUrl, nangoSchemas);
      importBackupFile(repoRoot, env, nangoDatabaseUrl, nangoDumpPath);
    }

    restoreDataDirectoryFromBundle(repoRoot, tempDirectory);
  } finally {
    removePathIfExists(tempDirectory);
  }
}

async function maybeRunBetterAuthMigrate(client, repoRoot, authConfig) {
  const tableState = await readAuthTableState(client);
  if (tableState.present.length === AUTH_TABLES.length) {
    return {
      action: "skipped",
      reason: "auth tables already present",
    };
  }

  if (tableState.present.length > 0) {
    throw new Error(
      `Better Auth appears partially initialized. Missing tables: ${tableState.missing.join(", ")}. ` +
        `Use "cinatra instance reset --yes" for a clean rebuild in development, or start from a clean production database.`,
    );
  }

  await runBetterAuthMigrate(repoRoot, authConfig);
  return {
    action: "ran",
    reason: "fresh auth schema created",
  };
}

async function resetDevelopmentData(client, schemaName, purgeAppData) {
  if (purgeAppData) {
    await client.query(`drop schema if exists ${quoteIdentifier(schemaName)} cascade`);
  }

  // Drop EVERY Better Auth table — derived from the single `AUTH_TABLES` source
  // of truth so the reset list can never drift from the table set the setup
  // re-provision (`maybeRunBetterAuthMigrate` → `readAuthTableState`) checks
  // against (cinatra-cli#70). A hard-coded subset left `team`/`teamMember`
  // behind, so the post-reset `runSetup` saw a PARTIAL auth schema and refused
  // to rebuild ("Better Auth appears partially initialized"), leaving the
  // instance un-bootable. `cascade` handles FK dependency order regardless of
  // listing order; identifiers are quoted (the names are mixed-case, e.g.
  // "oauthClient", "teamMember").
  const authTableList = AUTH_TABLES.map((name) => `public.${quoteIdentifier(name)}`).join(",\n        ");
  await client.query(
    `
      drop table if exists
        ${authTableList}
      cascade
    `,
  );
}

// Postgres codes for "that schema does not exist" / "that table does not
// exist". Those are the ONLY read failures that legitimately mean "nothing was
// recorded" — on a checkout that has never been set up.
const NOTHING_RECORDED_PG_CODES = new Set(["3F000", "42P01"]);

/**
 * Read the registry namespaces the app recorded, BEFORE the purge drops the
 * schema that holds them (cinatra-cli#208). One query over the two metadata
 * keys that can name a Verdaccio user this instance minted.
 *
 * An absent schema/table reads as "nothing recorded". ANY OTHER failure throws,
 * on purpose: this runs before the destructive drop, so failing here costs
 * nothing, while swallowing it would drop the schema and then report "no
 * registry user was recorded" — destroying the only evidence of which users to
 * clean up and lying about it in the same breath.
 */
async function readAppOwnedRegistryNamespaces(client, schemaName) {
  let result;
  try {
    result = await client.query(
      `select key, value from ${quoteIdentifier(schemaName)}.metadata where key = any($1::text[])`,
      [[INSTANCE_IDENTITY_METADATA_KEY, PENDING_PROVISION_METADATA_KEY]],
    );
  } catch (err) {
    if (NOTHING_RECORDED_PG_CODES.has(err?.code)) return [];
    throw new Error(
      `Could not read the instance registry namespaces from ${schemaName}.metadata, so the reset ` +
        `stopped before purging anything: ${err?.message ?? err}`,
      { cause: err },
    );
  }

  // A row that EXISTS but is not a record is not "nothing recorded" — it may be
  // the record of a minted registry user in a shape this code does not
  // understand. Purging past it would strand that user with no trace of its
  // name, so stop here instead (still before the drop). A literal JSON `null` is
  // NOT such a case: that is how the app clears its pending-provision stash.
  const byKey = new Map();
  for (const row of result.rows) {
    const parsed = parseMetadataRow(row.value);
    if (!parsed.ok) {
      throw new Error(
        `The ${schemaName}.metadata row "${row.key}" is present but unreadable, so the reset ` +
          `stopped before purging anything. It may name a registry user that the purge would ` +
          `strand. Inspect or remove that row, then run the reset again.`,
      );
    }
    byKey.set(row.key, parsed.value);
  }

  return collectAppOwnedRegistryNamespaces({
    identity: byKey.get(INSTANCE_IDENTITY_METADATA_KEY),
    pendingProvision: byKey.get(PENDING_PROVISION_METADATA_KEY),
  });
}

async function resolveAppDataPurgePreference(argv) {
  const wantsPurge = argv.includes("--purge-app-data");
  const wantsKeep = argv.includes("--keep-app-data");

  if (wantsPurge && wantsKeep) {
    throw new Error('Choose only one of --purge-app-data or --keep-app-data.');
  }

  if (wantsPurge) {
    return true;
  }

  if (wantsKeep) {
    return false;
  }

  return promptYesNo(
    "Do you also want to purge app-generated workspace data such as campaigns, drafts, blog data, source data, skills, notifications, and related package-owned records?",
  );
}

async function resolveBackupPreference(argv) {
  const wantsBackup = argv.includes("--backup");
  const wantsSkipBackup = argv.includes("--no-backup");

  if (wantsBackup && wantsSkipBackup) {
    throw new Error("Choose only one of --backup or --no-backup.");
  }

  if (wantsBackup) {
    return true;
  }

  if (wantsSkipBackup) {
    return false;
  }

  return promptYesNo("Do you want to create a full backup first?");
}

async function gatherStatus(client, schemaName) {
  const authTableState = await readAuthTableState(client);
  const userCount = await readUserCount(client);
  const mcpSettings = await readMetadataValue(client, schemaName, MCP_SETTINGS_KEY, {});
  const jwksRowCount = await readJwksRowCount(client);

  // DB-presence health only (no network mint): "absent" = jwks table missing,
  // "no-keys" = table present but empty (Better Auth will lazily createJwk on
  // first sign), "present" = at least one key row. Decryptability is proven by
  // the live token-mint probe in `ensureDecryptableJwks` (runSetup), not here.
  const jwksHealth =
    jwksRowCount === null ? "absent" : jwksRowCount === 0 ? "no-keys" : "present";

  return {
    authTablesPresent: authTableState.present,
    authTablesMissing: authTableState.missing,
    userCount,
    mcpPublicBaseUrl: mcpSettings?.publicBaseUrl ?? null,
    selfMcpClientId: mcpSettings?.selfClient?.clientId ?? null,
    jwksHealth,
    jwksKeyCount: jwksRowCount,
  };
}

// ===========================================================================
// `cinatra doctor` — content-editor write-path self-check (cinatra#260 Step 5)
// ===========================================================================
//
// A READ-ONLY, idempotent self-check that proves the full LLM→CMS write path the
// other four steps provision piecemeal: token mint → public URL → provider
// reaches /api/mcp → CMS write. The tools/list links require no tool by name:
// which tools an instance lists depends on what is installed. It mutates NOTHING
// (no rotate, no DDL, no credential writes) and never prints a
// token/secret/Bearer/app-password — only statuses, booleans, and HTTP status
// codes.
//
// Each assertion yields { id, label, verdict, detail, remediation }:
//   - "pass"  the chain link is PROVEN true.
//   - "fail"  the chain link is PROVEN false (a real provisioning gap).
//   - "skip"  the link could NOT be proven because a dependency is down (app
//             not running, CMS container down, public URL unreachable, docker
//             absent). A SKIP is NEVER a PASS — the operator is told to re-run
//             `cinatra doctor` once the relevant service is up. The standalone
//             subcommand is the authoritative post-boot gate.
//
// The CLI is a plain .mjs with no Next path aliases and no `server-only`
// runtime, so it CANNOT import the TS credential helpers in packages/llm/** or
// packages/mcp-server/** (forbidden to modify), nor the host-app TS probes in
// src/lib/**. The doctor therefore re-derives the same read-only logic over
// direct DB reads + HTTP/docker probes. Where a TS helper is the model, the
// behavior is mirrored (not imported) and the source is cited.

// Bounded timeout for every doctor HTTP probe. A reachable-but-stalled endpoint
// must never hang setup or the standalone command.
const DOCTOR_HTTP_TIMEOUT_MS = 5000;

// Local CMS endpoints + the container names `src/lib/dev-auto-setup.ts` expects
// (default compose naming `<project>-<service>-<N>`; the boot auto-setup path
// hardcodes these, so the doctor mirrors that expectation rather than guessing).
const DOCTOR_WORDPRESS = {
  containerName: "cinatra-wordpress-1",
  siteUrl: "http://localhost:8080",
  // Routes probed WITHOUT a secret — pure reachability/route-presence (codex
  // must-fix: a bare /wp/v2 root would not catch the abilities-api/mcp-adapter
  // boot failure the uat-gate hit). `/mcp/mcp-adapter-default-server` is served
  // only when the mcp-adapter plugin is active (see src/lib/wordpress-mcp-connection.ts).
  restRootPath: "/index.php?rest_route=/wp/v2",
  mcpAdapterPath: "/index.php?rest_route=/mcp/mcp-adapter-default-server",
  // Plugins that must be ACTIVE for the WP MCP write path (codex must-fix).
  requiredPlugins: ["cinatra", "abilities-api", "mcp-adapter"],
};
const DOCTOR_DRUPAL = {
  containerName: "cinatra-drupal-1",
  siteUrl: "http://localhost:8082",
  // `/_mcp_tools` is served only when the cinatra mcp_tools route is installed
  // (see src/lib/drupal-mcp-connection.ts classifier).
  mcpToolsPath: "/_mcp_tools",
  requiredModule: "cinatra",
};
// The shared WayFlow agent runtime (docker-compose.yml `wayflow` service).
// Profile-gated, so a default dev bring-up never starts it: the exact
// fresh-install state where every agent run dies with ECONNREFUSED against
// :3010. `/.health` is the loader's own contract (returns
// {"status":"ok"|"degraded","agents":<count>,...}); the compose healthcheck
// treats BOTH ok and degraded as healthy (a single broken agent must not
// condemn the runtime), and the doctor mirrors that.
//
// The container is resolved by Compose LABELS (project + service), NOT a fixed
// `cinatra-wayflow-1` name: `runDevWayflow` starts Compose without `-p`, so the
// effective project comes from COMPOSE_PROJECT_NAME or the checkout directory
// basename — under a custom project name a fixed-name lookup reported a RUNNING
// runtime as down and printed a useless start hint.
const DOCTOR_WAYFLOW = {
  service: "wayflow",
};

// cinatra#2654 — probe the endpoint THIS instance publishes. An isolated
// instance remaps the WayFlow host port and re-points WAYFLOW_BASE_URL in its
// own `.env.local`, so a hardcoded :3010 would probe the DEFAULT instance's
// runtime and report another stack's health as this one's.
//
// cinatra-cli#233 — and so it REFUSES rather than defaulting: an absent or
// unparseable value returns null, and the caller derives the endpoint from what
// this instance's own container actually publishes (below) or reports the
// endpoint as undetermined. A wrong endpoint is worse than no endpoint — it
// reports another stack's readiness as this one's.
function wayflowOriginFromEnv(env = {}) {
  const raw = typeof env.WAYFLOW_BASE_URL === "string" ? env.WAYFLOW_BASE_URL.trim() : "";
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

/** The recorded endpoint's `/.health` URL, or null when none is recorded. */
function wayflowHealthUrlFromEnv(env = {}) {
  const origin = wayflowOriginFromEnv(env);
  return origin ? `${origin}${WAYFLOW_HEALTH_PATH}` : null;
}

// Resolve the effective Compose project name the way `docker compose` itself
// does when no `-p` is passed (the wayflow start path passes none): an explicit
// COMPOSE_PROJECT_NAME wins, else the checkout directory's basename, normalized
// per Compose's rules (lowercased, chars outside [a-z0-9_-] dropped, leading
// separators trimmed so the name starts alphanumeric).
function effectiveComposeProjectName(repoRoot, env = process.env) {
  const explicit =
    typeof env.COMPOSE_PROJECT_NAME === "string" ? env.COMPOSE_PROJECT_NAME.trim() : "";
  const raw = explicit || path.basename(repoRoot ?? "");
  return raw.toLowerCase().replace(/[^a-z0-9_-]/g, "").replace(/^[_-]+/, "");
}

function makeAssertion(id, label, verdict, detail, remediation) {
  return { id, label, verdict, detail, remediation: remediation ?? null };
}

// Derive the configured public MCP server URL the SAME way the runtime read does
// (packages/mcp-server/src/llm-credentials.ts getMcpPublicBaseUrl + getPublicMcpServerUrl):
// drop source==="cli" (retired tunnel), URL-parse to origin-only (a legacy
// pathful row is normalized, NOT rejected — `normalizeOptionalUrl` would drift
// from runtime here, codex must-fix), then append /api/mcp. Returns null when no
// usable URL is configured. Pure; no network.
function deriveConfiguredPublicMcpUrl(mcpServerSettings) {
  const raw = mcpServerSettings ?? {};
  if (raw.publicBaseUrlSource === "cli") return null;
  const value = typeof raw.publicBaseUrl === "string" ? raw.publicBaseUrl.trim() : "";
  if (!value) return null;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return `${parsed.protocol}//${parsed.host}/api/mcp`;
}

// Assertions 1+2 — creds provisioned AND public URL set, asserted as ONE AND
// (this IS hasLlmMcpAccess(): two independent green lines are the documented
// false-PASS trap — never repeat it). Pure DB reads.
async function doctorAssertLlmMcpAccess(client, schemaName) {
  const llmAccess = await readMetadataValue(client, schemaName, LLM_MCP_SETTINGS_KEY, {});
  const providerIds = Object.keys(llmAccess?.providers ?? {});
  const hasCredentials = providerIds.length > 0;

  const mcpServer = await readMetadataValue(client, schemaName, MCP_SETTINGS_KEY, {});
  const publicMcpUrl = deriveConfiguredPublicMcpUrl(mcpServer);
  const hasPublicUrl = Boolean(publicMcpUrl);

  // SINGLE AND. hasLlmMcpAccess === hasCredentials && hasPublicUrl.
  const ok = hasCredentials && hasPublicUrl;

  let detail;
  if (ok) {
    detail = `${providerIds.length} provider(s); public MCP URL configured`;
  } else if (hasCredentials && !hasPublicUrl) {
    detail = `${providerIds.length} provider(s) provisioned, but NO public MCP URL is set`;
  } else if (!hasCredentials && hasPublicUrl) {
    detail = "public MCP URL set, but NO LLM provider credentials are provisioned";
  } else {
    detail = "no LLM provider credentials and no public MCP URL";
  }

  const assertion = makeAssertion(
    "llm-mcp-access",
    "LLM MCP access (creds AND public URL — single AND)",
    ok ? "pass" : "fail",
    detail,
    ok
      ? null
      : "Run `cinatra instance setup dev` (provisions provider creds), then `cinatra instance tunnel start` " +
        "(or paste a public URL at /configuration/development?tab=tunnel) to set the public MCP URL.",
  );

  // cinatra-cli#104 — at the SETUP TAIL, "creds provisioned but no public MCP
  // URL" is the EXPECTED pre-tunnel state: Tailscale has not been configured
  // yet, so no public URL can be established. That gap is non-fatal by design (a
  // local dev instance is fully usable without it), so the tail should render it
  // as a single actionable NOTICE — not a ✗ FAIL that reads as a broken setup.
  // The verdict stays "fail" so the STANDALONE `cinatra doctor` (which ignores
  // `tailNotice`) remains the authoritative gate and still FAILs, and the tail's
  // exit-code logic (which keys only on dev-apps-presence) is unaffected.
  if (hasCredentials && !hasPublicUrl) {
    assertion.tailNotice = {
      label: "Hosted LLM-MCP access (Tailscale)",
      detail:
        `${providerIds.length} LLM provider(s) provisioned; hosted LLM-MCP access is unavailable ` +
        "until Tailscale is configured and a public MCP URL is set",
      hint:
        "Run `cinatra instance tunnel start` to configure Tailscale and enable hosted LLM-MCP access " +
        "(or paste an operator-managed public URL at /configuration/development?tab=tunnel). " +
        "Local dev works without it.",
    };
  }

  return {
    assertion,
    // Surfaced to later assertions; never logged.
    providers: llmAccess?.providers ?? {},
    publicMcpUrl,
  };
}

// Internal-only token mint that RETURNS the minted token so assertions 4+5 can
// reuse it. Kept private to gatherDoctorReport — the token is NEVER placed in an
// assertion object or any log (the public `probeTokenMint` deliberately returns
// no token; codex must-fix). Mirrors exchangeClientCredentials in
// src/app/configuration/mcp/llm-access/test/route.ts.
async function doctorMintToken({ origin, clientId, clientSecret, scope, fetchImpl }) {
  const tokenEndpoint = `${origin}/api/auth/oauth2/token`;
  const resource = `${origin}/api/mcp`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOCTOR_HTTP_TIMEOUT_MS);
  try {
    let response;
    try {
      const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
      response = await fetchImpl(tokenEndpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: `Basic ${basic}`,
        },
        body: new URLSearchParams({ grant_type: "client_credentials", scope, resource }),
        signal: controller.signal,
      });
    } catch {
      // Transport failure or request-phase timeout → app is down/unreachable.
      return { outcome: "app-down", token: null };
    }
    if (!response.ok) {
      return { outcome: "error", status: response.status, token: null };
    }
    let tokenData = null;
    try {
      tokenData = await response.json();
    } catch (err) {
      if (err && (err.name === "AbortError" || controller.signal.aborted)) {
        return { outcome: "app-down", token: null };
      }
      tokenData = null;
    }
    if (tokenData && typeof tokenData.access_token === "string" && tokenData.access_token.length > 0) {
      return { outcome: "ok", status: response.status, token: tokenData.access_token };
    }
    return { outcome: "error", status: response.status, token: null };
  } finally {
    clearTimeout(timer);
  }
}

// Assertion 3 — token-mint smoke. Reports HTTP status + token-present boolean
// ONLY. Returns the token privately for 4+5. SKIP (never PASS) when the app/token
// endpoint is unreachable.
async function doctorAssertTokenMint({ origin, providers, fetchImpl }) {
  // Pick the first provisioned provider with a usable client_credentials pair.
  const entry = Object.values(providers ?? {}).find(
    (p) => p && typeof p.clientId === "string" && typeof p.clientSecret === "string" && p.clientId && p.clientSecret,
  );
  if (!entry) {
    return {
      assertion: makeAssertion(
        "token-mint",
        "Token-mint smoke (client_credentials)",
        "skip",
        "no LLM provider credentials to mint with",
        "Run `cinatra instance setup dev` to provision LLM provider OAuth clients first.",
      ),
      token: null,
    };
  }
  const scope = typeof entry.scope === "string" && entry.scope ? entry.scope : LLM_MCP_CLIENT_SCOPE;
  const result = await doctorMintToken({
    origin,
    clientId: entry.clientId,
    clientSecret: entry.clientSecret,
    scope,
    fetchImpl,
  });
  if (result.outcome === "ok") {
    return {
      assertion: makeAssertion(
        "token-mint",
        "Token-mint smoke (client_credentials)",
        "pass",
        `HTTP ${result.status}; access_token present: true`,
      ),
      token: result.token,
    };
  }
  if (result.outcome === "app-down") {
    return {
      assertion: makeAssertion(
        "token-mint",
        "Token-mint smoke (client_credentials)",
        "skip",
        `local token endpoint at ${origin} unreachable or timed out`,
        "Start the app (`pnpm dev`), then re-run `cinatra doctor`.",
      ),
      token: null,
    };
  }
  return {
    assertion: makeAssertion(
      "token-mint",
      "Token-mint smoke (client_credentials)",
      "fail",
      `HTTP ${result.status ?? "?"}; access_token present: false`,
      "Token mint failed. Check the OAuth client/scope and JWKS decryptability " +
        "(`cinatra instance setup dev` self-heals JWKS once the app is up).",
    ),
    token: null,
  };
}

// How many pages of one tools/list the doctor follows before it gives up, and how
// long the whole list may take, so a broken or slow server cannot keep it
// reading for ever. DOCTOR_HTTP_TIMEOUT_MS bounds each single page.
const DOCTOR_TOOLS_LIST_MAX_PAGES = 100;
const DOCTOR_TOOLS_LIST_TOTAL_TIMEOUT_MS = 30000;

// How much of a JSON-RPC error message is shown.
const DOCTOR_RPC_MESSAGE_MAX_CHARS = 120;

// Read a WHOLE tools/list: follow `nextCursor` until a page carries none (absent
// or null; an empty string is a cursor like any other, as the MCP specification
// says). Returns { outcome: "ok"|"unreachable"|"error"|"incomplete", status?,
// page?, tools?: string[], reason?: string }. Only "ok" carries tools, each name
// once: a partial list is never returned.
async function doctorToolsList({ url, token, fetchImpl }) {
  const deadline = Date.now() + DOCTOR_TOOLS_LIST_TOTAL_TIMEOUT_MS;
  const tooSlow = {
    outcome: "unreachable",
    reason: `tools/list did not finish within ${DOCTOR_TOOLS_LIST_TOTAL_TIMEOUT_MS / 1000} s`,
  };
  const tools = new Set();
  const seenCursors = new Set();
  let cursor;
  for (let page = 1; page <= DOCTOR_TOOLS_LIST_MAX_PAGES; page += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return tooSlow;
    const timeoutMs = Math.min(DOCTOR_HTTP_TIMEOUT_MS, remaining);
    const result = await doctorToolsListPage({ url, token, cursor, page, timeoutMs, fetchImpl });
    // A page that was cut short by what was left of the whole bound.
    if (result.timedOut && timeoutMs < DOCTOR_HTTP_TIMEOUT_MS) return tooSlow;
    if (result.outcome !== "ok") return { ...result, page };
    for (const name of result.tools) tools.add(name);
    cursor = result.nextCursor;
    if (cursor === undefined || cursor === null) {
      return { outcome: "ok", status: result.status, tools: [...tools] };
    }
    if (typeof cursor !== "string") {
      return { outcome: "incomplete", reason: "tools/list returned a page cursor that is not text" };
    }
    if (seenCursors.has(cursor)) {
      return { outcome: "incomplete", reason: "tools/list repeated a page cursor" };
    }
    seenCursors.add(cursor);
  }
  return { outcome: "incomplete", reason: `tools/list did not end after ${DOCTOR_TOOLS_LIST_MAX_PAGES} pages` };
}

// The code and the cut-short message of a JSON-RPC error, for a FAIL detail. The
// minted Bearer is blanked should a server echo it.
function doctorRpcErrorText(error, token) {
  const code = Number.isInteger(error?.code) ? ` ${error.code}` : "";
  const message = typeof error?.message === "string" ? error.message : "";
  const shown = message
    .split(token)
    .join("[token]")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .slice(0, DOCTOR_RPC_MESSAGE_MAX_CHARS);
  return `JSON-RPC error${code}${shown ? `: ${shown}` : ""}`;
}

// POST a JSON-RPC tools/list for ONE page with a Bearer and classify. Returns
// { outcome: "ok"|"unreachable"|"error"|"incomplete", status?, tools?: string[],
// nextCursor?, timedOut?, reason? }. An answer is "ok" only when it holds a tool
// list whose every entry has a name. Bounded timeout. The Bearer is NEVER logged,
// and of a response body only a JSON-RPC error's code and cut-short message are
// shown.
async function doctorToolsListPage({ url, token, cursor, page, timeoutMs, fetchImpl }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const unreachable = () => ({ outcome: "unreachable", timedOut: controller.signal.aborted });
  const incomplete = (what) => ({ outcome: "incomplete", reason: `tools/list page ${page} ${what}` });
  try {
    let response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: page,
          method: "tools/list",
          params: cursor === undefined ? {} : { cursor },
        }),
        signal: controller.signal,
      });
    } catch {
      return unreachable();
    }
    if (!response.ok) {
      return { outcome: "error", status: response.status };
    }
    let data = null;
    try {
      data = await response.json();
    } catch (err) {
      if (err && (err.name === "AbortError" || controller.signal.aborted)) {
        return unreachable();
      }
      return incomplete("answered without a tool list (the answer is not JSON)");
    }
    if (data?.error !== undefined && data.error !== null) {
      return incomplete(`answered without a tool list (${doctorRpcErrorText(data.error, token)})`);
    }
    if (!Array.isArray(data?.result?.tools)) {
      return incomplete("answered without a tool list");
    }
    const tools = data.result.tools.map((t) => t?.name);
    if (!tools.every((name) => typeof name === "string" && name !== "")) {
      return incomplete("holds a tool entry without a name");
    }
    return { outcome: "ok", status: response.status, tools, nextCursor: data.result.nextCursor };
  } finally {
    clearTimeout(timer);
  }
}

// Assertion 4 — LOCAL /api/mcp tools/list. SKIP when no token (depends on 3) or
// the endpoint is unreachable. PASS requires at least one tool. No tool is
// required by name: which tools an instance lists depends on what is installed
// and changes between releases. Returns { assertion, tools }; `tools` is the
// listed names (assertion 5 compares against them), or null when there is no
// list.
async function doctorAssertLocalToolsList({ origin, token, fetchImpl }) {
  const entry = (verdict, detail, remediation, tools = null) => ({
    assertion: makeAssertion("local-tools-list", "Local /api/mcp tools/list", verdict, detail, remediation),
    tools,
  });
  if (!token) {
    return entry(
      "skip",
      "no minted token (token-mint did not succeed)",
      "Start the app (`pnpm dev`), then re-run `cinatra doctor`.",
    );
  }
  const result = await doctorToolsList({ url: `${origin}/api/mcp`, token, fetchImpl });
  if (result.outcome === "unreachable") {
    return entry(
      "skip",
      result.reason
        ? `local /api/mcp at ${origin}: ${result.reason}`
        : `local /api/mcp at ${origin} unreachable or timed out`,
      "Start the app (`pnpm dev`), then re-run `cinatra doctor`.",
    );
  }
  if (result.outcome === "error") {
    return entry(
      "fail",
      `tools/list returned HTTP ${result.status}` + (result.page > 1 ? ` on page ${result.page}` : ""),
      "The MCP server rejected the minted Bearer. Re-run `cinatra instance setup dev` once the app is up.",
    );
  }
  if (result.outcome === "incomplete") {
    return entry("fail", result.reason, "Check the app log, then re-run `cinatra doctor`.");
  }
  if (result.tools.length > 0) {
    return entry("pass", `${result.tools.length} tool(s)`, undefined, result.tools);
  }
  return entry(
    "fail",
    "tools/list returned 0 tools",
    "The server answered with no tools. Check the app log and the MCP scope, then re-run `cinatra doctor`.",
  );
}

// Assertion 5 — PUBLIC reachability (codex must-fix: a real e2e proof, not just
// local). POST the CONFIGURED public MCP URL with the minted Bearer. SKIP when no
// public URL (covered by the 1+2 FAIL) or no token, or when the hosted endpoint
// is unreachable. PASS requires the public endpoint to answer tools/list with at
// least one tool and, when there is a local list, with every name on it.
async function doctorAssertPublicReachability({ publicMcpUrl, token, localTools, fetchImpl }) {
  if (!publicMcpUrl) {
    return makeAssertion(
      "public-reachability",
      "Public MCP URL reachability (provider-facing tools/list)",
      "skip",
      "no public MCP URL configured (see the LLM-MCP-access assertion)",
      "Set a public MCP URL via `cinatra instance tunnel start` or the dev tunnel tab, then re-run `cinatra doctor`.",
    );
  }
  if (!token) {
    return makeAssertion(
      "public-reachability",
      "Public MCP URL reachability (provider-facing tools/list)",
      "skip",
      "no minted token (token-mint did not succeed)",
      "Start the app (`pnpm dev`), then re-run `cinatra doctor`.",
    );
  }
  const result = await doctorToolsList({ url: publicMcpUrl, token, fetchImpl });
  if (result.outcome === "unreachable") {
    return makeAssertion(
      "public-reachability",
      "Public MCP URL reachability (provider-facing tools/list)",
      "skip",
      result.reason
        ? `public ${result.reason}`
        : "the configured public MCP URL is unreachable or timed out (DNS/cert may still be propagating)",
      "Confirm the public URL is live (`cinatra instance tunnel status`), then re-run `cinatra doctor`.",
    );
  }
  if (result.outcome === "error") {
    return makeAssertion(
      "public-reachability",
      "Public MCP URL reachability (provider-facing tools/list)",
      "fail",
      `public tools/list returned HTTP ${result.status}` + (result.page > 1 ? ` on page ${result.page}` : ""),
      "The hosted endpoint rejected the minted Bearer (origin/audience mismatch). " +
        "Re-run `cinatra instance setup dev` so the public URL + trusted origins reconcile.",
    );
  }
  if (result.outcome === "incomplete") {
    return makeAssertion(
      "public-reachability",
      "Public MCP URL reachability (provider-facing tools/list)",
      "fail",
      `public ${result.reason}`,
      "Confirm the public MCP URL points at THIS instance and check the app log, then re-run `cinatra doctor`.",
    );
  }
  // A public endpoint that lacks a tool the local one lists serves a stale or
  // wrong instance and must NOT pass. Counts only in the detail.
  const listed = new Set(result.tools);
  const missing = (localTools ?? []).filter((name) => !listed.has(name)).length;
  if (result.tools.length > 0 && missing === 0) {
    return makeAssertion(
      "public-reachability",
      "Public MCP URL reachability (provider-facing tools/list)",
      "pass",
      `public endpoint answered tools/list with ${result.tools.length} tool(s)` +
        (localTools ? "; every local tool is listed" : "; no local list to compare"),
    );
  }
  return makeAssertion(
    "public-reachability",
    "Public MCP URL reachability (provider-facing tools/list)",
    "fail",
    result.tools.length === 0
      ? "public tools/list returned 0 tools"
      : `public tools/list is missing ${missing} of the ${localTools.length} tool(s) the local endpoint lists — the public endpoint may be stale/wrong`,
    "Confirm the public MCP URL points at THIS instance; re-run `cinatra instance setup dev`.",
  );
}

// Run a docker read (`docker ps` / `docker exec ... <read-only command>`) via the
// injected runner. Returns { ok, stdout } — never throws. Read-only only.
function doctorDockerRun(dockerImpl, args) {
  try {
    const r = dockerImpl(args);
    return { ok: (r?.status ?? -1) === 0, stdout: typeof r?.stdout === "string" ? r.stdout : "" };
  } catch {
    return { ok: false, stdout: "" };
  }
}

function doctorContainerRunning(dockerImpl, containerName) {
  const r = doctorDockerRun(dockerImpl, [
    "ps",
    "--filter",
    `name=^/${containerName}$`,
    "--format",
    "{{.Names}}",
  ]);
  return r.ok && r.stdout.trim() === containerName;
}

// HEAD/GET an HTTP path without a secret, returning the status code (or null on a
// transport error/timeout). Read-only reachability/route-presence only.
async function doctorHttpStatus({ url, fetchImpl, method = "GET" }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOCTOR_HTTP_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, { method, signal: controller.signal });
    return response.status;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Classify a no-secret route-presence probe like the runtime classifiers
// (src/lib/drupal-mcp-connection.ts, src/lib/wordpress-mcp-connection.ts):
//   - 200 / 401 / 403 / 405 → "present" (the route exists; auth-gated or
//     HEAD-unsupported still proves the plugin/module is installed)
//   - 404                   → "not-installed" (the route/plugin is absent → FAIL)
//   - null (transport/timeout) OR ANY OTHER status (5xx, 3xx, unexpected) →
//     "unreachable" (codex must-fix: a 500/502/503/3xx is NOT proof of presence
//     and must SKIP, never PASS).
function classifyRouteStatus(status) {
  if (status === null || status === undefined) return "unreachable";
  if (status === 200 || status === 401 || status === 403 || status === 405) return "present";
  if (status === 404) return "not-installed";
  return "unreachable";
}

// Assertions 6+7 — WP container + plugin readiness (read-only). Probes WITHOUT
// any secret (codex must-fix: this is a READINESS proxy, NOT a credential-validity
// claim — a .mjs cannot read the Nango-stored secret). SKIP (never PASS) when
// docker/container/CMS is down.
async function doctorAssertWordPressReadiness({ fetchImpl, dockerImpl }) {
  const id = "wordpress-readiness";
  const label = "WordPress container + plugin readiness (read-only)";
  if (!doctorContainerRunning(dockerImpl, DOCTOR_WORDPRESS.containerName)) {
    return makeAssertion(
      id,
      label,
      "skip",
      `${DOCTOR_WORDPRESS.containerName} not running`,
      "Start the WordPress dev container (`cinatra instance wordpress start`), then re-run `cinatra doctor`.",
    );
  }
  // Route-presence probe (no secret), classified like the runtime classifier:
  // 200/401/403/405 = present, 404 = not-installed (FAIL), null/5xx/3xx/other =
  // unreachable → SKIP (codex must-fix: a 500/502/503/3xx is NOT proof of presence).
  const adapterStatus = await doctorHttpStatus({
    url: `${DOCTOR_WORDPRESS.siteUrl}${DOCTOR_WORDPRESS.mcpAdapterPath}`,
    fetchImpl,
  });
  const adapterClass = classifyRouteStatus(adapterStatus);
  if (adapterClass === "unreachable") {
    return makeAssertion(
      id,
      label,
      "skip",
      `${DOCTOR_WORDPRESS.siteUrl} not answering the mcp-adapter route (HTTP ${adapterStatus ?? "no-response"}) — container booting?`,
      "Wait for WordPress to finish booting, then re-run `cinatra doctor`.",
    );
  }
  if (adapterClass === "not-installed") {
    return makeAssertion(
      id,
      label,
      "fail",
      `mcp-adapter route absent (HTTP ${adapterStatus}) — the WP MCP plugins are not active`,
      "Re-run the WP container entrypoint / `cinatra instance setup dev`; ensure cinatra, abilities-api, and mcp-adapter are active.",
    );
  }
  // Read-only plugin-active list via wp-cli.
  const pluginList = doctorDockerRun(dockerImpl, [
    "exec",
    DOCTOR_WORDPRESS.containerName,
    "wp",
    "plugin",
    "list",
    "--status=active",
    "--field=name",
    "--allow-root",
  ]);
  const activePlugins = pluginList.ok
    ? pluginList.stdout.split("\n").map((l) => l.trim()).filter(Boolean)
    : null;
  const missingPlugins =
    activePlugins === null
      ? null
      : DOCTOR_WORDPRESS.requiredPlugins.filter((p) => !activePlugins.includes(p));
  if (missingPlugins === null) {
    // Route present but couldn't list plugins (wp-cli unavailable) — readiness
    // is partially proven; do not claim PASS, warn.
    return makeAssertion(
      id,
      label,
      "skip",
      `mcp-adapter route present (HTTP ${adapterStatus}) but wp-cli plugin list was unavailable`,
      "Re-run `cinatra doctor` once wp-cli is reachable in the container.",
    );
  }
  if (missingPlugins.length > 0) {
    return makeAssertion(
      id,
      label,
      "fail",
      `inactive required plugin(s): ${missingPlugins.join(", ")}`,
      "Activate the missing plugin(s) or re-run the WP entrypoint / `cinatra instance setup dev`.",
    );
  }
  return makeAssertion(
    id,
    label,
    "pass",
    `container up; mcp-adapter route present (HTTP ${adapterStatus}); active: ${DOCTOR_WORDPRESS.requiredPlugins.join(", ")}`,
  );
}

// Drupal container + module readiness (read-only, no secret).
async function doctorAssertDrupalReadiness({ fetchImpl, dockerImpl }) {
  const id = "drupal-readiness";
  const label = "Drupal container + module readiness (read-only)";
  if (!doctorContainerRunning(dockerImpl, DOCTOR_DRUPAL.containerName)) {
    return makeAssertion(
      id,
      label,
      "skip",
      `${DOCTOR_DRUPAL.containerName} not running`,
      "Start the Drupal dev container (`cinatra instance drupal start`), then re-run `cinatra doctor`.",
    );
  }
  // `/_mcp_tools` is served only when the cinatra mcp_tools route is installed.
  // Classify like src/lib/drupal-mcp-connection.ts: 200/401/403/405 = present,
  // 404 = not_installed (FAIL), null/5xx/3xx/other = unreachable → SKIP (codex
  // must-fix: a 500/502/503/3xx is NOT proof of presence).
  const status = await doctorHttpStatus({
    url: `${DOCTOR_DRUPAL.siteUrl}${DOCTOR_DRUPAL.mcpToolsPath}`,
    fetchImpl,
  });
  const routeClass = classifyRouteStatus(status);
  if (routeClass === "unreachable") {
    return makeAssertion(
      id,
      label,
      "skip",
      `${DOCTOR_DRUPAL.siteUrl} not answering /_mcp_tools (HTTP ${status ?? "no-response"}) — container booting?`,
      "Wait for Drupal to finish booting, then re-run `cinatra doctor`.",
    );
  }
  if (routeClass === "not-installed") {
    return makeAssertion(
      id,
      label,
      "fail",
      `/_mcp_tools route absent (HTTP ${status}) — the cinatra module is not enabled`,
      "Enable the cinatra Drupal module or re-run the Drupal entrypoint / `cinatra instance setup dev`.",
    );
  }
  const moduleList = doctorDockerRun(dockerImpl, [
    "exec",
    DOCTOR_DRUPAL.containerName,
    "drush",
    "--root=/drupal/web",
    "pm:list",
    "--status=enabled",
    "--field=name",
  ]);
  const enabledModules = moduleList.ok
    ? moduleList.stdout.split("\n").map((l) => l.trim()).filter(Boolean)
    : null;
  if (enabledModules === null) {
    return makeAssertion(
      id,
      label,
      "skip",
      `/_mcp_tools route present (HTTP ${status}) but drush module list was unavailable`,
      "Re-run `cinatra doctor` once drush is reachable in the container.",
    );
  }
  if (!enabledModules.includes(DOCTOR_DRUPAL.requiredModule)) {
    return makeAssertion(
      id,
      label,
      "fail",
      `the "${DOCTOR_DRUPAL.requiredModule}" module is not enabled`,
      "Enable the cinatra Drupal module (`drush en cinatra`) or re-run `cinatra instance setup dev`.",
    );
  }
  return makeAssertion(
    id,
    label,
    "pass",
    `container up; /_mcp_tools route present (HTTP ${status}); "${DOCTOR_DRUPAL.requiredModule}" module enabled`,
  );
}

// WayFlow agent runtime readiness (read-only, no secret).
//
// cinatra#2654 changed the VERDICT semantics. An install that owns a local
// compose stack now starts the runtime by default, so an absent container is no
// longer the expected fresh-install state — it is a FAILURE, because every agent
// run hard-fails with ECONNREFUSED. The install records its own decision in
// `.env.local` (CINATRA_WAYFLOW_RUNTIME), which is what separates the two
// legitimate non-failing cases from the broken one:
//   * `off`      — the operator installed lean with `--no-wayflow`: SKIP, stated
//                  as the intentional opt-out it is.
//   * `external` — the install owns no local stack (external infra, co-use,
//                  --no-infra): SKIP, stated as "not owned by this install".
//   * otherwise  — a runtime was promised. Absent ⇒ FAIL.
// An install predating the key reads as "promised", which is truthful: its agent
// runs do fail.
//
// Health is asserted via the loader's own /.health contract: `ok` and `degraded`
// are both healthy (mirrors the compose healthcheck; per-agent load failures
// must never condemn the runtime), anything else is a FAIL with the rebuild
// remediation the agents preflight prescribes. `degraded` passing is exactly why
// a real agent run stays the end-to-end gate.
async function doctorAssertWayflowReadiness({ fetchImpl, dockerImpl, repoRoot, env = {} }) {
  const id = "wayflow-readiness";
  const label = "WayFlow agent runtime readiness (read-only)";
  const runtimeMode = normalizeWayflowRuntimeMode(env[WAYFLOW_RUNTIME_KEY]);
  // Label-scoped lookup (project + service) against the install's RECORDED
  // compose project, not the checkout basename — a default install records an
  // explicit instance-scoped project and an isolated one records its own.
  // cinatra-cli#230: the verdict names WHERE the project came from, so a wrong
  // project is diagnosable from the doctor line alone instead of needing a
  // registry dump to tell a real "no container" from a mis-addressed one.
  const {
    project,
    source: projectSource,
    slug: instanceSlug,
    reason: projectReason,
  } = wayflowComposeContext(repoRoot);
  // cinatra-cli#230 review, item 3: the fallback note used to claim "no
  // instance registry record for this checkout" for EVERY fallback — including
  // one taken because the registry could not be READ, where whether a record
  // exists is unknown. That reads as a settled fact ("this checkout is
  // unmanaged") when the truth is that doctor is guessing. Name the actual
  // reason instead.
  const fallbackWhy =
    projectReason === "registry-unreadable"
      ? "the instance registry could not be read, so this checkout's recorded project is UNKNOWN"
      : projectReason === "row-without-project"
        ? "this checkout has an instance registry record, but it records no compose project"
        : "no instance registry record for this checkout";
  const projectNote =
    projectSource === "registry"
      ? `compose project "${project}" (recorded in the instance registry${instanceSlug ? ` for instance "${instanceSlug}"` : ""})`
      : `compose project "${project}" (derived from the checkout directory name — ${fallbackWhy})`;
  // Only what this checkout RECORDS, and only for the messages below — the
  // endpoint actually probed is derived from this instance's own container once
  // it is resolved (see the availability block).
  const recordedHealthUrl = wayflowHealthUrlFromEnv(env);
  const ps = doctorDockerRun(dockerImpl, [
    "ps",
    "--filter",
    `label=com.docker.compose.project=${project}`,
    "--filter",
    `label=com.docker.compose.service=${DOCTOR_WAYFLOW.service}`,
    "--format",
    "{{.Names}}",
  ]);
  const runningContainer = ps.ok ? (ps.stdout.trim().split("\n")[0] ?? "").trim() : "";
  // cinatra-cli#230 review, item 3: with an UNREADABLE registry the project
  // above is a GUESS, so neither direction of the lookup is an authoritative
  // verdict about THIS instance — a container found under the basename may be
  // another instance's (the exact mis-attribution #230 is about, pointing the
  // other way), and one absent proves only that nothing runs under a name we
  // had to invent. So this is a SKIP — which the report footer already states
  // is NOT a pass — rather than a silent PASS on an unrelated container.
  //
  // cinatra-cli#234 review, item 2: this SKIP applies to EVERY runtime mode,
  // `off`/`external` included. It used to exclude those two on the theory that
  // the by-design opt-outs are read from the install's own .env.local and so
  // "hold regardless of project resolution" — false, because their opt-out
  // SKIPs below are inside the `runningContainer === ""` branch and therefore
  // unreachable whenever the guessed basename happens to have a container. A
  // malformed registry plus a container under the basename returned PASS
  // "runtime up" for both modes, on a container that may be another instance's:
  // the same mis-attribution, reached through the opt-out door. The registry
  // still cannot be read in those modes either, and that is what doctor must
  // say — the repair is the same and the opt-out is not evidence about which
  // container was found.
  if (projectReason === "registry-unreadable") {
    return makeAssertion(
      id,
      label,
      "skip",
      `cannot verify this instance's runtime: ${fallbackWhy}. The check fell back to compose project ` +
        `"${project}" (derived from the checkout directory name)` +
        (runningContainer === ""
          ? " and found no container there — which does NOT establish that this instance's runtime is down"
          : `, where container "${runningContainer}" is running — which does NOT establish that it belongs to this instance`),
      `Repair or remove the instance registry at ${instanceRegistryDefaultPath()} (it exists but could not be ` +
        "read/parsed), then re-run `cinatra doctor` so the recorded compose project can be resolved.",
    );
  }
  if (runningContainer === "") {
    if (runtimeMode === WAYFLOW_RUNTIME_OFF) {
      return makeAssertion(
        id,
        label,
        "skip",
        "no runtime by design — this instance was installed with `--no-wayflow` (intentional opt-out); agent runs fail with ECONNREFUSED",
        "Start it when you want agents (`cinatra instance wayflow start`), or re-install without `--no-wayflow`.",
      );
    }
    if (runtimeMode === WAYFLOW_RUNTIME_EXTERNAL) {
      return makeAssertion(
        id,
        label,
        "skip",
        "this install owns no local compose stack (external infra / co-use), so it neither owns nor started a local WayFlow runtime",
        recordedHealthUrl
          ? `Point WAYFLOW_BASE_URL at the runtime you operate and verify it answers ${recordedHealthUrl}.`
          : "Point WAYFLOW_BASE_URL at the runtime you operate and verify that origin answers `/.health`.",
      );
    }
    return makeAssertion(
      id,
      label,
      "fail",
      `no running ${DOCTOR_WAYFLOW.service} container in ${projectNote}; every agent run fails with ECONNREFUSED`,
      "Start the WayFlow agent runtime (`cinatra instance wayflow start`), or re-run `cinatra install` to reconcile this instance. " +
        "If this instance is meant to be lean, re-install with `--no-wayflow` so the opt-out is recorded.",
    );
  }
  // cinatra-cli#233 — address THIS instance, or nothing at all. A hardcoded
  // `:3010` fallback probes the DEFAULT stack: on an isolated or attached
  // instance whose `.env.local` was never re-pointed, that reads another
  // runtime's health AND another runtime's agent routes as this one's — a PASS
  // over an instance serving nothing. The container just resolved by
  // project+service label IS this instance, so ask Docker which host port it
  // published; the recorded value is only the fallback; and an endpoint that
  // cannot be determined is a SKIP (an unknown is never readiness), never a
  // default.
  const origin = publishedWayflowOrigin(dockerImpl, runningContainer) ?? wayflowOriginFromEnv(env);
  if (!origin) {
    return makeAssertion(
      id,
      label,
      "skip",
      `container ${runningContainer} is up, but it publishes no host port for ${WAYFLOW_CONTAINER_PORT} and this ` +
        "instance records no usable WAYFLOW_BASE_URL — the endpoint it answers on could not be determined " +
        "(a hardcoded :3010 would probe the default stack's runtime, not this one)",
      "Publish the runtime's port (re-run `cinatra install` to reconcile this instance's stack), or set " +
        "WAYFLOW_BASE_URL in `.env.local` to the endpoint this instance publishes, then re-run `cinatra doctor`.",
    );
  }
  const healthUrl = `${origin}${WAYFLOW_HEALTH_PATH}`;
  // Probe /.health and parse its body. A transport error/timeout on a RUNNING
  // container is "booting?" → SKIP, never PASS (same rule as the CMS probes).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOCTOR_HTTP_TIMEOUT_MS);
  let health = null;
  let httpStatus = null;
  try {
    const response = await fetchImpl(healthUrl, {
      method: "GET",
      signal: controller.signal,
    });
    httpStatus = response.status;
    if (httpStatus === 200) {
      try {
        health = await response.json();
      } catch {
        health = null; // non-JSON 200 → treated as a hard failure below
      }
    }
  } catch {
    return makeAssertion(
      id,
      label,
      "skip",
      `container up but ${healthUrl} not answering; loader booting? (cold start mounts every agent, up to ~2 min)`,
      "Wait for the loader to finish mounting agents, then re-run `cinatra doctor`.",
    );
  } finally {
    clearTimeout(timer);
  }
  const runtimeStatus = typeof health?.status === "string" ? health.status : null;
  if (httpStatus !== 200 || (runtimeStatus !== "ok" && runtimeStatus !== "degraded")) {
    return makeAssertion(
      id,
      label,
      "fail",
      `/.health unhealthy (HTTP ${httpStatus ?? "no-response"}, status=${runtimeStatus ?? "unparseable"})`,
      "Rebuild + restart the runtime (`cinatra instance wayflow start`) and check `docker logs " +
        `${runningContainer}\`.`,
    );
  }
  // cinatra-cli#233 — AVAILABILITY, not just health. `/.health` answers `ok`
  // for a runtime that mounted NOTHING: the loader walks its bind-mounted
  // `extensions/` directory once, at boot, and a fresh install starts it before
  // the extension sources are cloned. cinatra#2654 row 7 measured exactly that —
  // `{"status":"ok","agents":0,…}` with `/agents/cinatra-ai/blog-draft-writer-agent/`
  // answering HTTP 404 — and this probe PASSED over it. So the verdict now
  // compares what is mountable ON DISK against what the runtime actually serves,
  // and probes a real agent route (404 = not mounted; 405 = mounted, wrong
  // method — the reference evidence's own signal).
  const agentCount = typeof health?.agents === "number" ? health.agents : null;
  const agentSources = discoverAgentSources({ targetDir: repoRoot });
  // EVERY discovered source is probed, not just the first: a runtime serving one
  // and missing the rest is the same broken install. `origin` is the endpoint the
  // health probe just answered on, so both address the same instance.
  const probes = [];
  for (const agentLabel of agentSources) {
    const probe = await probeAgentRoute({ endpoint: origin, label: agentLabel, fetchImpl, timeoutMs: DOCTOR_HTTP_TIMEOUT_MS });
    probes.push({ label: agentLabel, status: probe.status, reachable: probe.reachable });
  }
  const availability = judgeAgentAvailability({ sources: agentSources, agents: agentCount, probes });
  const failed = Array.isArray(health?.failed_agents) ? health.failed_agents.length : null;
  const degradedNote =
    runtimeStatus === "degraded"
      ? (failed === null ? "" : `; ${failed} agent(s) failed to load`) +
        `; check \`docker logs ${runningContainer}\` for the per-agent errors`
      : "";
  if (availability.verdict !== "pass") {
    // `skip` carries an INDETERMINATE availability probe (no response from an
    // agent route on a runtime that is up) — the same "booting? never PASS"
    // rule the health probe applies, so an unknown is never reported as ready.
    return makeAssertion(
      id,
      label,
      availability.verdict,
      `runtime up; /.health ${runtimeStatus} — but ${availability.detail}${degradedNote}`,
      availability.remedy,
    );
  }
  return makeAssertion(
    id,
    label,
    "pass",
    `runtime up; /.health ${runtimeStatus}; ${availability.detail}${degradedNote}`,
  );
}

// The host address Docker published THIS instance's runtime on. `docker port
// <container> 3010` answers e.g. `127.0.0.1:13010` — the instance's OWN
// (possibly remapped) host port, which is what makes the health probe and the
// agent-route probes address this stack rather than the default one. Read-only,
// no secret; null when nothing is published or the daemon does not answer.
function publishedWayflowOrigin(dockerImpl, containerName) {
  if (!containerName) return null;
  const out = doctorDockerRun(dockerImpl, ["port", containerName, String(WAYFLOW_CONTAINER_PORT)]);
  if (!out.ok) return null;
  return endpointFromPublishedAddress(out.stdout);
}

// Assertion 8 — dev-app clone presence. The WP plugin + Drupal module clones must
// exist on disk (they are gitignored; `cinatra instance setup dev` syncs them). Pure fs.
function doctorAssertDevAppsPresence(repoRoot) {
  const config = readDevAppsConfig(repoRoot);
  const id = "dev-apps-presence";
  const label = "Dev-app clones present (wordpress-plugin + drupal-module)";
  if (!config) {
    return makeAssertion(
      id,
      label,
      "skip",
      "no cinatra.devApps config found in package.json",
      null,
    );
  }
  // The two CMS dev-apps Step 5 is scoped to MUST both be declared AND present.
  // Codex must-fix: do NOT filter out an absent config ENTRY — a config that
  // exists but omits the WordPress or Drupal entry is itself a provisioning gap
  // (FAIL), not a silent pass on a partial set.
  const required = [
    { name: "@cinatra-ai/wordpress-plugin", relPath: config["@cinatra-ai/wordpress-plugin"]?.path },
    { name: "@cinatra-ai/drupal-module", relPath: config["@cinatra-ai/drupal-module"]?.path },
  ];
  const undeclared = required.filter((r) => typeof r.relPath !== "string" || !r.relPath);
  const missingClones = required.filter(
    (r) => typeof r.relPath === "string" && r.relPath && !existsSync(path.resolve(repoRoot, r.relPath)),
  );
  if (undeclared.length > 0 || missingClones.length > 0) {
    const undeclaredNote =
      undeclared.length > 0 ? `undeclared in cinatra.devApps: ${undeclared.map((r) => r.name).join(", ")}` : "";
    const missingNote =
      missingClones.length > 0 ? `missing clone(s): ${missingClones.map((m) => m.relPath).join(", ")}` : "";
    return makeAssertion(
      id,
      label,
      "fail",
      [undeclaredNote, missingNote].filter(Boolean).join("; "),
      "Run `cinatra instance setup dev` (without --skip-dev-apps) to clone the WordPress plugin + Drupal module " +
        "(and ensure both are declared in package.json `cinatra.devApps`).",
    );
  }
  return makeAssertion(
    id,
    label,
    "pass",
    `present: ${required.map((r) => r.relPath).join(", ")}`,
  );
}

// Run the full content-editor self-check. READ-ONLY. Returns
// { assertions: [...], counts: { pass, fail, skip } }. Dependencies (fetch,
// docker) are injectable for hermetic tests. Never throws past its boundary.
async function gatherDoctorReport({
  client,
  schemaName,
  env,
  repoRoot,
  fetchImpl = globalThis.fetch.bind(globalThis),
  dockerImpl = defaultDoctorDockerImpl,
} = {}) {
  const origin = resolveLocalOrigin(env);
  const assertions = [];

  // 1+2 — single AND.
  const access = await doctorAssertLlmMcpAccess(client, schemaName);
  assertions.push(access.assertion);

  // 3 — token mint (returns the token privately for 4+5).
  const mint = await doctorAssertTokenMint({ origin, providers: access.providers, fetchImpl });
  assertions.push(mint.assertion);

  // 4 — local tools/list.
  const local = await doctorAssertLocalToolsList({ origin, token: mint.token, fetchImpl });
  assertions.push(local.assertion);

  // 5 — public reachability (real e2e proof).
  assertions.push(
    await doctorAssertPublicReachability({
      publicMcpUrl: access.publicMcpUrl,
      token: mint.token,
      localTools: local.tools,
      fetchImpl,
    }),
  );

  // 6+7 — WP/Drupal container + plugin/module readiness.
  assertions.push(await doctorAssertWordPressReadiness({ fetchImpl, dockerImpl }));
  assertions.push(await doctorAssertDrupalReadiness({ fetchImpl, dockerImpl }));

  // 8 -- WayFlow agent runtime readiness. cinatra#2654: an install-owned local
  // stack starts it by default, so an absent runtime is a FAILURE unless the
  // instance recorded an intentional opt-out or owns no local stack. repoRoot
  // feeds the RECORDED compose-project resolution the container lookup is scoped
  // by; env carries that recorded decision plus this instance's endpoint.
  assertions.push(await doctorAssertWayflowReadiness({ fetchImpl, dockerImpl, repoRoot, env }));

  // 9 -- dev-app clone presence.
  assertions.push(doctorAssertDevAppsPresence(repoRoot));

  const counts = { pass: 0, fail: 0, skip: 0 };
  for (const a of assertions) counts[a.verdict] += 1;
  return { assertions, counts };
}

// Default read-only docker runner (spawnSync). Overridable in tests.
function defaultDoctorDockerImpl(args) {
  return spawnSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: DOCKER_CLI_PROBE_TIMEOUT_MS,
  });
}

// Pretty-print one assertion line. Statuses/booleans only — never a secret.
// `asNotice` (setup tail only) renders an assertion carrying a `tailNotice` as
// an actionable ℹ NOTICE instead of its underlying ✗ FAIL (cinatra-cli#104).
function printDoctorAssertion(a, { asNotice = false } = {}) {
  if (asNotice && a.tailNotice) {
    console.log(`  ℹ [NOTICE] ${a.tailNotice.label ?? a.label}: ${a.tailNotice.detail}`);
    if (a.tailNotice.hint) {
      console.log(`        ↳ ${a.tailNotice.hint}`);
    }
    return;
  }
  const glyph = a.verdict === "pass" ? "✓" : a.verdict === "fail" ? "✗" : "⚠";
  const tag = a.verdict.toUpperCase();
  console.log(`  ${glyph} [${tag}] ${a.label}: ${a.detail}`);
  if (a.verdict !== "pass" && a.remediation) {
    console.log(`        ↳ ${a.remediation}`);
  }
}

// Print the report. `tail` mode (setup tail) frames it as a non-fatal self-check;
// standalone mode frames it as the authoritative gate.
//
// cinatra-cli#104 — in `tail` mode, any assertion carrying a `tailNotice`
// (currently only the creds-present-but-no-public-URL / unconfigured-Tailscale
// case) is rendered as an actionable ℹ NOTICE rather than a ✗ FAIL, and is
// tallied under a separate `notice` bucket so the summary reads as a completed
// setup, not a `1 fail / N skip` block. Standalone mode ignores `tailNotice`
// entirely, so its rendering and counts are byte-for-byte unchanged.
function printDoctorReport(report, { mode } = {}) {
  const isTail = mode === "tail";
  console.log(
    isTail
      ? "\n- Content-editor self-check (`cinatra doctor`):"
      : "Cinatra content-editor write-path self-check:",
  );
  const shown = { pass: 0, fail: 0, skip: 0, notice: 0 };
  for (const a of report.assertions) {
    const asNotice = isTail && Boolean(a.tailNotice);
    printDoctorAssertion(a, { asNotice });
    if (asNotice) shown.notice += 1;
    else shown[a.verdict] += 1;
  }
  console.log(
    `  Summary: ${shown.pass} pass, ${shown.fail} fail, ${shown.skip} skip` +
      (shown.notice > 0 ? `, ${shown.notice} notice` : "") +
      ".",
  );
  if (shown.skip > 0) {
    console.log(
      "  Some checks were SKIPPED (a dependency was down — they are NOT passes). " +
        "Re-run `cinatra doctor` after `pnpm dev` (and the CMS containers) are up; " +
        "it is the authoritative post-boot gate.",
    );
  }
}

// ---------------------------------------------------------------------------
// `cinatra doctor --fix` — opt-in, idempotent auto-remediation (cinatra#14)
// ---------------------------------------------------------------------------
//
// The standalone doctor is strictly read-only. `--fix` layers an OPT-IN
// remediation pass on top: gather the report, decide which SAFE idempotent
// fixes a FAIL/SKIP implies, run only those, then re-gather. The FINAL report
// is the one that gates (so a fix that did not stick still FAILs the exit).
//
// Only TWO remediations are offered — each maps to a doctor verdict with a
// single documented one-line manual fix the operator would otherwise run by
// hand, and each is idempotent (re-running on an already-healthy instance is a
// no-op the underlying command already guards):
//   - "tunnel"  — bring the dev-main Funnel up + write the public MCP URL via
//                 `runDevTunnel("start")`. Implied by NO public MCP URL set.
//   - "setup"   — re-run dev provisioning via `runSetup("dev")` (re-provisions
//                 LLM-MCP OAuth clients, JWKS, MCP settings, public URL).
//                 Implied by missing provider creds, or a public endpoint that
//                 rejects the minted Bearer / serves the wrong/stale tools.
//
// Both are DEV-ONLY by construction (`runDevTunnel` hard-refuses outside dev;
// `runSetup("dev")` is the dev provisioner). The CMS (WordPress/Drupal) and
// dev-app-clone assertions are NOT auto-remediated — starting/teardown of CMS
// containers and cloning app repos are out of scope for a verify-and-heal pass
// and are left to their explicit commands (the report still SKIPs/FAILs them
// with their existing remediation hints).

// Pure planner: map a doctor report to the ordered set of remediation actions
// its FAIL/SKIP verdicts imply. No side effects, no network — unit-testable in
// isolation. Returns string action ids in run order; "setup" before "tunnel"
// so a fresh-provision re-establishes the URL the tunnel then verifies, and so
// the two never double-bring-up. Empty array → nothing actionable to fix.
//
// @param {{ assertions: Array<{id:string,verdict:string,detail?:string}> }} report
// @returns {string[]}  subset of ["setup","tunnel"], in run order
function planDoctorFixActions(report) {
  const assertions = report?.assertions ?? [];
  const find = (id) => assertions.find((a) => a.id === id) ?? null;
  const isBad = (a) => a != null && (a.verdict === "fail" || a.verdict === "skip");

  const llm = find("llm-mcp-access");
  const publicReach = find("public-reachability");

  const actions = [];

  // Re-provision (`setup dev`) when creds are missing OR the public endpoint
  // actively rejected the Bearer / served the wrong tools (a FAIL — a stale or
  // mis-pointed deployment, the exact case `runSetup` reconciles). A public
  // SKIP ("no URL"/"unreachable") is the tunnel's job, NOT setup's, so it does
  // not trigger a re-provision.
  const credsMissing =
    llm != null &&
    llm.verdict === "fail" &&
    typeof llm.detail === "string" &&
    /no llm provider credentials/i.test(llm.detail);
  const publicRejected = publicReach != null && publicReach.verdict === "fail";
  if (credsMissing || publicRejected) {
    actions.push("setup");
  }

  // Bring the Funnel up (`instance tunnel start`) when there is NO public MCP URL —
  // surfaced either as the llm-mcp-access FAIL (creds present, URL missing) or
  // the public-reachability SKIP ("no public MCP URL configured"). Idempotent:
  // a live owned Funnel re-verifies without re-provisioning.
  const noPublicUrl =
    (llm != null &&
      llm.verdict === "fail" &&
      typeof llm.detail === "string" &&
      /no public mcp url/i.test(llm.detail)) ||
    (isBad(publicReach) &&
      typeof publicReach.detail === "string" &&
      /no public mcp url configured/i.test(publicReach.detail));
  if (noPublicUrl) {
    actions.push("tunnel");
  }

  return actions;
}

// Run the planned remediations through injectable seams. The seams default to
// the real `runSetup` / `runDevTunnel`; the vitest suite overrides them to
// drive every branch hermetically (no Docker, no live DB, no app).
//
// FAIL-CLOSED on a failed PREREQUISITE: `tunnel` (Funnel bring-up) depends on
// `setup` having succeeded — `setup dev` is what provisions the LLM-MCP OAuth
// clients / JWKS / public URL that the public MCP endpoint authenticates
// against. If `setup` is attempted and FAILS, we MUST NOT bring the Funnel up:
// doing so would expose the public MCP endpoint via Funnel BEFORE OAuth/JWKS
// provisioning succeeded — an unauthenticated/half-provisioned auth surface.
// So when the prerequisite `setup` fails we ABORT every dependent remediation
// (currently just `tunnel`), record them as `aborted`, and let the FRESH
// re-gather report the still-failing prerequisite. Independent remediations
// (none today) would still soft-fail per action.
//
// SECRET BOUNDARY for soft-fail: a remediation that throws is logged with the
// action id + the by-hand command ONLY — never the thrown message, which can
// carry the SUPABASE_DB_URL connection string or OAuth client material.
//
// @param {object} args
// @param {{ assertions: Array }} args.report  the FIRST (pre-fix) report
// @param {object} [args.deps]  { runSetup, runDevTunnel } test seams
// @returns {Promise<{ attempted: string[], applied: string[], failed: string[], aborted: string[] }>}
async function applyDoctorFix({ report, deps = {} } = {}) {
  const setup = deps.runSetup ?? runSetup;
  const devTunnel = deps.runDevTunnel ?? runDevTunnel;

  const attempted = planDoctorFixActions(report);
  const applied = [];
  const failed = [];
  const aborted = [];

  if (attempted.length === 0) {
    console.log(
      "  --fix: nothing to auto-remediate (no failing check maps to a safe idempotent fix).",
    );
    return { attempted, applied, failed, aborted };
  }

  // `tunnel` depends on `setup`: it may only bring the public Funnel up once
  // provisioning succeeded. Track whether the prerequisite failed so we abort
  // (never run) the dependent action rather than exposing an unprovisioned
  // endpoint.
  let setupFailed = false;

  for (const action of attempted) {
    // Dependency gate: refuse to bring the public Funnel up if its `setup`
    // prerequisite failed. ABORT (do not attempt) — fail-closed on the auth
    // surface; the re-gather will report the still-failing prerequisite.
    if (action === "tunnel" && setupFailed) {
      aborted.push(action);
      console.error(
        '  ⚠ --fix: aborting "tunnel" — its prerequisite "setup" failed; ' +
          "refusing to expose the public MCP endpoint via Funnel before " +
          "provisioning (OAuth/JWKS) succeeded. Run `cinatra instance setup dev` by hand, " +
          "then re-run `cinatra doctor --fix`.",
      );
      continue;
    }

    try {
      if (action === "setup") {
        console.log("  --fix: re-running dev provisioning (`cinatra instance setup dev`)…");
        await setup("dev");
      } else if (action === "tunnel") {
        console.log("  --fix: bringing the dev tunnel up (`cinatra instance tunnel start`)…");
        await devTunnel(["start"]);
      }
      applied.push(action);
    } catch {
      // SECRET BOUNDARY: NEVER echo the thrown error — a setup/tunnel failure
      // message can carry the SUPABASE_DB_URL connection string, OAuth client
      // material, or other secrets. Log only the action id + the command to
      // re-run by hand (which surfaces the real error in its own, expected
      // output channel).
      failed.push(action);
      if (action === "setup") setupFailed = true; // gate the dependent tunnel
      const cmd = action === "setup" ? "cinatra instance setup dev" : "cinatra instance tunnel start";
      console.error(
        `  ⚠ --fix: remediation "${action}" failed — run \`${cmd}\` by hand to see the error, then re-run \`cinatra doctor\`.`,
      );
    }
  }
  return { attempted, applied, failed, aborted };
}

// ---------------------------------------------------------------------------
// cinatra-cli#93 — graceful DB-down / un-migrated handling for `status`/`doctor`
// ---------------------------------------------------------------------------
//
// The LOCAL direct-Postgres path of `cinatra status` and `cinatra doctor` used
// to let a `connect()` failure (stack down) or a missing-relation query error
// (fresh volume, schema not migrated) propagate to the top-level bin catch —
// a bare `connect ECONNREFUSED 127.0.0.1:5434` with no remediation, violating
// engineering#456's "broken install → actionable output" row. Mirror the soft
// `dbError` pattern `runExtensionsVerifyProd` already uses: convert the two
// well-known broken-install classes into an ACTIONABLE degraded report (still
// exiting non-zero), and let every OTHER error keep crashing loudly.

// Sanitized `host:port` for operator display. NEVER returns credentials — the
// connection string embeds `user:password@`, so only hostname/port survive.
//
// @param {string} connectionString
// @returns {string}
function describeDbTarget(connectionString) {
  try {
    const u = new URL(String(connectionString));
    const host = u.hostname || "localhost";
    const port = u.port || "5432";
    return `${host}:${port}`;
  } catch {
    return "the SUPABASE_DB_URL target";
  }
}

// Network-level errno codes that mean "nothing answered at the target" —
// the stack-down class `cinatra install`/`pnpm dev` remediates.
const DB_UNREACHABLE_ERRNO_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EPIPE",
]);

// Postgres SQLSTATE classes for "the server did not take the connection":
// class 08 (connection exception) + 57P03 (cannot_connect_now — starting up /
// shutting down, e.g. a container mid-boot).
const DB_UNREACHABLE_PG_CODES = new Set(["08000", "08001", "08003", "08004", "08006", "57P03"]);

// TRUE only for the stack-down/unreachable class (codex must-fix: the
// connect-phase guard must be NARROW). Auth failures (28P01), bad-database,
// TLS/config mistakes, and pg loader/constructor bugs are NOT "unreachable" —
// they rethrow loudly so a real bug is never dressed up as a down stack.
// Node's dual-stack (Happy Eyeballs) connect surfaces per-address failures as
// an AggregateError, so recurse into `.errors`.
//
// @param {unknown} err
// @returns {boolean}
function isDbUnreachableError(err) {
  if (err == null) return false;
  if (err instanceof AggregateError && Array.isArray(err.errors)) {
    if (err.errors.some((inner) => isDbUnreachableError(inner))) return true;
  }
  const code = /** @type {{code?: unknown}} */ (err).code;
  if (typeof code === "string" && (DB_UNREACHABLE_ERRNO_CODES.has(code) || DB_UNREACHABLE_PG_CODES.has(code))) {
    return true;
  }
  // pg's own no-code failure shapes: connect timeout ("timeout expired") and a
  // socket the server dropped mid-handshake ("Connection terminated ...").
  const message = err instanceof Error ? err.message : String(err);
  return /timeout expired|connection terminated/i.test(message);
}

// TRUE only for the reachable-but-un-migrated class: Postgres `undefined_table`
// (42P01 — `relation "cinatra.metadata" does not exist`, the observed fresh-
// volume shape even with the schema absent) or `invalid_schema_name` (3F000).
// Everything else (auth failure mid-query, connection drop, real bugs) stays a
// hard throw — this classifier must not swallow unknown errors.
//
// @param {unknown} err
// @returns {boolean}
function isDbNotMigratedError(err) {
  if (err == null) return false;
  const code = /** @type {{code?: unknown}} */ (err).code;
  if (code === "42P01" || code === "3F000") return true;
  const message = err instanceof Error ? err.message : String(err);
  return /relation "[^"]*" does not exist/i.test(message);
}

// One remediation line per broken-install class (issue #93's exact hints).
//
// @param {"unreachable"|"unmigrated"} kind
// @param {"status"|"doctor"} command
// @returns {string}
function dbDownRemediation(kind, command) {
  return kind === "unmigrated"
    ? `Instance DB is reachable but not migrated — run \`cinatra instance db migrate\` (or \`cinatra install\`), then re-run \`cinatra ${command}\`.`
    : `Instance DB unreachable — start the local stack (\`cinatra install\`, or \`pnpm dev\` in the checkout), then re-run \`cinatra ${command}\`.`;
}

// Degraded `cinatra doctor` report: one FAIL assertion in the standard
// { assertions, counts } shape, so `runDoctorCore` prints it through the normal
// report renderer and gates exit-non-zero. `planDoctorFixActions` maps it to no
// auto-remediation (starting the stack / migrating are not doctor --fix scope).
// Secret boundary: `message` is the pg error message (e.g. `connect ECONNREFUSED
// 127.0.0.1:5434`) — the same string verify-prod reports as `dbError`; the
// connection string itself is never echoed.
//
// @param {{ kind: "unreachable"|"unmigrated", target: string, message: string }} args
// @returns {{ assertions: Array<object>, counts: {pass:number,fail:number,skip:number} }}
function buildDbDownDoctorReport({ kind, target, message }) {
  const detail =
    kind === "unmigrated"
      ? `Instance DB at ${target} is reachable but not migrated (${message})`
      : `Instance DB unreachable at ${target} (${message})`;
  return {
    assertions: [
      {
        id: "db-reachable",
        label: "Instance DB reachable + migrated (prerequisite for every other check)",
        verdict: "fail",
        detail,
        remediation: dbDownRemediation(kind, "doctor"),
      },
    ],
    counts: { pass: 0, fail: 1, skip: 0 },
  };
}

// Degraded `cinatra status` payload — stays machine-readable JSON on stdout
// (the healthy path prints JSON, so the broken path must too).
//
// @param {{ runtimeMode: string, kind: "unreachable"|"unmigrated", target: string, message: string }} args
// @returns {object}
function buildDbDownStatusReport({ runtimeMode, kind, target, message }) {
  return {
    runtimeMode,
    dbStatus: kind,
    dbTarget: target,
    dbError: message,
    hint: dbDownRemediation(kind, "status"),
  };
}

// Standalone `cinatra doctor` (alias: `cinatra mcp llm-access verify`). Opens its
// own pg client, prints the report, and exits non-zero on any FAIL (the
// authoritative post-boot gate). A SKIP alone warns + exits 0 unless --strict.
// With `--fix`, an OPT-IN idempotent remediation pass runs between an initial
// gather and a re-gather (see planDoctorFixActions/applyDoctorFix); the FINAL
// report is the one printed AND the one that gates the exit code.
// Orchestration core — gather → (optional) remediate → re-gather → print →
// gate. Pulled out behind injectable seams (`gather` / `applyFix` / `print` /
// `setExitCode`) so the FULL `--fix` wiring (initial gather, remediation,
// FRESH re-gather, final-report gating) is unit-testable without a live DB,
// matching the `deps` seam pattern used by `ensureDevPublicMcpUrl`. The seam
// for `applyFix` defaults to the real `applyDoctorFix`; production behaviour is
// identical to a single inline body.
//
// @returns {Promise<{report:object, fixed:boolean}>}
async function runDoctorCore({ strict, fix, gather, applyFix = applyDoctorFix } = {}) {
  let report = await gather();
  let fixed = false;

  if (fix && (report.counts.fail > 0 || report.counts.skip > 0)) {
    console.log("\n- Applying `cinatra doctor --fix` remediations…");
    await applyFix({ report });
    console.log("- Re-running the self-check after remediation…");
    report = await gather(); // FRESH gather — never reuse the pre-fix report/env.
    fixed = true;
  } else if (fix) {
    console.log("\n- `cinatra doctor --fix`: all checks pass — nothing to remediate.");
  }

  printDoctorReport(report, { mode: "standalone" });
  const exitNonZero = report.counts.fail > 0 || (strict && report.counts.skip > 0);
  return { report, fixed, exitNonZero };
}

async function runDoctor(rest = []) {
  const strict = rest.includes("--strict");
  const fix = rest.includes("--fix");
  const repoRoot = getRepoRoot();

  // Re-read `.env.local` on EVERY gather — a `--fix` remediation (`setup dev`)
  // can rewrite env-authoritative config (e.g. MCP_PUBLIC_BASE_URL), so the
  // post-fix re-check must NOT reuse the pre-fix environment snapshot or it
  // could read stale config and still FAIL after a successful heal.
  async function gather() {
    const env = collectEnvironment(repoRoot);
    const connectionString = requiredEnv(env, "SUPABASE_DB_URL");
    const schemaName = env.SUPABASE_SCHEMA?.trim() || "cinatra";

    // cinatra-cli#93: a down or un-migrated local DB must yield an ACTIONABLE
    // failing report (mirroring runExtensionsVerifyProd's soft `dbError`),
    // never a bare top-level `connect ECONNREFUSED` crash. Any OTHER gather
    // error still propagates loudly.
    let client = null;
    try {
      client = await createClient(connectionString);
      await client.connect();
    } catch (err) {
      client = null;
      if (!isDbUnreachableError(err)) throw err;
      return buildDbDownDoctorReport({
        kind: "unreachable",
        target: describeDbTarget(connectionString),
        message: err instanceof Error ? err.message : String(err),
      });
    }
    try {
      return await gatherDoctorReport({ client, schemaName, env, repoRoot });
    } catch (err) {
      if (isDbNotMigratedError(err)) {
        return buildDbDownDoctorReport({
          kind: "unmigrated",
          target: describeDbTarget(connectionString),
          message: err instanceof Error ? err.message : String(err),
        });
      }
      throw err;
    } finally {
      await client.end();
    }
  }

  const { exitNonZero } = await runDoctorCore({ strict, fix, gather });

  // cinatra-cli#174 — the execution-plane section. Reported alongside the
  // content-editor assertions but kept in ITS OWN verdict vocabulary
  // (healthy/degraded/disabled) and deliberately NOT folded into this command's
  // pass/fail/skip exit code: an instance that never opted into the execution
  // plane is not a broken instance. `cinatra instance execution doctor --strict`
  // is the gate that exits non-zero.
  try {
    const env = collectEnvironment(repoRoot);
    const checks = await gatherExecutionDoctor({ repoRoot, env });
    const { counts, overall } = summarizeExecutionDoctor(checks);
    console.log("\nExecution plane (sandboxed model execution):");
    for (const c of checks) printExecutionCheck(c);
    console.log(
      `  Summary: ${counts.healthy} healthy, ${counts.degraded} degraded, ${counts.disabled} disabled — overall ${overall.toUpperCase()}.`,
    );
    if (counts.degraded > 0) {
      console.log("  Run `cinatra instance execution doctor` for the full self-check (`--strict` to gate on it).");
    }
  } catch {
    // SECRET BOUNDARY: NOTHING from the caught error is printed — not the
    // message, not even the class name. A pg / fetch failure message can carry
    // the SUPABASE_DB_URL connection string (password and all), and this
    // section prints on a routine `cinatra doctor` run. The dedicated command
    // is where the diagnosis belongs, and it is named right here.
    //
    // (This is also why the `catch` binds no variable: reading ANY property off
    // the error re-taints the log line for `js/clear-text-logging`, and a
    // regex-guarded "class name only" read is a weaker guarantee than not
    // touching it at all.)
    console.log(
      "\nExecution plane: self-check could not run. " +
        "Run `cinatra instance execution doctor` for the full self-check and the reason.",
    );
  }

  if (exitNonZero) {
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------------------
// Post-extension-sync workspace re-link
// ---------------------------------------------------------------------------
//
// After an extension clone-back (`syncCinatraDevExtensions`), re-run
// `corepack pnpm install` so the freshly-cloned extension packages are linked
// into the pnpm workspace. pnpm only creates an extension's per-extension
// `node_modules` (and links its transitive deps) when the package is present on
// disk at install time, so a package cloned in AFTER the initial install stays
// unlinked — its host value-imports then fail at `pnpm dev` / `next build` with
// MODULE_NOT_FOUND. Guarded so a warm no-op sync (everything already present and
// up to date) does not pay a redundant install: re-install only when the sync
// actually cloned/reset a checkout, OR a synced extension is missing its
// `node_modules` (an interrupted earlier setup). Mirrors the install-after-
// provision that `setup clone` already performs for its own deps.
function extensionDeclaresInstallableDeps(pkgDir) {
  // Only dependencies / devDependencies / optionalDependencies cause pnpm to
  // create a per-package node_modules. A package with only peerDependencies (or
  // none at all) gets NO node_modules, so a "missing node_modules" check must
  // skip it — otherwise the guard would reinstall on every warm run forever.
  try {
    const pkg = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8"));
    const count = (o) => (o && typeof o === "object" ? Object.keys(o).length : 0);
    return count(pkg.dependencies) + count(pkg.devDependencies) + count(pkg.optionalDependencies) > 0;
  } catch {
    return false;
  }
}

function installAfterExtensionSync(
  repoRoot,
  syncResult,
  {
    failHard = false,
    spawn = spawnSync,
    exists = commandExists,
    readPin = readPinnedPnpmSpec,
    frozenLockfile = false,
  } = {},
) {
  const results = syncResult && Array.isArray(syncResult.results) ? syncResult.results : [];
  if (results.length === 0) return; // no-config / nothing matched / nothing synced
  // A real clone, a force-reset, a verified prod download ("downloaded"), or a
  // fast-forward that moved HEAD (changed===true) needs a re-link; a no-op
  // "updated"/"skipped-dirty"/"verified-existing" on a warm checkout does not.
  const materiallyChanged = results.some(
    (r) => r.action === "cloned" || r.action === "force-reset" || r.action === "downloaded" || r.changed === true,
  );
  // Recover an extension cloned by an earlier interrupted setup whose install
  // never ran (present but no node_modules) — gated on actually-declared deps so
  // zero-dep packages (which never get a node_modules) don't reinstall every run.
  const hydrationMissing = results.some(
    (r) =>
      r.dest &&
      existsSync(r.dest) &&
      extensionDeclaresInstallableDeps(r.dest) &&
      !existsSync(path.join(r.dest, "node_modules")),
  );
  if (!materiallyChanged && !hydrationMissing) return;
  const invocation = resolvePnpmInstallInvocation({ exists, repoRoot, readPin, frozenLockfile });
  console.log(`- Linking cloned extensions into the workspace (${invocation.label})…`);
  const install = spawn(invocation.command, invocation.args, {
    cwd: repoRoot,
    stdio: "inherit",
    env: process.env,
  });
  if (install.status !== 0) {
    // cinatra#2637 — an install command that is not on PATH exits with a NULL
    // status and an ENOENT `error`, so the old "(exit ${status})" rendered
    // "(exit null)" for exactly the reported host: one with no usable package
    // manager. Say which of the two it was — "cannot run it" and "it ran and
    // failed" call for different fixes.
    const missingCommand = install.error && install.error.code === "ENOENT";
    const how = missingCommand
      ? `\`${invocation.command}\` is not on PATH`
      : `exit ${install.status ?? (install.error?.code || "unknown")}`;
    if (failHard) {
      // Prod path: a failed re-link means the bootable set is NOT linked —
      // abort (the caller runs this BEFORE any DB mutation).
      throw new Error(
        `Post-acquisition \`${invocation.label}\` failed (${how}) — the required extensions are not ` +
          `linked into the workspace. ` +
          (missingCommand
            ? "Install pnpm (`npm install -g pnpm`), or enable Corepack, so that command can run, then re-run."
            : "Fix the install error and re-run."),
      );
    }
    console.error(
      `\n⚠ Post-extension-sync workspace re-link FAILED (${how}) — cloned extensions may not be ` +
        `linked into the workspace. Re-run \`${invocation.label}\` in ${repoRoot}` +
        `${missingCommand ? " (install pnpm with `npm install -g pnpm`, or enable Corepack, so it can run)" : ""}, ` +
        `then re-run \`cinatra instance setup dev\` (it repeats this step and the manifest regeneration below).\n`,
    );
    process.exitCode = 1;
    return { ok: false, label: invocation.label };
  }
  return { ok: true, label: invocation.label };
}

// ---------------------------------------------------------------------------
// cinatra-cli#41 — clone link invariant.
//
// The upstream extension-manifest generator emits a literal `import()` loader
// for EVERY on-disk extension under `extensions/<scope>/<name>` that has a
// `package.json` name (presence-based emission — `inventory.mjs listExtensions`).
// Turbopack resolves those literal specifiers at COMPILE time, so an emitted
// package that is NOT symlinked into the worktree root `node_modules` makes the
// whole app fail to compile (every route 500s).
//
// pnpm only symlinks a workspace member into root `node_modules` when a
// dependant declares it. The `cinatra.devExtensions` connectors are workspace
// MEMBERS (matched by the `extensions/cinatra-ai/*-connector` glob) but no
// dependant declares them, so a fresh `setup clone` that synced the full
// devExtensions set leaves them on disk yet unlinked → manifest ⊃ linked set →
// compile failure.
//
// We make the link invariant hold WITHOUT dirtying tracked files (no edits to
// root package.json / lockfile — that would break `cinatra update`/diff on an
// origin/main worktree). The repair creates the missing
// `node_modules/<scope>/<pkg>` symlink directly to the workspace member dir,
// which survives a later `pnpm install` (pnpm leaves an already-correct
// workspace-member link in place; if it ever removes one, re-running the repair
// (it runs on every warm setup) restores it). The durable upstream fix is a
// resolution-aware generator (emit a loader ONLY when the package resolves from
// node_modules) — tracked as a follow-up cinatra PR, OUT OF SCOPE here.
// ---------------------------------------------------------------------------

const DEFAULT_LINK_FS = {
  existsSync,
  readdirSync,
  readFileSync,
  lstatSync,
  mkdirSync,
  symlinkSync,
};

// A package name is only used to build the `node_modules/<name>` link PATH, so it
// MUST be a well-formed npm name (scoped or unscoped) with no path-traversal
// segments — a malformed on-disk `package.json` name like `../../tracked-file`
// must never let the repair `rmSync`/`symlinkSync` escape `node_modules` and
// touch tracked files (codex#41). Mirrors npm's name grammar conservatively.
const SAFE_LINK_PKG_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
function isSafeLinkPackageName(name) {
  return (
    typeof name === "string" &&
    SAFE_LINK_PKG_NAME_RE.test(name) &&
    !name.split("/").some((seg) => seg === "." || seg === "..")
  );
}

// Enumerate the packages the generator WOULD emit (every on-disk extension with
// a `package.json` name) paired with their on-disk source dir. Mirrors upstream
// `inventory.mjs listExtensions` (scope dir → ext dir → package.json).
function enumerateEmittedExtensionPackages(worktree, fs = DEFAULT_LINK_FS) {
  const out = [];
  const extRoot = path.join(worktree, "extensions");
  if (!fs.existsSync(extRoot)) return out;
  for (const scope of fs.readdirSync(extRoot, { withFileTypes: true })) {
    if (!scope.isDirectory()) continue;
    const scopeDir = path.join(extRoot, scope.name);
    for (const ext of fs.readdirSync(scopeDir, { withFileTypes: true })) {
      if (!ext.isDirectory()) continue;
      const dir = path.join(scopeDir, ext.name);
      const pkgPath = path.join(dir, "package.json");
      if (!fs.existsSync(pkgPath)) continue;
      let name;
      try {
        name = JSON.parse(fs.readFileSync(pkgPath, "utf8"))?.name;
      } catch {
        continue; // unparseable manifest — the generator wouldn't emit it either
      }
      if (typeof name !== "string" || name.length === 0) continue;
      // The upstream generator emits by raw `package.json.name`, so this is the
      // full emission universe. We carry an `unsafe` flag for a name that can't
      // be a safe `node_modules/<name>` path segment (e.g. a `../`-traversal
      // string): such a name can NEVER be safely linked, so the invariant must
      // FAIL CLOSED on it (block regen) rather than silently treating the
      // extension as not-emitted — the generator would still emit it (codex#41).
      out.push({ name, dir, unsafe: !isSafeLinkPackageName(name) });
    }
  }
  return out;
}

// True when `node_modules/<pkgName>` resolves from the worktree root. A symlink
// (even one whose target is itself missing — caught by the package.json check)
// counts only when the linked package manifest is readable.
function isPackageLinkedFromRoot(worktree, pkgName, fs = DEFAULT_LINK_FS) {
  const linkPath = path.join(worktree, "node_modules", pkgName);
  if (!fs.existsSync(linkPath)) return false;
  // existsSync follows symlinks, so a present link with a live target is enough;
  // verify the linked dir actually carries a package.json so a stale/empty dir
  // doesn't read as "linked" and let the manifest reference an empty module.
  return fs.existsSync(path.join(linkPath, "package.json"));
}

// PURE invariant check (cinatra-cli#41 test seam): given a worktree (and an
// injectable fs), return the set of emitted-but-unlinked package names — the
// packages the manifest generator would emit a literal import for that do NOT
// resolve from the worktree root `node_modules`. Empty ⇒ the manifest can be
// safely regenerated; non-empty ⇒ regenerating would poison the build.
function linkedSetMatchesEmittedSet(worktree, fs = DEFAULT_LINK_FS) {
  const missing = [];
  for (const { name, unsafe } of enumerateEmittedExtensionPackages(worktree, fs)) {
    // An unsafe-named emitted extension can never be safely resolved from
    // node_modules — count it as unlinked so the invariant fails closed.
    if (unsafe || !isPackageLinkedFromRoot(worktree, name, fs)) missing.push(name);
  }
  missing.sort();
  return missing;
}

// Non-destructively repair the workspace link for every emitted-but-unlinked
// connector by creating `node_modules/<scope>/<pkg>` → the on-disk workspace
// member dir. Never touches tracked files (root package.json / lockfile). Idempotent.
// Returns { repaired:[], stillMissing:[] }.
function repairWorkspaceConnectorLinks(worktree, { fs = DEFAULT_LINK_FS, log = console.log } = {}) {
  const repaired = [];
  const stillMissing = [];
  const byName = new Map(enumerateEmittedExtensionPackages(worktree, fs).map((p) => [p.name, p]));
  for (const name of linkedSetMatchesEmittedSet(worktree, fs)) {
    const entry = byName.get(name);
    if (!entry) {
      stillMissing.push(name);
      continue;
    }
    if (entry.unsafe) {
      // The generator would emit this name but it can't be a safe node_modules
      // path segment — refuse to link and keep it in stillMissing so the regen
      // gate fails closed. The durable fix is the resolution-aware upstream
      // generator (it would refuse to emit an unresolvable name).
      log(`  ⚠ refusing to link ${name}: invalid package name (cannot be a safe node_modules path)`);
      stillMissing.push(name);
      continue;
    }
    const sourceDir = entry.dir;
    const nodeModulesRoot = path.resolve(worktree, "node_modules");
    const linkPath = path.resolve(nodeModulesRoot, name);
    // Defense-in-depth (codex#41): never rm/symlink outside node_modules even if
    // the name guard above is ever loosened. The link path must stay strictly
    // under <worktree>/node_modules/.
    if (linkPath !== nodeModulesRoot && !linkPath.startsWith(nodeModulesRoot + path.sep)) {
      log(`  ⚠ refusing to link ${name}: resolved path escapes node_modules`);
      stillMissing.push(name);
      continue;
    }
    try {
      // Clear a stale/broken link or empty dir at the target before relinking.
      if (fs.lstatSync && safeLstatExists(fs, linkPath)) {
        rmSync(linkPath, { recursive: true, force: true });
      }
      fs.mkdirSync(path.dirname(linkPath), { recursive: true });
      // Relative symlink so the link is portable if the worktree moves.
      const rel = path.relative(path.dirname(linkPath), sourceDir);
      fs.symlinkSync(rel, linkPath, "dir");
      if (isPackageLinkedFromRoot(worktree, name, fs)) repaired.push(name);
      else stillMissing.push(name);
    } catch (err) {
      log(`  ⚠ could not link ${name}: ${err && err.message ? err.message : err}`);
      stillMissing.push(name);
    }
  }
  return { repaired, stillMissing };
}

// lstat presence probe that tolerates an injected fs without lstatSync.
function safeLstatExists(fs, p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

// Ensure every emitted on-disk extension is linked into the worktree root
// node_modules BEFORE manifest regeneration. Verifies the invariant, repairs
// non-destructively if it's violated, re-verifies, and returns whether the tree
// is now safe to regenerate against. Loud-but-non-fatal: a residual violation
// blocks the regen (the committed maps stay as-is) rather than poisoning the build.
function ensureClonedExtensionsLinked(worktree, { log = console.log } = {}) {
  const missingBefore = linkedSetMatchesEmittedSet(worktree);
  if (missingBefore.length === 0) return { ok: true, repaired: [], stillMissing: [] };
  log(
    `- ${missingBefore.length} synced extension(s) on disk are not linked into node_modules ` +
      `(${missingBefore.join(", ")}) — repairing the workspace links non-destructively…`,
  );
  const { repaired, stillMissing } = repairWorkspaceConnectorLinks(worktree, { log });
  if (repaired.length > 0) {
    log(`  Linked ${repaired.length} extension(s): ${repaired.join(", ")}`);
  }
  if (stillMissing.length > 0) {
    // Name a command the operator can actually run on THIS host — on a Node
    // line without the bundled Corepack, `corepack pnpm install` is not a
    // remediation, it is a second failure (cinatra-cli#207).
    const relink = resolvePnpmInstallInvocation({ repoRoot: worktree });
    console.error(
      `\n⚠ ${stillMissing.length} extension(s) could not be linked into node_modules ` +
        `(${stillMissing.join(", ")}). The extension manifest will NOT be regenerated against this tree ` +
        `(regenerating would emit imports the build cannot resolve and 500 every route). ` +
        `Re-run \`${relink.label}\` in ${worktree}, then re-run setup.\n`,
    );
    process.exitCode = 1;
    return { ok: false, repaired, stillMissing };
  }
  return { ok: true, repaired, stillMissing };
}

// Regenerate src/lib/generated/* against the extension tree actually on disk
// (presence-aware emission: the generator only emits a literal import for a
// module whose source file exists). Runs after the dev extension sync so the
// maps can never reference a module the synced set does not ship — the
// committed maps track the maintainer-synced set and go stale the moment a
// companion repo's main moves (the cinatra#109/#110 fresh-clone failure
// class). Loud-but-non-fatal, like the sync itself: a regeneration failure
// must not abort an otherwise-complete dev setup. Dev-only by call site — the
// prod path acquires the lock-pinned set, which CI keeps consistent with the
// committed maps.
// Gate shared by every syncCinatraDevExtensions call site: regenerate ONLY
// after a successful, non-skipped sync that actually reconciled at least one
// extension. Regenerating from a tree the sync did not reconcile (throw,
// skip, or empty filter match) would presence-drop map entries for extensions
// that are merely missing, not absent.
//
// cinatra#2637 — WHAT blocks the regeneration is decided here, once, so a
// blocked run can NAME the blocker and the exact commands that clear it. The
// blockers themselves are unchanged (a reconciled sync, the #41 link invariant,
// a successful re-link): a non-zero install does leave the tree's dependency
// graph unproven — an extension can be present and root-linked while its OWN
// imports do not resolve — and codex round 1 was right that a
// `node_modules`-exists probe is too weak to license regenerating past it.
//
// What DOES change is that the blocked state stops being a quiet line that
// names nothing. It now reports the blocker, the recovery commands in order,
// and that a re-run repeats the step — and the re-link command it names is
// resolved for THIS host (never an unrunnable `corepack pnpm install` on a host
// without Corepack, which is the cinatra#2637 report), resolved lazily so the
// probe only runs on the blocked path.
function decideManifestRegenGate({
  syncFailed = false,
  linkOk = true,
  stillMissing = [],
  installOk = true,
  installLabel = null,
  resolveInstallLabel = null,
} = {}) {
  // Lazy: only a blocked verdict needs the label, and resolving it probes the
  // host for corepack/pnpm/npm.
  const relink = () => {
    if (installLabel) return installLabel;
    try {
      return resolveInstallLabel ? resolveInstallLabel() : "pnpm install";
    } catch {
      return "pnpm install";
    }
  };
  const rerun = "cinatra instance setup dev";
  if (syncFailed) {
    return {
      blocked: true,
      blockedBy: "the dev extension sync failed, so the tree it would regenerate against is unknown",
      recovery: [rerun],
    };
  }
  if (!linkOk) {
    const names = stillMissing.length > 0 ? ` (${stillMissing.join(", ")})` : "";
    return {
      blocked: true,
      blockedBy:
        `${stillMissing.length || "some"} synced extension(s) are not linked into node_modules${names} — ` +
        `regenerating would emit imports the build cannot resolve`,
      recovery: [relink(), rerun],
    };
  }
  if (installOk === false) {
    return {
      blocked: true,
      blockedBy:
        `the post-sync workspace re-link failed, so the synced extensions' own dependencies are unproven — ` +
        `regenerating now could emit imports the build cannot resolve`,
      recovery: [relink(), rerun],
    };
  }
  return { blocked: false, blockedBy: null, recovery: [] };
}

function regenerateExtensionManifestAfterSync(
  repoRoot,
  syncResult,
  { failed = false, blockedBy = null, recovery = [], checkOnly = false } = {},
) {
  const reconciled =
    !failed &&
    syncResult &&
    syncResult.skipped !== true &&
    Array.isArray(syncResult.results) &&
    syncResult.results.length > 0;
  if (!reconciled) {
    if (failed) {
      // A REAL blocker (sync failure / unlinked / unhydrated tree). This is the
      // state that used to scroll past as one quiet line and leave an operator
      // with generated maps that do not describe their own checkout — name the
      // blocker AND the exact commands that clear it (cinatra#2637).
      const generator = path.join("scripts", "extensions", "generate-extension-manifest.mjs");
      const steps = [...recovery, `node ${generator}`];
      console.error(
        `\n⚠ Extension-manifest regeneration SKIPPED — ${
          blockedBy ?? "the extension sync did not reconcile the tree"
        }. The committed generated maps stay as-is, so extensions this checkout cloned are NOT in them.\n` +
          `  Recover with, in ${repoRoot}:\n` +
          steps.map((cmd, i) => `    ${i + 1}. ${cmd}`).join("\n") +
          `\n  A re-run of \`cinatra instance setup dev\` repeats this step — it is NOT a one-shot gate.\n`,
      );
      process.exitCode = 1;
      return;
    }
    // Benign: nothing was reconciled to regenerate against (no `cinatra.devExtensions`
    // configured, or the --select/--kind/--exclude filters matched nothing).
    console.log(
      "- Skipping extension-manifest regeneration (the extension sync was skipped or matched nothing) — the committed generated maps stay as-is.",
    );
    return;
  }
  regenerateExtensionManifest(repoRoot, { checkOnly });
}

// NOTE: the generator roots itself via import.meta.url (relative .mjs imports
// only, no workspace install needed), so spawning the WORKTREE's copy of the
// script — relative path + cwd — regenerates that worktree's maps.
function regenerateExtensionManifest(repoRoot, { checkOnly = false } = {}) {
  const generator = path.join("scripts", "extensions", "generate-extension-manifest.mjs");
  if (checkOnly) return checkExtensionManifest(repoRoot, generator);
  console.log("- Regenerating the extension manifest against the on-disk extension set…");
  const regen = spawnSync(process.execPath, [generator], {
    cwd: repoRoot,
    stdio: "inherit",
    env: process.env,
  });
  if (regen.status !== 0) {
    console.error(
      `\n⚠ Extension-manifest regeneration FAILED (exit ${regen.status}) — the generated maps may reference ` +
        `modules your synced extensions do not ship. Re-run \`node ${generator}\` ` +
        `in ${repoRoot}, then start the app.\n`,
    );
    process.exitCode = 1;
    return;
  }
  // The generator's write mode logs catalog-parity issues but exits 0; the
  // fail-closed verdict lives in the check (drift trivially passes right after
  // a write, so this is purely the parity + self-consistency gate). A parity
  // break means a catalog descriptor lost its loader coverage — surface it
  // loudly instead of calling the regeneration a success. `--self` is the
  // NON-CANONICAL check mode (cinatra#7): this tree's presence universe
  // is whatever the sync materialized, so the check verifies the REGENERATED
  // output against a fresh emission for this tree and never binds the
  // committed maps (which track the canonical clone-back universe).
  const check = spawnSync(process.execPath, [generator, "--check", "--self"], {
    cwd: repoRoot,
    stdio: "inherit",
    env: process.env,
  });
  if (check.status !== 0) {
    console.error(
      `\n⚠ Extension-manifest parity check FAILED after regeneration (exit ${check.status}) — a connector-catalog ` +
        `descriptor is not covered by the regenerated maps (see lines above). The app may render that connector ` +
        `degraded until the extension set is fixed.\n`,
    );
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------------------
// The generated maps as a CHECK rather than a rewrite (cinatra-cli#270)
// ---------------------------------------------------------------------------
//
// `src/lib/generated/` is one of the install's two declared working-tree
// byproducts (src/install-byproducts.mjs). `--frozen-lockfile` already keeps
// the other one out of an unattended caller's checkout; this is the same idea
// for this one. `--pinned-extensions` stands the dev fleet at the checkout's
// OWN committed lock, so the emission for that fleet is the emission the
// committed maps were generated from — the maps cannot legitimately move, and
// a difference is drift in the checkout rather than news this run should write
// into it.
//
// The generator already HAS the mode: its CANONICAL `--check` (no `--self`)
// compares the on-disk generated files byte-exactly against a fresh emission,
// writes nothing, and names every file that differs. That is exactly the
// question here — the pinned fleet makes this tree's presence universe the
// canonical one — so the check is the product's own, not a copy of its
// comparison. `--self` stays where it was: it is the mode for a tree whose
// presence universe legitimately differs, which is the write path's case.
function checkExtensionManifest(repoRoot, generator) {
  console.log(
    "- Checking the committed extension maps against the pinned extension set (they are not rewritten)…",
  );
  const check = spawnSync(process.execPath, [generator, "--check"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: process.env,
  });
  // Piped rather than inherited so the verdict below can name the files the
  // generator named — then echoed, unchanged, where it would have printed
  // them: its own lines are the operator's evidence.
  if (check.stdout) process.stdout.write(check.stdout);
  if (check.stderr) process.stderr.write(check.stderr);
  if (check.status === 0) {
    console.log(
      "- The committed extension maps already describe this extension set — not rewritten, the checkout stays clean.",
    );
    return;
  }
  const drifted = parseGeneratedMapDrift(`${check.stdout ?? ""}\n${check.stderr ?? ""}`);
  if (drifted.length === 0) {
    // The check never reached a per-file verdict: the script is missing, it
    // threw, or it failed on something that names no file. That is a plain
    // failure — the typed code below must keep meaning exactly one thing.
    const detail = check.error ? check.error.message : `exit ${check.status}`;
    console.error(
      `\n⚠ Extension-manifest CHECK failed (${detail}) — the committed generated maps could not be verified ` +
        `against this checkout's pinned extension set. Nothing was rewritten. Run \`node ${generator} --check\` ` +
        `in ${repoRoot} to see why.\n`,
    );
    process.exitCode = 1;
    return;
  }
  for (const line of generatedMapsDriftLines(repoRoot, drifted)) console.error(line);
  process.exitCode = claimGeneratedMapsDriftExitCode(process.exitCode);
}

/** The generated files the manifest generator named as drifted or missing,
 *  read from its own `--check` output: `[extension-manifest] DRIFT <path> — …`,
 *  the `MISSING` form, and the `SELF-CHECK` variants of both. Every other line
 *  it prints (catalog parity, the closing verdict) names no generated file and
 *  is left alone. Sorted and de-duplicated, so the message reads the same way
 *  twice. Pure. */
function parseGeneratedMapDrift(output) {
  const named = new Set();
  for (const line of String(output ?? "").split("\n")) {
    const match = /^\[extension-manifest\] (?:SELF-CHECK )?(?:DRIFT|MISSING) (\S+)/.exec(line.trim());
    if (match) named.add(match[1]);
  }
  return [...named].sort();
}

/** What an operator is told when the committed maps differ from the emission
 *  for their pinned fleet: which files, where, what to run, and that this run
 *  changed nothing. Pure. */
function generatedMapsDriftLines(repoRoot, drifted = []) {
  const generator = path.join("scripts", "extensions", "generate-extension-manifest.mjs");
  return [
    "",
    "⚠ The generated extension maps do NOT match this checkout's extension set — nothing was rewritten.",
    "  --pinned-extensions stands the dev extension fleet at this checkout's OWN committed lock, so these",
    "  maps cannot legitimately move. They differ from what the generator emits for that fleet:",
    ...drifted.map((file) => `      ${file}`),
    `  Regenerate them and COMMIT them on the commit this checkout is parked at, in ${repoRoot}:`,
    `    1. node ${generator}`,
    "    2. git add src/lib/generated && git commit",
    `  Setup exits ${SETUP_EXIT_GENERATED_MAPS_DRIFT} for this — and so does the \`cinatra install\` it runs`,
    "  under — and every tracked file is as you handed it over.",
    "  Without --pinned-extensions setup regenerates these maps itself and the checkout comes back dirty.",
    "",
  ];
}

// ---------------------------------------------------------------------------
// Agent skill auto-registration at setup time
// ---------------------------------------------------------------------------
//
// The walker (compileAndRegisterAgentSkillsViaPg + helpers) lives in
// @cinatra-ai/skills/cli (packages/skills/src/cli.mjs) and is dynamically
// imported at the call site below to avoid pulling in the server-only
// barrel from this plain-Node CLI.

/** The options `cinatra instance setup dev|prod` derives from its OWN trailing
 *  args. Only that command reads them: `instance refresh` calls `runSetup`
 *  directly with its own explicit options and deliberately keeps a plain
 *  install (see the note at its dependency step), so a flag typed at `refresh`
 *  can never reach this.
 *
 *  `pinnedExtensions` reads the child's own `--pinned` — the token
 *  `install --pinned-extensions` forwards — for ONE decision: whether the
 *  generated extension maps are checked or rewritten (cinatra-cli#270). It is
 *  deliberately NOT how the extension sync learns about the flag; that one
 *  reads the ambient argv, for the reason spelled out at the sync call. */
export function setupPhaseOptions(rest = []) {
  return {
    frozenLockfile: rest.includes("--frozen-lockfile"),
    pinnedExtensions: rest.includes("--pinned"),
  };
}

async function runSetup(
  mode,
  { skipDevApps = false, frozenLockfile = false, pinnedExtensions = false } = {},
) {
  const repoRoot = getRepoRoot();
  const env = collectEnvironment(repoRoot);
  const runtimeMode = readConfiguredRuntimeMode(env);
  const connectionString = requiredEnv(env, "SUPABASE_DB_URL");
  const authSecret = requiredEnv(env, "BETTER_AUTH_SECRET");
  const schemaName = env.SUPABASE_SCHEMA?.trim() || "cinatra";
  const publicBaseUrl = normalizeOptionalUrl(
    env.MCP_PUBLIC_BASE_URL ??
      env.APP_PUBLIC_URL ??
      env.BETTER_AUTH_URL ??
      env.NEXT_PUBLIC_BETTER_AUTH_URL,
  );
  // cinatra#260 Step 3 — an EXPLICIT public MCP URL the operator set via env.
  // Distinct from `publicBaseUrl`, which falls back to the localhost
  // BETTER_AUTH_URL; only `MCP_PUBLIC_BASE_URL` / `APP_PUBLIC_URL` are operator
  // intent to PUBLISH. When present (and non-localhost) the dev-main
  // self-establish step stands down (codex must-fix: respect operator URLs).
  const explicitOperatorPublicUrl =
    normalizeOptionalUrl(env.MCP_PUBLIC_BASE_URL) ??
    normalizeOptionalUrl(env.APP_PUBLIC_URL);
  const hasExplicitOperatorPublicUrl =
    Boolean(explicitOperatorPublicUrl) && !isLocalhostUrl(explicitOperatorPublicUrl);
  const expectedRuntimeMode = mode === "prod" ? "production" : "development";

  if (runtimeMode !== expectedRuntimeMode) {
    throw new Error(
      `Configured app runtime mode is "${runtimeMode}", but "${mode}" setup was requested. ` +
        `Update CINATRA_RUNTIME_MODE or use the matching setup command.`,
    );
  }

  if (mode === "prod") {
    // Acquire the required-extension bootable set BEFORE any DB mutation:
    // pinned codeload tarballs verified against the committed lock (see
    // prod-extension-acquisition.mjs). Inside the standalone runtime image
    // (positively detected by its root server.js + .next/) this is a
    // documented no-op — the extension source was baked at image build. Any
    // acquisition or re-link failure throws here, so a half-acquired tree
    // can never be followed by DB setup.
    const { acquireProdRequiredExtensions } = await import("./prod-extension-acquisition.mjs");
    const acquisition = await acquireProdRequiredExtensions({ repoRoot });
    installAfterExtensionSync(repoRoot, acquisition, { failHard: true, frozenLockfile });
  }

  const client = await createClient(connectionString);
  await client.connect();

  try {
    const bootstrapNangoSettings = await discoverBootstrapNangoSettings(env, runtimeMode);
    const migration = await maybeRunBetterAuthMigrate(client, repoRoot, {
      connectionString,
      secret: authSecret,
      baseURL: env.BETTER_AUTH_URL,
    });
    // Migration runner resolved from the checkout (not bundled in the thin CLI).
    const { isFreshCoreSchema, runCoreMigrations } = await loadMigrations(repoRoot);
    // Probe BEFORE the bootstrap creates base tables: a schema with no
    // `metadata` table has never been set up or booted, so the core migration
    // chain below must be ledger-FAKED, not executed — the idempotent
    // bootstrap DDL produces the current (post-migration) shape on fresh
    // databases, and executing historical ALTERs against the base tables
    // `ensureStoreSchema` creates would fail (cinatra#116).
    const freshCoreSchema = await isFreshCoreSchema(client, schemaName);
    await ensureStoreSchema(client, schemaName);
    // cinatra#1136 — apply the CHECKOUT's own schema-bootstrap DDL
    // (buildCreateStoreSchemaQueries) between the bundled baseline above and
    // the versioned chain below, in the same order the boot path runs them
    // (bootstrap DDL first — the baseline the chain assumes). The chain
    // EXECUTES on existing schemas (the upgrade path) and may reference
    // tables/columns only the checkout's current DDL creates; the bundled
    // ensureStoreSchema is necessarily a snapshot and cannot know them.
    // A baked runtime image without the TS source skips quietly (boot remains
    // the bootstrap authority there). A DEV checkout that carries the source
    // but cannot resolve tsx fails EARLY with the install remediation instead
    // of letting the chain abort mid-flight; a prod checkout installed without
    // devDependencies warns + skips. A real DDL failure always throws (see
    // checkout-bootstrap-ddl.mjs).
    applyCheckoutBootstrapDdl({
      repoRoot,
      connectionString,
      schemaName,
      required: mode === "dev",
    });
    // Versioned core schema migrations (node-pg-migrate; shared ledger
    // `pgmigrations` in the app schema). Runs on its own short-lived client
    // under the `cinatra-schema-init` advisory lock — the setup client above
    // must not inherit the runner's session-level search_path. A failure
    // aborts setup loudly: continuing would hand later setup steps a
    // half-migrated schema.
    const coreMigrations = await runCoreMigrations({
      connectionString,
      schemaName,
      rootDir: repoRoot,
      direction: "up",
      fake: freshCoreSchema,
    });
    const defaultOrg = await ensureDefaultOrganization(client);
    const nangoSettings = await ensureNangoSettings(client, schemaName, bootstrapNangoSettings);
    // cinatra#260 Step 3 — ownership-gate the "preserve existing" branch so a
    // dead auto-provisioned (tailscale-auto/-funnel) URL is NOT carried forward
    // in dev mode: it is ALWAYS superseded — either by an incoming explicit
    // operator URL (which then wins via the `incomingIsUsable` branch) or by
    // the later `ensureDevPublicMcpUrl` re-validation. Releasing it here (vs
    // preserving) is what lets an operator's `MCP_PUBLIC_BASE_URL` actually
    // replace a stale auto URL in the DB (codex must-fix). Operator-managed
    // ("manual") + legacy URLs still preserve as before.
    const ownershipGated = mode === "dev";
    const mcpSettings = await ensureMcpSettings(client, schemaName, publicBaseUrl, {
      ownershipGated,
    });
    const selfClient = await ensureSelfMcpClient(client, schemaName, mcpSettings);
    const llmAccess = await ensureLlmMcpAccess(client, schemaName, mcpSettings, mode);
    // Self-healing decryptable JWKS (dev only). Sequenced AFTER the OAuth-client
    // sync because it probes authoritatively via a real client_credentials token
    // mint (needs `selfClient`). Loud-but-non-fatal: an undecryptable-key heal,
    // an unreachable app, or any probe hiccup warns but never aborts setup.
    let jwksHeal = null;
    if (mode === "dev") {
      try {
        jwksHeal = await ensureDecryptableJwks(client, env, selfClient);
      } catch (err) {
        console.warn(
          `⚠ JWKS self-heal failed unexpectedly (continuing): ${err && err.message ? err.message : err}`,
        );
      }
    }
    // cinatra#260 Step 3 — self-establishing + self-healing public MCP URL
    // (dev only). Sequenced AFTER the OAuth/JWKS steps. Verifies the stored
    // `publicBaseUrl` is OWNED by source/ownership validation (live registered
    // Self.DNSName matches the predicted hostname — NOT a reachability probe,
    // so a fresh un-propagated URL is never torn down), (re)writes it from the
    // live DNSName when owned, and AUTO-BRINGS-UP the dev-main Funnel when it
    // is missing/down (owner decision). Strictly conditional + soft-fail: a
    // bring-up failure becomes a LOUD warning below, NEVER an aborted setup.
    // cinatra#1919 — materialize the dev extensions tree BEFORE the public-MCP
    // self-establish step below. `ensureDevPublicMcpUrl` predicts the dev-main
    // Tailscale hostname via the `tailscale-hostname` dev-CLI module, which is
    // DISCOVERED from an extension's `cinatra.devCliModules` manifest — a
    // declarer that only exists once the extensions tree is cloned. Running the
    // sync first means a fresh CI/dev `setup dev` has the declarer on disk when
    // self-establish runs, so the public URL is established with zero manual
    // steps (instead of throwing ERR_MODULE_NOT_FOUND → no URL → doctor's
    // LLM-MCP-access hard-fail → the misleading downstream UAT failures). The
    // sync is idempotent + loud-but-non-fatal (a warm checkout is a no-op).
    // `extensionSync`/`extensionSyncFailed` are declared at function scope so the
    // later local-registry seed (in the dev tail below) still reads the result.
    let extensionSync;
    let extensionSyncFailed = false;
    if (mode === "dev") {
      // Clone the companion extension repos (cinatra-ai/<slug>) into
      // extensions/<scope>/<name>. Source of truth is the companion repos
      // (post-cutover); a no-op when `cinatra.devExtensions` is empty.
      // Loud-but-non-fatal, like the dev-app sync in the tail.
      try {
        // DO NOT narrow this branch by adding `skipDevApps` to the options
        // `setupPhaseOptions(rest)` returns. `install --pinned-extensions`
        // forwards `--pinned` on the setup child's command line, and the ONLY
        // reason the child's sync honours it is that `skipDevApps` is false for
        // every CLI-invoked setup — the dispatcher passes no such option — so
        // the ambient-argv branch below carries the flag through. Deriving
        // `skipDevApps` from the child's own args would flip this to the
        // single-flag array and silently unpin the fleet the parent pinned,
        // with nothing failing. (`instance refresh` reaches the narrowed branch
        // by passing the option directly, which is why it is the one caller
        // whose extra flags do not reach the sync.)
        extensionSync = await syncCinatraDevExtensions({
          repoRoot,
          targetRoot: repoRoot,
          argv: skipDevApps ? ["--skip-dev-apps"] : process.argv.slice(2),
        });
      } catch (err) {
        extensionSyncFailed = true;
        console.error(`\n⚠ Dev extension sync FAILED:\n  ${err && err.message ? err.message : err}\n`);
        process.exitCode = 1;
      }
      // Re-link the freshly-cloned extensions into the workspace so their host
      // value-imports resolve at `pnpm dev` (guarded no-op on warm checkouts).
      const devInstallResult = installAfterExtensionSync(repoRoot, extensionSync, { frozenLockfile });
      // cinatra-cli#41: guarantee every emitted on-disk extension is linked into
      // node_modules (verify + non-destructive symlink repair) before regen, and
      // gate the regen on it — see ensureClonedExtensionsLinked.
      const devLinkState = ensureClonedExtensionsLinked(repoRoot);
      // Presence-aware regeneration of the generated extension maps
      // (cinatra#109/#110): keeps the committed src/lib/generated/* maps matching
      // the extension set actually on disk. Gated on a successful, non-skipped,
      // non-empty sync, the #41 link invariant, and a successful re-link — and,
      // when any of those blocks it, LOUD about what to run (cinatra#2637).
      const devGate = decideManifestRegenGate({
        syncFailed: extensionSyncFailed,
        linkOk: devLinkState.ok,
        stillMissing: devLinkState.stillMissing,
        installOk: devInstallResult ? devInstallResult.ok !== false : true,
        installLabel: devInstallResult?.label ?? null,
        // No install ran (warm no-op) → still name a command THIS host can run.
        resolveInstallLabel: () => resolvePnpmInstallInvocation({ repoRoot }).label,
      });
      // cinatra-cli#270 — with a PINNED fleet the maps cannot legitimately
      // move, so they are checked, not rewritten: a caller that has to hand
      // this checkout back byte-for-byte clean gets a refusal naming the
      // drifted files instead of a dirty tree. Unpinned, the rewrite is
      // unchanged — the fleet may genuinely have moved.
      regenerateExtensionManifestAfterSync(repoRoot, extensionSync, {
        failed: devGate.blocked,
        blockedBy: devGate.blockedBy,
        recovery: devGate.recovery,
        checkOnly: pinnedExtensions,
      });
    }
    // A canonical single-instance main install declares its own database
    // endpoint as the reserved main tunnel identity. Sequenced HERE — after the
    // extension-tree materialization, before the public-MCP self-establish step
    // — for two reasons: the endpoint parser lives in that tree, and the step
    // below reads the declaration, so the auto-derived Funnel URL lands on the
    // FIRST install rather than the second. Clones and schema-isolated
    // worktrees are skipped, so the fail-closed multi-instance protection
    // stands. Soft-fail: it never aborts setup.
    if (mode === "dev") {
      try {
        await ensureDevMainDeclaration({
          repoRoot,
          env,
          dbUrl: connectionString,
          schemaName,
        });
      } catch (err) {
        console.warn(
          `⚠ Could not declare this instance as the dev main tunnel identity ` +
            `(continuing; the Funnel URL field still accepts a pasted URL): ${
              err && err.message ? err.message : err
            }`,
        );
      }
    }
    // cinatra#260 Step 3 — self-establishing + self-healing public MCP URL
    // (dev only). Runs AFTER the extension-tree materialization above so the
    // tailscale-hostname declarer is present (cinatra#1919).
    let publicMcpUrl = null;
    if (mode === "dev") {
      try {
        publicMcpUrl = await ensureDevPublicMcpUrl({
          dbUrl: connectionString,
          schemaName,
          env,
          operatorUrl: { url: hasExplicitOperatorPublicUrl ? explicitOperatorPublicUrl : null },
          // cinatra#1919 — the resolved checkout root, so the hostname
          // prediction discovers the `tailscale-hostname` declarer from THIS
          // tree (correct for the published/extracted CLI too).
          repoRoot,
        });
      } catch (err) {
        // Defensive — the helper never throws past its boundary, but any
        // escape must not abort setup.
        console.warn(
          `⚠ Public MCP URL self-establish failed unexpectedly (continuing): ${
            err && err.message ? err.message : err
          }`,
        );
        publicMcpUrl = {
          status: "errored",
          owned: false,
          broughtUp: false,
          publicBaseUrl: null,
          fixHint: "cinatra instance tunnel start",
        };
      }
    }
    const userCount = await readUserCount(client);

    // Auto-register agent skills from <repoRoot>/agents/.
    // Wrapped in try/catch — a missing agents/ tree, malformed SKILL.md, or
    // DB hiccup must NOT abort cinatra instance setup.
    let agentSkillsSummary = null;
    try {
      // Resolve the skills walker from the checkout (heavy workspace deps; not
      // bundled in the thin CLI). MUST resolve from the checkout's node_modules.
      const { compileAndRegisterAgentSkillsViaPg } = await importFromCheckout(
        repoRoot,
        "@cinatra-ai/skills/cli",
      );
      agentSkillsSummary = await compileAndRegisterAgentSkillsViaPg({
        repoRoot,
        dbUrl: connectionString,
        schemaName,
      });
    } catch (err) {
      console.warn(
        `[setup] Agent skills auto-registration failed: ${err && err.message ? err.message : err}`,
      );
    }

    console.log(`Cinatra ${mode} setup complete.`);
    console.log(`- App runtime mode: ${runtimeMode}`);
    console.log(`- Better Auth: ${migration.action} (${migration.reason})`);
    console.log(`- Workspace store schema: ready (${schemaName})`);
    console.log(
      `- Core migrations: ${
        coreMigrations.ranNames.length === 0
          ? "up to date"
          : `${coreMigrations.faked ? "ledger-recorded (fresh schema)" : "applied"} ${coreMigrations.ranNames.length} (${coreMigrations.ranNames.join(", ")})`
      }`,
    );
    console.log(`- Default organization: ${defaultOrg.created ? 'created' : 'already exists'} (id: ${defaultOrg.id})`);
    console.log(
      `- Nango connection administration: ${
        nangoSettings.configured
          ? `configured${nangoSettings.source ? ` (${nangoSettings.source})` : ""}`
          : "not configured"
      }`,
    );
    // Step 3 establishes/re-validates the URL AFTER `mcpSettings.next` was
    // computed, so prefer its result for the summary. `null` means the step
    // did not establish an owned URL → fall back to the row value.
    const effectivePublicBaseUrl =
      (publicMcpUrl && publicMcpUrl.publicBaseUrl) ?? mcpSettings.next.publicBaseUrl ?? null;
    console.log(`- MCP public base URL: ${effectivePublicBaseUrl ?? "not configured"}`);
    if (publicMcpUrl) {
      console.log(
        `- Public MCP URL health: ${publicMcpUrl.status}${
          publicMcpUrl.broughtUp ? " (auto-brought-up the dev-main Funnel)" : ""
        }`,
      );
    }
    console.log(`- MCP self client: ${selfClient.clientId}`);
    if (llmAccess) {
      console.log(`- LLM MCP access: ${LLM_MCP_PROVIDERS.map((p) => p.id).join(", ")} (dev only)`);
    } else {
      console.log(`- LLM MCP access: skipped (production mode)`);
    }
    if (jwksHeal) {
      console.log(`- JWKS health: ${jwksHeal.status}${typeof jwksHeal.deleted === "number" && jwksHeal.deleted > 0 ? ` (regenerated ${jwksHeal.deleted})` : ""}`);
    }
    // cinatra#260 Step 3 — LOUD actionable warning when no public MCP URL could
    // be established. Naming the ONE command to fix it keeps setup usable for
    // developers who don't need the public URL (they get this warning, not a
    // failure or hang). Suppressed when an operator URL is in force or an owned
    // URL was (re)established.
    if (publicMcpUrl && !publicMcpUrl.owned && publicMcpUrl.fixHint) {
      console.warn(
        `\n⚠ Public MCP URL not established (status: ${publicMcpUrl.status}).\n` +
          `  Hosted LLM MCP clients (e.g. the OpenAI connector) cannot reach this\n` +
          `  dev instance until a public URL is set. To establish it, run:\n` +
          `      ${publicMcpUrl.fixHint}\n` +
          `  (Or paste an operator-managed public URL at\n` +
          `   /configuration/development?tab=tunnel.) Setup is otherwise complete.\n`,
      );
    }
    console.log(
      userCount === 0
        ? "- First-user bootstrap: ready. The first registered account will become the initial full-access admin."
        : `- First-user bootstrap: skipped because ${userCount} Better Auth user(s) already exist.`,
    );
    if (agentSkillsSummary) {
      console.log(
        `- Agent skills: registered ${agentSkillsSummary.registered.length} (skipped ${agentSkillsSummary.skipped.length})`,
      );
    } else {
      console.log("- Agent skills: skipped");
    }

    // Dev-mode: announce the auto-wiring that runs on next dev-server boot.
    // The actual work is performed by the boot self-heal hook in
    // src/instrumentation.node.ts (dev-mode-gated), which can do the work
    // in-process — necessary because the auto-setup module transitively
    // imports `server-only`, so it cannot be invoked from a standalone tsx
    // subprocess outside the Next.js runtime. Boot-time is the right place
    // anyway: it's idempotent + soft-fails + invisible to the operator.
    if (mode === "dev") {
      // cinatra-cli#200 — same-version local-registry skews this run could NOT
      // attribute to the extension sync. Collected from the seed below and
      // classified at the very END of the dev tail, once every other
      // exit-affecting step has had its say (a real failure always wins).
      let registrySkewUnexempted = [];
      // Sync the WordPress plugin + Drupal module clones into the working tree
      // so the dev docker stack + boot auto-setup find them. Source of truth is
      // the companion repos (cinatra-ai/{wordpress-plugin,drupal-module}).
      // Loud-but-non-fatal: a clone/origin problem must not undo the DB setup
      // already done above; the printed remediation tells the operator what to
      // fix (or pass --skip-dev-apps).
      try {
        await syncDevApps({
          repoRoot,
          targetRoot: repoRoot,
          // `instance refresh` passes an explicit skip so it never re-clones the
          // WordPress/Drupal app repos; every other caller keeps the legacy
          // ambient-argv behavior.
          argv: skipDevApps ? ["--skip-dev-apps"] : process.argv.slice(2),
        });
      } catch (err) {
        // Loud + non-zero exit (DB setup above is NOT rolled back), so a
        // wrong-origin / non-git / clone-or-fetch failure can't masquerade as a
        // clean setup. Dirty-tree is a non-throwing skip and stays exit 0.
        console.error(`\n⚠ Dev app sync FAILED:\n  ${err && err.message ? err.message : err}\n`);
        process.exitCode = 1;
      }
      // cinatra#1919 — the companion extension repos (cinatra-ai/<slug>) are now
      // synced + linked + manifest-regenerated EARLIER, before the public-MCP
      // self-establish step, so the tailscale-hostname dev-CLI declarer is on
      // disk when self-establish runs. `extensionSync`/`extensionSyncFailed` from
      // that earlier step are in scope here for the local-registry seed below.
      // cinatra#386 — seed the on-disk first-party extensions into the LOCAL
      // bundled Verdaccio so they resolve + install out of the box (the fresh
      // local registry starts empty; the installer is registry-only). Runs
      // AFTER the extension sync/manifest regen, where the on-disk tree is
      // guaranteed present. Loud-but-non-fatal + loopback-only — never aborts
      // setup, never publishes at a remote/production registry. See
      // seed-local-registry.mjs for the full guardrail set.
      try {
        // cinatra-cli#36: honor the instance's CINATRA_AGENT_REGISTRY_URL (set by
        // the isolated installer in this repoRoot's .env.local) so an isolated
        // instance seeds into its OWN Verdaccio — not a live donor's default
        // :4873. `env` already merges .env.local + process.env (process.env
        // wins). seedLocalRegistryExtensions keeps the loopback-only guard.
        const seedRegistryUrl = env.CINATRA_AGENT_REGISTRY_URL?.trim() || LOCAL_REGISTRY_URL;
        // cinatra#1136 + cinatra-cli#200 — the checkouts THIS (setup-phase) sync
        // positively attested: verified at a committed lock pin (`pinnedSha`),
        // or verified clean at the freshly-fetched branch tip (`syncedSha`).
        // For both, a same-version registry skew is the expected update-path
        // state, not local drift — the seed warns without making it
        // exit-affecting. Read from the SETUP-phase sync deliberately: an
        // install runs the extension sync twice, and only a state THIS run
        // verified may be attested. `collectSkewExemptSources` RE-VERIFIES each
        // attestation here, at the point of use — setup has done real work
        // (dependency linking, manifest regeneration) since the sync ran.
        const { pinnedSourceDirs, syncedSourceDirs } = collectSkewExemptSources(extensionSync);
        const seedSummary = await seedLocalRegistryExtensions({
          repoRoot,
          registryUrl: seedRegistryUrl,
          pinnedSourceDirs,
          syncedSourceDirs,
        });
        registrySkewUnexempted = seedSummary?.unexemptedSkew ?? [];
      } catch (err) {
        // Defensive: the helper is already loud-but-non-fatal, but never let an
        // unexpected escape undo the completed setup.
        console.error(
          `\n⚠ Local registry seed FAILED:\n  ${err && err.message ? err.message : err}\n`,
        );
        process.exitCode = 1;
      }
      console.log(
        "- Dev auto-setup: local docker Drupal + WordPress will be auto-wired on next `pnpm dev` boot (idempotent; see src/lib/dev-auto-setup.ts).",
      );

      // cinatra#260 Step 5 — content-editor write-path self-check (the "done"
      // gate). READ-ONLY + idempotent. NON-FATAL at the setup tail: a FAIL or a
      // (meaningful) SKIP warns and sets process.exitCode = 1 but NEVER aborts —
      // matching the existing loud-non-fatal dev-app pattern above, so a
      // developer who only ran setup for a local dev DB is never blocked. The
      // standalone `cinatra doctor` is the authoritative post-boot gate. Wrapped
      // defensively: any escape from the helper must not undo the completed setup.
      try {
        const report = await gatherDoctorReport({
          client,
          schemaName,
          env,
          repoRoot,
        });
        printDoctorReport(report, { mode: "tail" });
        // codex must-fix — exit-code discipline at the SETUP TAIL: most chain
        // FAILs here are pre-boot-NORMAL (the app/CMS are not started by setup, a
        // public URL may not be established yet) and must NOT turn a successful
        // `cinatra instance setup dev` into a non-zero exit — that would block a developer
        // who only ran setup for a local dev DB. Those are surfaced as warnings
        // in the report; the STANDALONE `cinatra doctor` is the authoritative gate
        // that exits non-zero on every FAIL once the app is up. The ONE FAIL that
        // is an app-independent, always-real provisioning gap at setup time is the
        // dev-app clone presence — that flips the exit code, mirroring the
        // existing loud-non-fatal `process.exitCode = 1` of the dev-app sync above.
        // codex round-2 must-fix: when dev-apps are INTENTIONALLY skipped
        // (`--skip-dev-apps`, or `instance refresh` which passes skipDevApps:true),
        // the clones are absent BY DESIGN — that FAIL must NOT flip the exit
        // code (the warning still prints). Only flip when the clones were
        // expected to be synced this run.
        const devAppsIntentionallySkipped =
          skipDevApps || process.argv.slice(2).includes("--skip-dev-apps");
        const devAppsFail = report.assertions.find(
          (a) => a.id === "dev-apps-presence" && a.verdict === "fail",
        );
        if (devAppsFail && !devAppsIntentionallySkipped) {
          process.exitCode = 1;
        }
      } catch (err) {
        console.warn(
          `⚠ Content-editor self-check failed unexpectedly (continuing; setup is complete): ${
            err && err.message ? err.message : err
          }`,
        );
      }

      // cinatra-cli#200 — the LAST word on this dev run's exit code, placed
      // after every other exit-affecting step so "was the skew the only thing
      // wrong?" is answerable. A real failure keeps whatever code it set; an
      // otherwise-clean run carrying unattributed registry skew exits with the
      // typed SETUP_EXIT_REGISTRY_SKEW, which `cinatra install` names and
      // continues past (the setup itself is complete — see the seed module's
      // cross-process contract).
      const classifiedExitCode = classifySetupExitCode(process.exitCode, registrySkewUnexempted);
      if (classifiedExitCode === SETUP_EXIT_REGISTRY_SKEW) {
        for (const line of registrySkewVerdictLines(registrySkewUnexempted)) console.warn(line);
      }
      process.exitCode = classifiedExitCode;
    }
  } finally {
    await client.end();
  }
}

// ---------------------------------------------------------------------------
// Core schema migrations (`cinatra instance db migrate [--down] [--count=N]`)
// ---------------------------------------------------------------------------
//
// Ops entry point for the node-pg-migrate runner (cinatra#116/#118): applies
// pending migrations/core/ modules, or reverts the newest core ledger rows
// with `--down`. Works in dev checkouts AND inside the standalone production
// image (the migration runner is resolved from the checkout's
// packages/migrations, which the prod image copies in explicitly), run from the
// published CLI against the checkout:
//
//   CINATRA_REPO_ROOT=/app npx cinatra instance db migrate --down
//
// Setup and the app boot pass apply pending migrations automatically; this
// command exists for manual remediation and rollback.
//
// `--dir <abs> --namespace <ns>` (always together) is the OPERATOR ESCAPE
// HATCH for a NON-core source (#118): point it at an extension's materialized
// migrations directory to revert (or re-apply) that extension's newest ledger
// rows — e.g. when a core `--down` is fenced off because an `ext_…` row is
// newest. The host applies extension migrations automatically at
// boot/install/hot-activate; this flag pair exists for remediation only.

async function runDbMigrate(rest) {
  // Strict argv parse for a DDL-applying command: every token must be a known
  // flag or the VALUE of a value-taking flag — a stray positional must fail
  // fast, never silently proceed to apply/revert migrations.
  const valueTakingFlags = new Set(["--count", "--dir", "--namespace"]);
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--down") continue;
    if (valueTakingFlags.has(arg)) {
      i++; // the next token is this flag's value (readOptionValue consumes it)
      continue;
    }
    if ([...valueTakingFlags].some((f) => arg.startsWith(`${f}=`))) continue;
    throw new Error(
      `Unexpected argument "${arg}" for cinatra instance db migrate. Supported: --down, --count=N, --dir <abs> --namespace <ns>.`,
    );
  }
  const repoRoot = getRepoRoot();
  // Migration runner resolved from the checkout (not bundled in the thin CLI).
  const { runCoreMigrations, runNamespacedMigrations } = await loadMigrations(repoRoot);
  const env = collectEnvironment(repoRoot);
  const connectionString = requiredEnv(env, "SUPABASE_DB_URL");
  const schemaName = env.SUPABASE_SCHEMA?.trim() || "cinatra";
  const down = rest.includes("--down");
  const countRaw = readOptionValue(rest, "--count");
  let count;
  if (countRaw !== null) {
    count = Number(countRaw);
    if (!Number.isInteger(count) || count < 1) {
      throw new Error(`Invalid --count=${countRaw}. Expected a positive integer.`);
    }
  }
  const dirRaw = readOptionValue(rest, "--dir");
  const namespaceRaw = readOptionValue(rest, "--namespace");
  if ((dirRaw === null) !== (namespaceRaw === null)) {
    throw new Error("cinatra instance db migrate: --dir and --namespace must be provided together.");
  }
  let result;
  let label = "Core";
  if (dirRaw !== null) {
    if (!path.isAbsolute(dirRaw)) {
      throw new Error("cinatra instance db migrate: --dir must be an absolute path (the remediation target must not depend on cwd).");
    }
    label = namespaceRaw.replace(/__$/, "");
    // Namespace shape is validated by the runner itself (assertValidNamespace)
    // — a malformed/truncated namespace must never reach prefix fencing.
    result = await runNamespacedMigrations({
      connectionString,
      schemaName,
      dirAbs: dirRaw,
      namespace: namespaceRaw,
      direction: down ? "down" : "up",
      ...(count !== undefined ? { count } : {}),
    });
  } else {
    result = await runCoreMigrations({
      connectionString,
      schemaName,
      rootDir: repoRoot,
      direction: down ? "down" : "up",
      ...(count !== undefined ? { count } : {}),
    });
  }
  if (result.ranNames.length === 0) {
    console.log(`${label} migrations (${schemaName}): ${down ? "nothing to revert" : "up to date"}.`);
  } else {
    console.log(
      `${label} migrations (${schemaName}): ${down ? "reverted" : "applied"} ${result.ranNames.length} — ${result.ranNames.join(", ")}`,
    );
  }
}

// ---------------------------------------------------------------------------
// `cinatra instance db upgrade-preflight` — fail-closed upgrade preflight
// (cinatra-cli#128, upgrade-paths epic cinatra-ai/cinatra#1419).
//
// Read-only. Resolves the instance, then drives the pure preflight
// (src/upgrade-preflight.mjs) over an INJECTED docker-backed transport. The
// preflight detects each stateful service's deployed data-format version
// (recorded ledger version → probe → authoritative on-disk marker) and reports
// whether recreating its container is safe; it NEVER recreates anything.
//
// DISCOVERY = the checkout's resolved compose config ∪ the recorded ledger.
// Inside an install checkout, `docker compose config` (the row's recorded
// files/project) is the recreate INTENT: per stateful service it yields the
// image a recreate WOULD deploy (→ the natural TARGET version) and the ACTUAL
// resolved volume name. Ledger entries for services no longer in the config are
// still checked (integrity-only, target null). Outside a checkout, discovery is
// ledger-only. `--target <svc>=<ver>` overrides either.
//
// DETECTION SEAMS (all REAL as of cinatra-cli#129; the live probe + raw marker
// were fenced stubs in cli#128): the live version probe (`SHOW server_version`
// against the RUNNING container) and the raw PG_VERSION read from the
// deployment's ACTUAL data path (both pg layouts — src/pg-adapters.mjs). A null
// probe/marker on a non-empty, un-ledgered volume FAILS CLOSED rather than
// guessing. The empty-volume check is likewise real: `docker run --pull=never`
// over the service's own (already-pulled) image lists the volume root; any
// failure counts as non-empty (the fail-closed direction).
// ---------------------------------------------------------------------------
async function runDbUpgradePreflight(rest) {
  const { runPreflightCommand } = await import("./upgrade-preflight.mjs");
  const { readLedger } = await import("./version-ledger.mjs");
  const { resolveComposeConfig, statefulServicesFromComposeConfig } = await import("./version-ledger-capture.mjs");
  const { imageParts } = await import("./upgrade-matrix.mjs");
  const { makeProbeVersion, makeMarkerReader, PG_MARKER_READ_MOUNT } = await import("./pg-adapters.mjs");
  const { makeDockerCapture, makeInspectVolumeThreeWay, makeVolumeInspectSeams } = await import("./recreate-preflight.mjs");
  const { requireUsableInstanceRegistry, defaultInstanceRegistryPath, getInstance } =
    await import("./instance-registry.mjs");

  const flagSlug = readOptionValue(rest, "--instance");
  let repoRoot = null;
  try {
    repoRoot = getRepoRoot();
  } catch {
    /* not inside an install checkout — rely on --instance */
  }
  const registry = requireUsableInstanceRegistry(defaultInstanceRegistryPath());
  let row = null;
  if (flagSlug) {
    row = getInstance(registry, flagSlug) ?? null;
  } else if (repoRoot) {
    // cinatra-cli#230: the flat SLOT, never the `{ slug, slot }` envelope the
    // registry finder returns — `row.installDir`/`row.composeFiles`/
    // `row.composeProject` are read below, and on the envelope all three are
    // `undefined`, which silently resolves the compose config for the DEFAULT
    // project from the base compose pair instead of this instance's stack.
    row = findInstanceRowByInstallDir(registry, repoRoot);
  }
  const slug = flagSlug ?? row?.slug ?? null;
  if (!slug) {
    console.error(
      "upgrade-preflight: could not resolve an instance — pass --instance <slug> or run inside an install checkout.",
    );
    process.exitCode = 2;
    return;
  }

  // Best-effort read-only docker capture; ANY failure yields null so the
  // preflight fails closed rather than proceeding on a guess. The recreate
  // preflight's own capture: bounded from its spawn (SIGKILL of the command's
  // group at the bound), and a timeout, a signal or a spawn error is refused
  // before the status is read.
  const dockerCapture = makeDockerCapture(spawnSync);

  // Discover services: ledger entries first (integrity-only), then the
  // checkout's compose-config intent (adds/overrides the volume the deployment
  // ACTUALLY resolves + the target version the pinned image ships). Fail-closed
  // discovery: an unresolvable compose config inside a checkout ABORTS (exit 2,
  // via the discover-throw path) rather than silently degrading to ledger-only;
  // a matrix-known service whose data volume cannot be identified surfaces as a
  // fail-closed finding; a pinned image whose version does not land on the
  // service's axis carries its RAW tag as the target so the comparison fails
  // closed instead of collapsing into an integrity-only pass.
  const volumeImages = new Map(); // volumeName → image (for the emptiness probe)
  const serviceVolume = new Map(); // service → data volume name (for the marker read)
  const serviceImage = new Map(); // service → own image (--pull=never marker reader)
  const discover = () => {
    const specs = new Map();
    const { ledger } = readLedger(slug);
    for (const e of Object.values(ledger.services)) {
      specs.set(e.service, { service: e.service, volumeName: e.volume?.name ?? null, target: null });
      if (e.volume?.name && e.image) volumeImages.set(e.volume.name, e.image);
      if (e.volume?.name) serviceVolume.set(e.service, e.volume.name);
      if (e.image) serviceImage.set(e.service, e.image);
    }
    const configDir = row?.installDir ?? repoRoot;
    if (configDir) {
      const rowProject = row?.composeProject && row.composeProject !== "cinatra" ? row.composeProject : null;
      const config = resolveComposeConfig({
        targetDir: configDir,
        composeFiles: row?.composeFiles ?? null,
        composeProject: rowProject,
        capture: (cmd, args, opts) => (cmd === "docker" ? dockerCapture(args, opts) : null),
      });
      if (!config) {
        throw new Error(
          `could not resolve the compose config for ${configDir} — refusing a partial preflight. ` +
            `Ensure Docker Compose v2 is available and the checkout is intact, then retry.`,
        );
      }
      const { found, skipped } = statefulServicesFromComposeConfig(config);
      for (const s of found) {
        const target = s.dataFormatVersion ?? imageParts(s.image).tag ?? "unknown";
        specs.set(s.service, { service: s.service, volumeName: s.volumeName, target });
        volumeImages.set(s.volumeName, s.image);
        serviceVolume.set(s.service, s.volumeName);
        serviceImage.set(s.service, s.image);
      }
      for (const s of skipped) {
        specs.set(s.service, { service: s.service, volumeName: null, target: null, volumeUnidentified: s.reason });
      }
    }
    return [...specs.values()];
  };

  // `docker volume inspect` with an explicit three-way outcome: only docker's
  // own answer (exit 1 with "no such volume") counts as ABSENT; any other
  // failure, a timeout or a signal included, is an ERROR (and the transport
  // treats it fail-closed, never as an empty/fresh volume). The recreate
  // preflight's own reader, so `upgrade-preflight.mjs` passes an absent volume
  // only on that answer.
  const inspectVolumeThreeWay = makeInspectVolumeThreeWay(spawnSync);

  // The running container for a compose service (compose labels), or null when
  // it is down (→ the probe falls through to the raw marker). Best-effort.
  const runningContainerFor = (service) => {
    const project = row?.composeProject && row.composeProject !== "cinatra" ? row.composeProject : "cinatra";
    const out = dockerCapture([
      "ps",
      "--filter", `label=com.docker.compose.service=${service}`,
      "--filter", `label=com.docker.compose.project=${project}`,
      "--filter", "status=running",
      "--format", "{{.Names}}",
    ]);
    if (!out) return null;
    return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] ?? null;
  };
  // `docker exec` a read-only client in a running container; trimmed stdout or null.
  const dockerExec = (container, argv) => dockerCapture(["exec", container, ...argv]);
  // Read a marker from a volume via a throwaway container built from the
  // service's OWN already-pulled image (--pull=never), mounting the volume
  // read-only at PG_MARKER_READ_MOUNT (where PG_MARKER_READ_SH expects it).
  const dockerReadVolume = (volumeName, image, program) =>
    dockerCapture(
      ["run", "--rm", "--pull=never", "--entrypoint", "/bin/sh", "-v", `${volumeName}:${PG_MARKER_READ_MOUNT}:ro`, image, "-c", program],
      { timeoutMs: siteBound(60_000) },
    );

  const transport = {
    // The recreate preflight's own two inspect seams: `inspectVolumeStatus`
    // keeps the three-way answer, so the recheck after the probes
    // (`recheckVolumeStability`) reads a failed final inspect as uncertain,
    // never as "still absent".
    ...makeVolumeInspectSeams(inspectVolumeThreeWay),
    volumeState: (name) => {
      if (!name) return "absent";
      const res = inspectVolumeThreeWay(name);
      if (res.status === "absent") return "absent";
      if (res.status === "error") return "present"; // fail closed on a docker error
      // Real emptiness check over the service's own already-pulled image
      // (--pull=never: a read-only preflight never reaches the network). Any
      // failure → "present" (fail closed, never "empty" on a guess).
      const image = volumeImages.get(name);
      if (!image) return "present";
      const listing = dockerCapture(
        ["run", "--rm", "--pull=never", "--entrypoint", "/bin/sh", "-v", `${name}:/__preflight_probe:ro`, image, "-c", "ls -A /__preflight_probe"],
        { timeoutMs: siteBound(60_000) },
      );
      if (listing === null) return "present";
      return listing.length === 0 ? "empty" : "present";
    },
    // Live probe + raw PG_VERSION marker — the cli#128 fenced seams, now REAL
    // (cinatra-cli#129). The probe is only consulted when the ledger has no
    // entry (legacy install); a running server answers `SHOW server_version`,
    // else the raw marker is read from the deployment's ACTUAL data path.
    probeVersion: makeProbeVersion({ runningContainerFor, dockerExec }),
    readMarker: makeMarkerReader({
      volumeFor: (svc) => serviceVolume.get(svc) ?? null,
      imageFor: (svc) => serviceImage.get(svc) ?? null,
      dockerReadVolume,
    }),
    profileEnabled: () => true,
  };

  const code = runPreflightCommand(rest, { slug, discover, transport });
  if (code) process.exitCode = code;
}

// ---------------------------------------------------------------------------
// `cinatra instance db upgrade-major` — the sanctioned guarded Postgres
// major-version upgrade (cinatra-cli#129, upgrade-paths epic
// cinatra-ai/cinatra#1419). The command the preflight's STOP message points to.
//
// This handler is the INTEGRATION seam: it resolves the deployed version +
// target + volume/images for --service through the SAME read-only preflight
// detection (ledger → live probe → raw PG_VERSION marker), decides eligibility +
// the ledger transaction wiring in the pure core (src/upgrade-major.mjs), and —
// on --yes — DELEGATES the destructive dump→fresh-volume→restore MECHANICS to
// the product's guarded shell frame (scripts/upgrade/postgres-upgrade-major.sh,
// the exact mechanism the works-after upgrade-from arm proves with real docker),
// driving the REAL deployed-version ledger through that frame's
// UPGRADE_LEDGER_HOOK seam (src/upgrade-ledger-hook.mjs). Default is a dry run.
// ---------------------------------------------------------------------------
// Compose-service → authoritative matrix service id (the shell frame resolves
// eligibility by matrix id; the CLI ledger keys by the compose service name).
const PG_MATRIX_SERVICE_ID = Object.freeze({
  postgres: "platform-postgres",
  "nango-db": "nango-postgres",
  "twenty-db": "twenty-postgres",
  "plane-db": "plane-postgres",
});
// The cluster SUPERUSER each Postgres service is initialised with (compose
// POSTGRES_USER; default `postgres`). The guarded frame dumps/restores as this
// role — nango-db runs as `nango`, plane-db as `plane` — so a mismatched
// default would make the dump/verify fail against the real cluster.
const PG_SERVICE_SUPERUSER = Object.freeze({
  postgres: "postgres",
  "nango-db": "nango",
  "twenty-db": "postgres",
  "plane-db": "plane",
});

async function runDbUpgradeMajor(rest) {
  const { runUpgradeMajorCommand, UPGRADE_EXIT, makeUpgradeMajorVolumeSeams } = await import("./upgrade-major.mjs");
  const { makeInspectVolumeThreeWay } = await import("./recreate-preflight.mjs");
  const { runPreflight, VERDICTS } = await import("./upgrade-preflight.mjs");
  const { readLedger, defaultLedgerDir } = await import("./version-ledger.mjs");
  const { resolveComposeConfig, statefulServicesFromComposeConfig } = await import("./version-ledger-capture.mjs");
  const { imageParts, DEFAULT_UPGRADE_MATRIX } = await import("./upgrade-matrix.mjs");
  const { makeProbeVersion, makeMarkerReader, PG_MARKER_READ_MOUNT } = await import("./pg-adapters.mjs");
  const { requireUsableInstanceRegistry, defaultInstanceRegistryPath, getInstance } =
    await import("./instance-registry.mjs");

  const flagSlug = readOptionValue(rest, "--instance");
  let repoRoot = null;
  try {
    repoRoot = getRepoRoot();
  } catch {
    /* not inside an install checkout — rely on --instance for detection, but
       the guarded mechanism ships with the checkout (execute needs it). */
  }
  const registry = requireUsableInstanceRegistry(defaultInstanceRegistryPath());
  let row = null;
  if (flagSlug) row = getInstance(registry, flagSlug) ?? null;
  // cinatra-cli#230: unwrap to the flat slot — see the preflight handler above.
  else if (repoRoot) row = findInstanceRowByInstallDir(registry, repoRoot);
  const slug = flagSlug ?? row?.slug ?? null;
  if (!slug) {
    console.error("upgrade-major: could not resolve an instance — pass --instance <slug> or run inside an install checkout.");
    process.exitCode = 2;
    return;
  }

  const dockerCapture = (args, opts = {}) => {
    try {
      const r = spawnSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: DOCKER_CLI_PROBE_TIMEOUT_MS, ...opts });
      if (r.status !== 0) return null;
      return (r.stdout ?? "").trim();
    } catch {
      return null;
    }
  };

  // Detection context — MIRRORS the read-only preflight handler (same adapter
  // chain: ledger → live probe → raw PG_VERSION marker), so upgrade-major only
  // ever acts on a version the preflight would agree on.
  const volumeImages = new Map();
  const serviceVolume = new Map();
  const serviceImage = new Map();
  const discover = () => {
    const specs = new Map();
    const { ledger } = readLedger(slug);
    for (const e of Object.values(ledger.services)) {
      specs.set(e.service, { service: e.service, volumeName: e.volume?.name ?? null, target: null });
      if (e.volume?.name && e.image) volumeImages.set(e.volume.name, e.image);
      if (e.volume?.name) serviceVolume.set(e.service, e.volume.name);
      if (e.image) serviceImage.set(e.service, e.image);
    }
    const configDir = row?.installDir ?? repoRoot;
    if (configDir) {
      const rowProject = row?.composeProject && row.composeProject !== "cinatra" ? row.composeProject : null;
      const config = resolveComposeConfig({
        targetDir: configDir,
        composeFiles: row?.composeFiles ?? null,
        composeProject: rowProject,
        capture: (cmd, args, opts) => (cmd === "docker" ? dockerCapture(args, opts) : null),
      });
      if (config) {
        const { found, skipped } = statefulServicesFromComposeConfig(config);
        for (const s of found) {
          const target = s.dataFormatVersion ?? imageParts(s.image).tag ?? "unknown";
          specs.set(s.service, { service: s.service, volumeName: s.volumeName, target });
          volumeImages.set(s.volumeName, s.image);
          serviceVolume.set(s.service, s.volumeName);
          serviceImage.set(s.service, s.image);
        }
        for (const s of skipped) specs.set(s.service, { service: s.service, volumeName: null, target: null, volumeUnidentified: s.reason });
      }
    }
    return [...specs.values()];
  };

  // cinatra-cli#324: the recreate preflight's three-way volume reader. Only
  // docker's own exit 1 with "no such volume" is absent; a timeout, a signal
  // or any other failure is an inspect error, which the detection step
  // refuses (never a fresh volume).
  const inspectVolumeThreeWay = makeInspectVolumeThreeWay(spawnSync);
  const runningContainerFor = (service) => {
    const project = row?.composeProject && row.composeProject !== "cinatra" ? row.composeProject : "cinatra";
    const out = dockerCapture(["ps", "--filter", `label=com.docker.compose.service=${service}`, "--filter", `label=com.docker.compose.project=${project}`, "--filter", "status=running", "--format", "{{.Names}}"]);
    if (!out) return null;
    return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] ?? null;
  };
  const dockerExec = (container, argv) => dockerCapture(["exec", container, ...argv]);
  const dockerReadVolume = (volumeName, image, program) =>
    dockerCapture(["run", "--rm", "--pull=never", "--entrypoint", "/bin/sh", "-v", `${volumeName}:${PG_MARKER_READ_MOUNT}:ro`, image, "-c", program], { timeout: 60_000 });

  const transport = {
    // inspectVolume, the three-way inspectVolumeStatus (so the recheck after
    // the probes reads a failed final inspect as uncertain) and volumeState.
    ...makeUpgradeMajorVolumeSeams(inspectVolumeThreeWay, (name) => {
      const image = volumeImages.get(name);
      return image ? dockerReadVolume(name, image, "ls -A /__cinatra_pgver 2>/dev/null") : null;
    }),
    probeVersion: makeProbeVersion({ runningContainerFor, dockerExec }),
    readMarker: makeMarkerReader({ volumeFor: (svc) => serviceVolume.get(svc) ?? null, imageFor: (svc) => serviceImage.get(svc) ?? null, dockerReadVolume }),
    profileEnabled: () => true,
  };

  const resolvePlan = (parsed) => {
    let services = discover().filter((s) => s.service === parsed.service);
    if (!services.length) {
      return { refusal: { code: 2, reason: `"${parsed.service}" is not a stateful Postgres service in this deployment (nothing to upgrade).` } };
    }
    if (parsed.target) services = services.map((s) => ({ ...s, target: parsed.target }));
    const report = runPreflight({ slug, services, transport, matrix: DEFAULT_UPGRADE_MATRIX });
    const r = report.results[0];
    if (r.verdict === VERDICTS.SKIPPED) return { refusal: { code: 3, reason: `${parsed.service}: ${r.reason}` } };
    if (r.verdict === VERDICTS.BLOCKED || r.verdict === VERDICTS.FAIL_CLOSED) {
      return { refusal: { code: 3, reason: `${parsed.service}: ${r.reason}${r.remediation ? ` — ${r.remediation}` : ""}` } };
    }
    const sourceVolume = services[0].volumeName;
    if (!sourceVolume) return { refusal: { code: 3, reason: `could not identify the data volume for ${parsed.service}.` } };
    const detected = r.detected ?? null;
    const target = r.target ?? services[0].target ?? null;
    return {
      slug,
      detected,
      target,
      sourceVolume,
      sourceImage: detected ? `postgres:${detected}-alpine` : null,
      targetImage: serviceImage.get(parsed.service) ?? null,
      backupDir: null,
    };
  };

  const execute = (ctx) => {
    const mechanism = repoRoot ? path.join(repoRoot, "scripts", "upgrade", "postgres-upgrade-major.sh") : null;
    if (!mechanism || !existsSync(mechanism)) {
      console.error(
        `upgrade-major: the guarded mechanism (scripts/upgrade/postgres-upgrade-major.sh) was not found in your cinatra checkout${mechanism ? ` at ${mechanism}` : ""}. ` +
          "Run inside your checkout so the product's guarded upgrade frame is available.",
      );
      return UPGRADE_EXIT.USAGE;
    }
    const matrixId = PG_MATRIX_SERVICE_ID[ctx.service] ?? ctx.service;
    const backupDir = ctx.backupDir ?? mkdtempSync(path.join(os.tmpdir(), `cinatra-pgupgrade-${ctx.service}-`));
    const ledgerDir = process.env.CINATRA_VERSION_LEDGER_DIR || defaultLedgerDir();
    const hookPath = fileURLToPath(new URL("./upgrade-ledger-hook.mjs", import.meta.url));
    const targetTag = ctx.targetImage ? imageRefTagWithDigest(imageParts(ctx.targetImage)) : `${ctx.plan.to}-alpine`;
    const superuser = PG_SERVICE_SUPERUSER[ctx.service] ?? "postgres";
    const args = [
      mechanism,
      "--service", matrixId,
      "--volume", ctx.sourceVolume,
      "--from", ctx.plan.from,
      "--to", ctx.plan.to,
      "--from-tag", `${ctx.plan.from}-alpine`,
      "--to-tag", targetTag,
      "--backup-dir", backupDir,
      "--superuser", superuser,
    ];
    console.log(`Delegating to the guarded frame: ${matrixId} ${ctx.plan.from} -> ${ctx.plan.to} on '${ctx.sourceVolume}'`);
    const r = spawnSync("bash", args, {
      stdio: "inherit",
      env: {
        ...process.env,
        UPGRADE_LEDGER_HOOK: hookPath, // an executable (shebang) the frame calls: <hook> <op> <svc> <image> <vol>
        CINATRA_UPGRADE_LEDGER_SLUG: ctx.slug ?? slug,
        CINATRA_UPGRADE_LEDGER_SERVICE: ctx.service,
        CINATRA_UPGRADE_TARGET_MAJOR: ctx.plan.to,
        CINATRA_VERSION_LEDGER_DIR: ledgerDir,
      },
    });
    return typeof r.status === "number" ? r.status : UPGRADE_EXIT.INTERRUPTED;
  };

  const code = runUpgradeMajorCommand(rest, { resolvePlan, execute, matrix: DEFAULT_UPGRADE_MATRIX });
  if (code) process.exitCode = code;
}

/** `<repo>/<tag>@<digest>` → the tag+digest suffix a guarded frame's --to-tag
 *  wants (digest-bound when the pin carries one). */
function imageRefTagWithDigest({ tag, digest }) {
  if (!tag) return null;
  return digest ? `${tag}@${digest}` : tag;
}

// ---------------------------------------------------------------------------
// Update (`cinatra update` / `cinatra upgrade`) — cinatra-cli#11, #60.
// ---------------------------------------------------------------------------
//
// `cinatra update` is a TWO-CHOICE command (cinatra-cli#60):
//   1. Update the CLI       — `npm install -g @cinatra-ai/cinatra@latest` (the
//                             DEFAULT in a TTY). After it completes we print a
//                             "re-run cinatra" notice: the currently-running
//                             process still holds the OLD code.
//   2. Update an instance   — MOVE this checkout forward + reconcile deps + dev
//                             DB. By instance TYPE: dev → fast-forward the latest
//                             `origin/main`; prod → the latest `v*` release tag
//                             (today's behavior). The reconcile step is the same
//                             `instance refresh` flow (cinatra-cli#61). The
//                             git-move primitives are lazy-imported from the
//                             dependency-light install.mjs (same pattern as the
//                             install handler).
//
// Routing (parsed in update-target.mjs; back-compat per #60):
//   - explicit flag (`--cli` / `--instance` / an instance-only flag) wins, no prompt.
//   - TTY + no flag → the two-choice picker (default highlighted = CLI update).
//   - non-TTY + no flag → default to the INSTANCE update so existing
//     `cinatra update` scripts (which update the instance) keep working — it must
//     never hang waiting on stdin in a pipe/CI.
//
// `--dry-run` describes the chosen action on EITHER path and makes no changes.
// The instance path is never destructive to git history beyond an explicit
// --force (stash a dirty tree / hard-reset a divergent branch, exactly like
// install). The flag parsing + path/target decision logic lives in the pure,
// testable update-target.mjs (parseUpdateArgs / resolveUpdatePath /
// resolveInstanceMoveTarget).

async function runUpdate(rest) {
  // Parse + validate ALL flags up front (in the pure module) so a typo fails
  // loudly before any side effect (npm install / git move).
  const parsed = parseUpdateArgs(rest);
  // Validate the forwarded docker flags NOW (parseDevRefreshFlags throws on a
  // bad --docker= value) so we never move git and then fail the reconcile.
  parseDevRefreshFlags(parsed.refreshArgs);

  const isTty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const resolved = resolveUpdatePath(parsed.target, isTty);

  let chosen = resolved.path;
  if (resolved.interactive) {
    // No explicit selection + a TTY → present the two-choice picker. The default
    // highlighted choice is the CLI update.
    chosen = await promptUpdateChoice();
  } else {
    console.log(`update: ${resolved.reason}.`);
  }

  if (chosen === "cli") {
    await runCliUpdate(parsed);
    return;
  }
  await runInstanceUpdate(parsed);
}

/**
 * Interactive two-choice picker for `cinatra update` (TTY only). Returns "cli"
 * or "instance". Default highlighted on option 1 (CLI). Selection by typing the
 * NUMBER (1/2) or by arrow up/down + Enter; bare Enter accepts the default.
 *
 * Arrow-key navigation needs raw mode; if raw mode is unavailable we degrade to
 * a plain numbered prompt (still TTY, just no live highlight). Either way the
 * default is the CLI update.
 */
async function promptUpdateChoice() {
  const OPTIONS = [
    { value: "cli", label: "Update the CLI", hint: "npm install -g @cinatra-ai/cinatra@latest" },
    { value: "instance", label: "Update a Cinatra instance", hint: "move this checkout forward + reconcile deps/DB" },
  ];
  const DEFAULT_INDEX = 0;

  // Raw-mode arrow-key picker. Falls back to a numbered readline prompt when raw
  // mode is unavailable (e.g. a TTY that does not support setRawMode).
  const canRaw = typeof process.stdin.setRawMode === "function";
  if (canRaw) {
    return await new Promise((resolve) => {
      let index = DEFAULT_INDEX;
      const render = (first) => {
        if (!first) {
          // Move cursor up over the rendered option lines to redraw in place.
          process.stdout.write(`\x1b[${OPTIONS.length}A`);
        }
        for (let i = 0; i < OPTIONS.length; i += 1) {
          const sel = i === index;
          const marker = sel ? "›" : " ";
          const num = `${i + 1}.`;
          const line = `${marker} ${num} ${OPTIONS[i].label}  (${OPTIONS[i].hint})`;
          // Clear the line, then write the (optionally bold) option.
          process.stdout.write(`\x1b[2K${sel ? `\x1b[1m${line}\x1b[0m` : line}\n`);
        }
      };
      console.log("What would you like to update?  (↑/↓ or 1/2, Enter to confirm)\n");
      render(true);

      const stdin = process.stdin;
      stdin.setRawMode(true);
      stdin.resume();
      stdin.setEncoding("utf8");

      const cleanup = () => {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener("data", onData);
      };
      const choose = (i) => {
        cleanup();
        console.log("");
        resolve(OPTIONS[i].value);
      };
      const onData = (key) => {
        // Ctrl-C / Ctrl-D → abort the whole command (do not silently pick one).
        if (key === "" || key === "") {
          cleanup();
          console.log("");
          process.exit(130);
        }
        if (key === "\r" || key === "\n") {
          choose(index);
          return;
        }
        if (key === "1") {
          choose(0);
          return;
        }
        if (key === "2") {
          choose(1);
          return;
        }
        if (key === "\x1b[A" || key === "k") {
          index = (index - 1 + OPTIONS.length) % OPTIONS.length;
          render(false);
          return;
        }
        if (key === "\x1b[B" || key === "j") {
          index = (index + 1) % OPTIONS.length;
          render(false);
          return;
        }
      };
      stdin.on("data", onData);
    });
  }

  // Fallback: a plain numbered prompt (default = 1, the CLI update).
  console.log("What would you like to update?");
  for (let i = 0; i < OPTIONS.length; i += 1) {
    const def = i === DEFAULT_INDEX ? " [default]" : "";
    console.log(`  ${i + 1}. ${OPTIONS[i].label}  (${OPTIONS[i].hint})${def}`);
  }
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    while (true) {
      const answer = (await readline.question("Choose 1 or 2 [1]: ")).trim();
      if (answer === "") return OPTIONS[DEFAULT_INDEX].value;
      if (answer === "1") return OPTIONS[0].value;
      if (answer === "2") return OPTIONS[1].value;
    }
  } finally {
    readline.close();
  }
}

/** The globally installed CLI version `npm ls -g` names, or null. The listing
 *  is read only after exit status 0, and the read is bounded from its spawn
 *  (the read class); a failed, timed-out or signalled read is null. */
function readInstalledCliVersion() {
  const r = readChild("npm", ["ls", "-g", CLI_INSTALL_SPEC.split("@latest")[0], "--depth=0"], {
    timeoutMs: boundFor("read"),
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (!r.ok) return null;
  const m = r.stdout.match(/@cinatra-ai\/cinatra@(\S+)/);
  return m ? m[1] : null;
}

/**
 * Option 1 — update the CLI itself: `npm install -g @cinatra-ai/cinatra@latest`.
 * Prints the resolved new version + a "re-run cinatra" notice (the running
 * process still holds the old code). `--dry-run` prints the command and exits.
 */
async function runCliUpdate({ dryRun }) {
  if (dryRun) {
    console.log(`[dry-run] Would update the CLI: npm install -g ${CLI_INSTALL_SPEC}`);
    console.log("[dry-run] After it completes you would re-run `cinatra` to pick up the new code.");
    return;
  }

  console.log(`Updating the Cinatra CLI: npm install -g ${CLI_INSTALL_SPEC}`);
  runCommandOrThrow(
    "npm",
    ["install", "-g", CLI_INSTALL_SPEC],
    `Failed to update the CLI (npm install -g ${CLI_INSTALL_SPEC}). ` +
      "Check your npm global permissions (you may need a different prefix or sudo).",
  );

  // Read back the freshly-installed global version (best-effort — never fatal).
  // The listing is read only after `npm ls` exits 0, inside its bound (the read
  // class); any other answer leaves the version unnamed.
  const newVersion = readInstalledCliVersion();

  console.log(
    `\n✔ CLI updated${newVersion ? ` to ${newVersion}` : ""}. ` +
      "Re-run `cinatra` — the current process is still running the old code.",
  );
}

/**
 * Option 2 — update an instance: MOVE this checkout forward (by instance TYPE)
 * then reconcile deps + dev DB. dev → fast-forward latest `origin/main`;
 * prod → latest `v*` release tag (today's behavior). An explicit `--ref` always
 * overrides the type-derived default.
 */
// cinatra-cli#160: the deployed execution-plane package version is the CLI's
// protocol-version proxy (there is no runtime protocol endpoint yet — a later S1
// slice). Read from the checkout; null when the package/file is absent.
function readExecutionPlaneVersion(repoRoot) {
  try {
    const pj = JSON.parse(readFileSync(path.join(repoRoot, "packages", "execution-plane", "package.json"), "utf8"));
    return typeof pj.version === "string" ? pj.version : null;
  } catch {
    return null;
  }
}

async function runInstanceUpdate({ ref: pinnedRef, force, refreshArgs, dryRun }) {
  // Anchor on the operator's checkout (same resolution every other in-checkout
  // command uses). update operates on an EXISTING checkout — getRepoRoot throws
  // the actionable "must run from inside a cinatra checkout" message otherwise.
  const repoRoot = getRepoRoot();

  // Read the runtime mode from .env.local (authoritative; a shell override cannot
  // change it). The mode SELECTS the move target: dev → origin/main, prod →
  // latest release. The file must exist + name a mode (the instance must have
  // been installed); otherwise there is nothing to update.
  const envPath = path.join(repoRoot, ".env.local");
  if (!existsSync(envPath)) {
    throw new Error(
      "No .env.local found. `cinatra update --instance` moves an existing checkout to a newer version — " +
        "run `cinatra install` (or `make setup`) first.",
    );
  }
  const fileEnv = parseEnvFile(envPath);
  const fileMode = APP_RUNTIME_MODE_ENV_KEYS.map((key) =>
    typeof fileEnv[key] === "string" ? fileEnv[key].trim() : "",
  ).find((value) => value.length > 0);
  if (!fileMode) {
    throw new Error(
      "No CINATRA_RUNTIME_MODE set in .env.local. `cinatra update --instance` moves an existing checkout — " +
        "run `cinatra install` first.",
    );
  }
  // Fail-CLOSED mode resolution (cinatra-cli#146): treat the instance as
  // development ONLY when .env.local clearly names a development runtime;
  // everything else — production in any spelling (incl. a trailing `# comment` or a
  // quote parseEnvFile preserves) or an unrecognized value — resolves to
  // production, so resolveInstanceMoveTarget REJECTS `--ref` and the checkout is
  // never run through the dev deps/DB reconcile. normalizeRuntimeMode's exact-match
  // blocklist would silently downgrade an annotated production value to development.
  const instanceMode = isDevelopmentModeValue(fileMode) ? "development" : "production"; // "development" | "production"
  const isDev = instanceMode === "development";

  // Preflight the SAME shell-override guard the dev reconcile enforces, but BEFORE
  // the git move — a `SUPABASE_DB_URL`/`SUPABASE_SCHEMA` shell export that differs
  // from .env.local would make the post-move dev reconcile throw, leaving the
  // checkout advanced but deps/DB unreconciled. Fail fast here so a known
  // reconcile blocker never produces a half-applied update. (Only matters for the
  // dev path, which runs the reconcile; harmless to check either way.)
  if (isDev) {
    for (const key of ["SUPABASE_DB_URL", "SUPABASE_SCHEMA"]) {
      const shellValue = process.env[key];
      if (shellValue !== undefined && shellValue.trim() !== (fileEnv[key]?.trim() ?? "")) {
        throw new Error(
          `Refusing: ${key} is set in your shell environment and differs from .env.local. ` +
            "cinatra update reconciles the .env.local dev database after moving git — unset the override " +
            "(or run from a clean shell) and retry.",
        );
      }
    }
  }

  // Decide the git-move target from the instance type (+ an explicit --ref).
  const move = resolveInstanceMoveTarget(instanceMode, pinnedRef);

  const currentSha = (() => {
    try {
      return execFileSync("git", ["-C", repoRoot, "rev-parse", "--short", "HEAD"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      return null;
    }
  })();
  if (currentSha) console.log(`Current commit: ${currentSha}`);
  console.log(`- Instance type: ${instanceMode}.`);

  // Lazy-import the dependency-light git-move helpers from install.mjs (same
  // pattern as the install handler) — keeps the thin-CLI core lean.
  const { resolveLatestReleaseTag, moveExistingCheckoutToRef } = await import("./install.mjs");

  // Resolve the concrete target ref. prod's default (move.ref === null) means
  // "the latest v* release tag" — resolved here from origin.
  let targetRef = move.ref;
  if (targetRef === null) {
    targetRef = await resolveLatestReleaseTag({ targetDir: repoRoot });
  }
  console.log(`- Target: ${targetRef} (${move.source}).`);

  if (dryRun) {
    console.log(
      `[dry-run] Would move ${repoRoot} to ${targetRef} (kind=${move.kind}` +
        `${force ? ", --force" : ""})${isDev ? ", then reconcile deps + dev DB." : "."}`,
    );
    if (!isDev) {
      console.log(
        "[dry-run] prod instances run on release-tagged Docker images — the checkout move is the update.",
      );
    }
    return;
  }

  // Move the checkout to the target. The helper fetches the EXACT ref, resolves
  // it to a concrete commit (NOT ambient FETCH_HEAD), and fast-forwards (or, with
  // --force, hard-resets) onto it. Returns the new HEAD sha.
  const oldExecVersion = readExecutionPlaneVersion(repoRoot);
  const newSha = moveExistingCheckoutToRef({ targetDir: repoRoot, ref: targetRef, kind: move.kind, force });
  console.log(`✓ Checkout moved to ${targetRef} (${newSha}).`);

  if (isDev) {
    // Reconcile deps + dev DB schema to the freshly-moved code — exactly the
    // `instance refresh` flow (cinatra-cli#61; idempotent, non-destructive).
    // Forward the (already validated) docker flags through verbatim.
    console.log("- Reconciling dependencies + dev database to the new code…");
    await runDevRefresh(refreshArgs);
    console.log(`\n✔ Instance updated to ${targetRef}. Restart your dev server: make dev`);
  } else {
    // prod instances run on release-tagged Docker images: the checkout move is
    // the update. We do NOT run the dev reconcile (it is dev-only, fail-closed).
    console.log(
      `\n✔ Instance checkout moved to ${targetRef}. ` +
        "Apply it the production way: rebuild/redeploy the release-tagged images.",
    );
  }

  // cinatra-cli#174 (exec-plane S4): surface execution-plane update coordination.
  // The deployed execution-plane package MAJOR is the protocol proxy (old→new);
  // a major hop needs the drain + roll-workers-before-app order (+ rollback path).
  // The MODE lives in the instance database, so read the settings row — an
  // unreachable DB reports `disabled` and simply prints no coordination.
  const execMode = (await readExecutionSettingsRow(fileEnv)).settings.mode;
  if (execMode !== "disabled") {
    const newExecVersion = readExecutionPlaneVersion(repoRoot);
    const compat = checkProtocolCompatibility({
      appVersion: newExecVersion,
      brokerVersion: oldExecVersion,
      workerVersion: newExecVersion,
    });
    console.log(`\nExecution plane (${execMode}) — ${compat.detail}`);
    if (!compat.compatible) {
      console.log("  ⚠ Execution-plane protocol MAJOR changed across this update — follow the coordination order:");
    }
    const plan = planUpdateCoordination({ executionMode: execMode });
    for (const step of plan.steps) console.log(`    - ${step}`);
    if (!isDev) {
      console.log("");
      for (const line of prodExecutionUpdateGuidanceLines()) console.log(line);
    }
  }
}

// ---------------------------------------------------------------------------
// Dev environment refresh (`cinatra instance refresh`)
// ---------------------------------------------------------------------------
//
// Reconciles a contributor's local dev environment (dependencies + dev database
// schema) to the code they have checked out. The human owns git (pull /
// checkout); this command never touches it. It is the idempotent,
// non-destructive subset of `scripts/setup.sh` minus .env.local creation —
// dev-mode only, never updates extensions, never deploys (it DOES rebuild the local
// execution-plane L0 image when the instance runs the sandbox locally — cinatra-cli#160).

async function runDevRefresh(rest) {
  const repoRoot = getRepoRoot();
  const envPath = path.join(repoRoot, ".env.local");

  // Guard 1: there must be an existing dev checkout to reconcile (clearest message
  // for the common "haven't set up yet" case; the mode guard below also fails closed).
  if (!existsSync(envPath)) {
    throw new Error(
      "No .env.local found. `cinatra instance refresh` reconciles an existing dev checkout — run `make setup` first.",
    );
  }

  // Read the RAW .env.local values — NOT collectEnvironment(), which overlays
  // process.env over the file. Reading the file directly makes it authoritative
  // so (a) a `CINATRA_RUNTIME_MODE=development` shell override cannot bypass a
  // production .env.local, and (b) the docker isolation markers below reflect the
  // worktree file rather than an inherited/global env that could mask them.
  const fileEnv = parseEnvFile(envPath);

  // Guard 2: dev mode only, fail-closed. The mode MUST be explicitly set in the
  // file (normalizeRuntimeMode treats blank/garbage as "development", so a bare
  // presence check is required) and must not resolve to production. Production
  // updates ship as release-tagged Docker images, never through this command.
  const fileMode = APP_RUNTIME_MODE_ENV_KEYS.map((key) =>
    typeof fileEnv[key] === "string" ? fileEnv[key].trim() : "",
  ).find((value) => value.length > 0);
  if (!fileMode) {
    throw new Error(
      "No CINATRA_RUNTIME_MODE set in .env.local. `cinatra instance refresh` reconciles an existing dev " +
        "checkout — run `make setup` first.",
    );
  }
  // Strict allowlist (fail-closed): normalizeRuntimeMode() maps ANY non-prod value
  // ("staging", typos, "production # comment") to "development", so it is far too
  // loose for a privileged guard. Require the file value to be exactly development.
  const fileModeLower = fileMode.toLowerCase();
  if (fileModeLower !== "development" && fileModeLower !== "dev") {
    throw new Error(
      `cinatra instance refresh is development-only, but .env.local has CINATRA_RUNTIME_MODE=${fileMode}. ` +
        "It reconciles local dev dependencies and schema only; it never modifies git or production data.",
    );
  }

  // Keep .env.local authoritative end-to-end. runSetup() below reads
  // collectEnvironment(), where process.env OVERRIDES the file — so an inherited
  // shell `SUPABASE_DB_URL` / `SUPABASE_SCHEMA` could silently redirect the
  // migration to a different (possibly non-local) database after this guard passed.
  // Refuse when a shell override differs from the file rather than reconcile the
  // wrong target. (Unset in a normal shell, so this only trips on an explicit export.)
  for (const key of ["SUPABASE_DB_URL", "SUPABASE_SCHEMA"]) {
    const shellValue = process.env[key];
    if (shellValue !== undefined && shellValue.trim() !== (fileEnv[key]?.trim() ?? "")) {
      throw new Error(
        `Refusing: ${key} is set in your shell environment and differs from .env.local. ` +
          "cinatra instance refresh targets the .env.local dev database — unset the override " +
          "(or run from a clean shell) and retry.",
      );
    }
  }

  const { dockerMode, withDevApps } = parseDevRefreshFlags(rest);
  const dockerDecision = describeDockerDecision({ dockerMode, env: fileEnv });
  // cinatra-cli#291: the email safety switch's override address, validated
  // before anything runs — CINATRA_EMAIL_RECIPIENT_OVERRIDE, else the default.
  const emailRecipientOverride = resolveEmailRecipientOverride({ env: process.env });

  console.log("Refreshing the dev environment to match the checked-out code…");

  // 1. Infrastructure: bring up the bundled docker stack (idempotent). Skipped for
  //    isolated worktrees/clones (they borrow the shared main stack) and external
  //    infra in `auto` mode. `--docker=always` forces it and treats failure as fatal;
  //    `auto` warns and continues (setup below fails loudly if the DB is unreachable).
  if (dockerDecision.run) {
    try {
      console.log(`- Infrastructure: docker compose up -d (${dockerDecision.reason})…`);
      runCommandOrThrow("docker", ["compose", "-f", "docker-compose.yml", "-f", "docker-compose.dev.yml", "up", "-d"], "Failed to start Docker containers.", {
        cwd: repoRoot,
      });
      waitForPostgres(repoRoot);
      waitForRedis(repoRoot);
      waitForNango(repoRoot);
      console.log("  Postgres, Redis, and Nango are ready.");
      // cinatra-cli#211: heal/mint NANGO_SECRET_KEY now that nango-db is up —
      // this is the "next relevant command" for an instance installed before the
      // key was provisioned at all.
      reconcileNangoSecretKey(repoRoot);
      // cinatra-cli#128: this `up` deployed whatever the checkout now pins —
      // record the stateful-service versions in the instance's ledger
      // (best-effort; skipped when this checkout has no registered instance).
      // Recorded against the SAME project this refresh upped (no -p above).
      try {
        const { captureDeployedVersions } = await import("./version-ledger-capture.mjs");
        const { requireUsableInstanceRegistry, defaultInstanceRegistryPath } =
          await import("./instance-registry.mjs");
        // cinatra-cli#230: the flat SLOT. On the `{ slug, slot }` envelope
        // `instRow.composeProject` is `undefined`, so `requireProjectMatch`
        // below went in as null and captureDeployedVersions' "do not record
        // the wrong stack" guard never ran for ANY recorded instance.
        const instRow = findInstanceRowByInstallDir(
          requireUsableInstanceRegistry(defaultInstanceRegistryPath()),
          repoRoot,
        );
        if (instRow?.slug) {
          // This refresh upped the BARE project (no -p above); when the row
          // records a different explicit project, recording would bind another
          // stack's volumes to this slug — captureDeployedVersions refuses via
          // the project-match guard instead.
          const rowProject =
            instRow.composeProject && instRow.composeProject !== "cinatra" ? instRow.composeProject : null;
          await captureDeployedVersions({
            slug: instRow.slug,
            targetDir: repoRoot,
            requireProjectMatch: rowProject,
            log: console.log,
          });
        }
      } catch {
        /* best-effort — a recording failure never fails the refresh */
      }
    } catch (err) {
      if (dockerMode === "always") {
        throw err;
      }
      console.warn(
        "⚠ Could not start/verify the docker stack (continuing — setup below will fail loudly if the " +
          `database is unreachable): ${err && err.message ? err.message : err}`,
      );
    }
  } else {
    console.log(`- Infrastructure: skipped (${dockerDecision.reason}).`);
  }

  // 2. Dependencies: plain install so an intentionally-changed lockfile is honored
  //    (frozen installs are for CI, not a contributor reconcile).
  const depsInvocation = resolvePnpmInstallInvocation({ repoRoot });
  console.log(`- Dependencies: ${depsInvocation.label}…`);
  runCommandOrThrow(
    depsInvocation.command,
    depsInvocation.args,
    `Failed to install dependencies (${depsInvocation.label}).`,
    { cwd: repoRoot },
  );

  // 3. Database + settings: the existing idempotent dev setup (additive bootstrap +
  //    ensure* settings) followed by the versioned core migration chain
  //    (migrations/core/, recorded in the pgmigrations ledger) — both run inside
  //    runSetup. Dev app sync is skipped by default to keep refresh fast; pass
  //    --with-dev-apps to opt into dev-app reconciliation.
  console.log("- Database + settings: running idempotent dev setup…");
  await runSetup("dev", { skipDevApps: !withDevApps });

  // 3a. cinatra-cli#291 — the email safety switch, once the reconcile above
  //     succeeded: an existing development or preview installation that has
  //     no setting stored gets the switch on (a stored one is kept as it is).
  //     Refresh is development-only (guard 2 above), so every profile gets it.
  await ensureDevEmailSafety({
    targetDir: repoRoot,
    mode: "dev",
    override: emailRecipientOverride,
    log: console.log,
  });

  // 3b. Execution plane (cinatra-cli#174): when this instance runs the sandbox
  //     locally (execution mode local-dev), rebuild the L0 image so the worker
  //     moves with the app on every refresh — refresh previously skipped image
  //     rebuilds. Best-effort: a docker hiccup warns, never fails the reconcile.
  //     An unset / disabled / remote instance skips (no local worker to rebuild).
  {
    const { settings: execSettings } = await readExecutionSettingsRow(fileEnv);
    if (execSettings.mode === "local-dev") {
      try {
        console.log("- Execution plane: rebuilding the L0 sandbox image…");
        const imageRef = readExecutionEnv(fileEnv).imageRef;
        const acquired = acquireL0Image({ repoRoot, executionMode: "local-dev", imageRef, log: console.log });
        if (acquired.digest) {
          writeExecutionPinRecord(repoRoot, {
            mode: "local-dev",
            imageRef: acquired.imageRef,
            digest: acquired.digest,
            action: acquired.action,
          });
        }
      } catch (err) {
        console.warn(`  ⚠ Could not rebuild the sandbox image (continuing): ${err && err.message ? err.message : err}`);
      }
    }
  }

  // 3c. cinatra-cli#287 — the machine-shared Twenty CRM, once the reconcile
  //     above succeeded: an existing dev or preview installation gains the
  //     stack and the example views on its next upgrade (the connection follows
  //     at its next development start). The install's recorded choice is
  //     honoured, and a demo checkout is left to its demo overlay.
  await ensureDevTwentyCrm({
    targetDir: repoRoot,
    mode: fileEnv.CINATRA_INSTALL_PROFILE === "demo" ? "demo" : "dev",
    noTwenty: readTwentyMode(repoRoot) === "off",
    log: console.log,
  });

  // 4. Advisory: additive schema is reconciled automatically and the versioned
  //    migration chain has been applied (or ledger-faked on a fresh schema) by
  //    runSetup above — transformational changes no longer require manual,
  //    release-note-driven steps.
  console.log(
    "\n✔ Dev environment refreshed — dependencies, additive schema, and the versioned core migration chain (pgmigrations ledger) are in sync.",
  );
  console.log("  Restart your dev server: make dev");
}

// ---------------------------------------------------------------------------
// Branch isolation setup (for git worktrees)
// ---------------------------------------------------------------------------

function findFreePort(start, end) {
  return new Promise((resolve, reject) => {
    const tryPort = (port) => {
      if (port > end) {
        reject(new Error(`No free port found between ${start} and ${end}.`));
        return;
      }
      const server = net.createServer();
      server.once("error", () => {
        tryPort(port + 1);
      });
      server.once("listening", () => {
        server.close(() => resolve(port));
      });
      server.listen(port, "127.0.0.1");
    };
    tryPort(start);
  });
}

/**
 * Resolve the worktree's current branch name in a way that NEVER returns
 * the literal string "HEAD" for a
 * detached worktree (which would defeat the collision guard). Tries:
 *   1. `git symbolic-ref --short HEAD` — fails fast in detached state
 *   2. Original branch from an in-progress rebase
 *      (rebase-merge/head-name or rebase-apply/head-name in $GIT_DIR)
 *   3. Returns null — callers decide whether to fall back to slug or SKIP
 */
function resolveRealBranchName(worktreePath) {
  // (1) symbolic-ref — non-zero exit on detached HEAD.
  try {
    const out = execFileSync(
      "git",
      ["-C", worktreePath, "symbolic-ref", "--quiet", "--short", "HEAD"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    )
      .toString()
      .trim();
    if (out) return out;
  } catch {
    // Detached — fall through.
  }
  // (2) Try to recover the original branch from in-progress rebase state.
  try {
    const gitDir = execFileSync(
      "git",
      ["-C", worktreePath, "rev-parse", "--git-dir"],
      { encoding: "utf8" },
    )
      .toString()
      .trim();
    if (gitDir) {
      const absGitDir = path.isAbsolute(gitDir)
        ? gitDir
        : path.resolve(worktreePath, gitDir);
      for (const rel of ["rebase-merge/head-name", "rebase-apply/head-name"]) {
        const candidate = path.join(absGitDir, rel);
        if (existsSync(candidate)) {
          const raw = readFileSync(candidate, "utf8").trim();
          // head-name looks like `refs/heads/feature-foo` — strip the prefix.
          return raw.replace(/^refs\/heads\//, "");
        }
      }
    }
  } catch {
    // Fall through.
  }
  return null;
}

function sanitizeBranchSlug(branch) {
  let candidate = String(branch ?? "").trim();
  if (!candidate) {
    return "";
  }
  return candidate
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
}

function serializeEnv(envObj, sourceOrder) {
  const written = new Set();
  const lines = [];
  for (const key of sourceOrder) {
    if (key in envObj) {
      lines.push(`${key}=${envObj[key]}`);
      written.add(key);
    }
  }
  for (const key of Object.keys(envObj)) {
    if (!written.has(key)) {
      lines.push(`${key}=${envObj[key]}`);
    }
  }
  return lines.join("\n") + "\n";
}

function readEnvFileOrdered(filePath) {
  const order = [];
  const values = {};
  if (!existsSync(filePath)) {
    return { order, values };
  }
  const raw = readFileSync(filePath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const equalsIndex = trimmed.indexOf("=");
    if (equalsIndex === -1) {
      continue;
    }
    const key = trimmed.slice(0, equalsIndex).trim();
    let value = trimmed.slice(equalsIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in values)) {
      order.push(key);
    }
    values[key] = value;
  }
  return { order, values };
}

async function runSetupNango() {
  const repoRoot = getRepoRoot();
  const env = collectEnvironment(repoRoot);
  const connectionString = requiredEnv(env, "SUPABASE_DB_URL");
  const schemaName = env.SUPABASE_SCHEMA?.trim() || "cinatra";
  const runtimeMode = readConfiguredRuntimeMode(env);

  const bootstrapNangoSettings = await discoverBootstrapNangoSettings(env, runtimeMode);
  const client = await createClient(connectionString);
  await client.connect();
  try {
    const result = await ensureNangoSettings(client, schemaName, bootstrapNangoSettings);
    if (result.configured) {
      console.log(`Nango administration saved (source: ${result.source}, serverUrl: ${result.administration?.serverUrl ?? "default"}).`);
    } else {
      console.warn(
        "Nango secret key not found. Start the Nango container first (pnpm services), then re-run: cinatra instance setup nango",
      );
      process.exit(1);
    }
  } finally {
    await client.end().catch(() => null);
  }
}

async function runSetupBranch(argv) {
  // 1. Resolve paths
  const worktreePath = path.resolve(readOptionValue(argv, "--worktree-path") ?? process.cwd());

  let sourcePath = readOptionValue(argv, "--source-env");
  if (sourcePath) {
    sourcePath = path.resolve(sourcePath);
  } else {
    let mainRepoRoot;
    try {
      const commonDir = execFileSync(
        "git",
        ["-C", worktreePath, "rev-parse", "--path-format=absolute", "--git-common-dir"],
        { encoding: "utf8" },
      )
        .toString()
        .trim();
      if (!commonDir) {
        throw new Error("git rev-parse returned empty common-dir");
      }
      // Main repo root is the parent of the common .git directory
      mainRepoRoot = path.dirname(path.resolve(commonDir));
    } catch (error) {
      throw new Error(
        `Could not locate the main repo root via git: ${error.message}. ` +
          `Use --source-env <path> to point at the source .env.local.`,
      );
    }
    if (mainRepoRoot === worktreePath) {
      throw new Error(
        "Refusing to run branch setup on the main repo root — this would overwrite the source .env.local.",
      );
    }
    sourcePath = path.join(mainRepoRoot, ".env.local");
  }

  if (!existsSync(sourcePath)) {
    throw new Error(
      `Source .env.local not found at ${sourcePath}. Use --source-env <path> to override.`,
    );
  }

  // 2. Derive slug
  let slug = readOptionValue(argv, "--slug");
  let branch = null;
  if (!slug) {
    branch = resolveRealBranchName(worktreePath);
    if (!branch) {
      throw new Error(
        `Could not read git branch from ${worktreePath} ` +
          `(detached HEAD with no in-progress rebase, or git missing). ` +
          `Use --slug <slug> to override.`,
      );
    }
    slug = sanitizeBranchSlug(branch);
  }
  if (!/^[a-z0-9][a-z0-9-]{0,29}$/.test(slug)) {
    throw new Error(
      `Derived slug "${slug}" is invalid. Must match /^[a-z0-9][a-z0-9-]{0,29}$/. ` +
        `Use --slug <slug> to override.`,
    );
  }

  // Worktree-name collision guard. Blocks if the proposed slug names an
  // existing worktree directory or local branch in the same repo. `--force`
  // bypasses; intended for explicit resume of a still-named worktree.
  const force = argv.includes("--force");
  let guardRepoRoot = worktreePath;
  try {
    const commonDir = execFileSync(
      "git",
      ["-C", worktreePath, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { encoding: "utf8" },
    )
      .toString()
      .trim();
    if (commonDir) guardRepoRoot = path.dirname(path.resolve(commonDir));
  } catch {
    // Best-effort — fall back to worktreePath for the git invocations below.
  }
  const { runCollisionCheck, makeDefaultGitImpl, formatResult } = await import(
    "./worktree-collision-guard.mjs"
  );
  // Self-context — if `cinatra instance branch setup` is re-running inside the
  // already-provisioned worktree, that's not a collision.
  let selfBranch = null;
  try {
    selfBranch = execFileSync(
      "git",
      ["-C", worktreePath, "rev-parse", "--abbrev-ref", "HEAD"],
      { encoding: "utf8" },
    )
      .toString()
      .trim();
  } catch {
    // best-effort
  }
  const guardResult = runCollisionCheck({
    slug,
    repoRoot: guardRepoRoot,
    selfWorktreePath: worktreePath,
    selfBranch,
    ...makeDefaultGitImpl(guardRepoRoot),
  });
  const guardLine = formatResult(guardResult);
  if (guardResult.verdict === "COLLISION") {
    console.error(guardLine);
    if (!force) {
      throw new Error(
        `Worktree slug "${guardResult.slug}" already exists ` +
          `(${guardResult.kind}=${guardResult.path ?? guardResult.branch}). ` +
          `If you intend to reuse it, pass --force.`,
      );
    }
    console.error(`[collision-guard] --force set; proceeding despite the collision.`);
  } else {
    console.log(guardLine);
  }

  // 3. Derive port
  let port;
  const portFlag = readOptionValue(argv, "--port");
  if (portFlag) {
    const parsed = Number.parseInt(portFlag, 10);
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      throw new Error(`Invalid --port ${portFlag}. Must be an integer between 1024 and 65535.`);
    }
    port = parsed;
  } else {
    port = await findFreePort(3001, 3099);
  }

  // 4. Read source env and build output env
  const { order: sourceOrder, values: sourceEnv } = readEnvFileOrdered(sourcePath);
  const outputEnv = { ...sourceEnv };

  let schemaName = `cinatra_${slug.replace(/-/g, "_")}`;
  let queueName = `cinatra-bg-${slug}`;
  const baseUrl = `http://localhost:${port}`;

  outputEnv.PORT = String(port);
  outputEnv.SUPABASE_SCHEMA = schemaName;
  outputEnv.BULLMQ_QUEUE_NAME = queueName;
  outputEnv.BETTER_AUTH_URL = baseUrl;
  outputEnv.NEXT_PUBLIC_BETTER_AUTH_URL = baseUrl;
  // LANGGRAPH_CINATRA_BASE_URL is no longer written. No runtime code reads it;
  // only old dev .env.local files may still carry it. The per-clone WayFlow
  // container consumes CINATRA_BASE_URL directly via compose env, not via the
  // host's .env.local.
  // TUNNEL_METRICS_PORT is also no longer set automatically; old worktrees may
  // still have a stale line, which can be removed by hand if needed.

  if ("NEXT_PUBLIC_APP_URL" in sourceEnv) {
    outputEnv.NEXT_PUBLIC_APP_URL = baseUrl;
  }
  if ("NEXT_PUBLIC_SITE_URL" in sourceEnv) {
    outputEnv.NEXT_PUBLIC_SITE_URL = baseUrl;
  }

  // 5. Write .env.local (or skip if already configured — migrations + seeding still run)
  const outPath = path.join(worktreePath, ".env.local");
  if (existsSync(outPath) && !argv.includes("--force")) {
    // .env.local exists — read it to get the schema this worktree is already wired to,
    // then skip to migrations + seeding so re-running branch setup is always safe.
    const { values: existingEnv } = readEnvFileOrdered(outPath);
    const existingSchema = existingEnv.SUPABASE_SCHEMA?.trim();
    if (!existingSchema) {
      throw new Error(
        `SUPABASE_SCHEMA missing from existing ${outPath}. Re-run with --force to recreate .env.local.`,
      );
    }
    console.log(`.env.local already exists — skipping .env.local write, running migrations + seeding for schema ${existingSchema}.`);
    schemaName = existingSchema;
    // Also reuse the existing queue name so the summary at the end reflects
    // what this worktree actually uses (not the slug-derived form). Cosmetic
    // only — fixes a small asymmetry that mirrored the teardown bug.
    const existingQueue = existingEnv.BULLMQ_QUEUE_NAME?.trim();
    if (existingQueue) {
      queueName = existingQueue;
    }
  } else {
    const content = serializeEnv(outputEnv, sourceOrder);
    writeFileSync(outPath, content, { mode: 0o600 });
  }

  // 6. Create & migrate the branch schema, then seed metadata from source schema
  const connectionString = sourceEnv.SUPABASE_DB_URL?.trim();
  if (!connectionString) {
    throw new Error(
      `SUPABASE_DB_URL missing from ${sourcePath}. Cannot provision the branch schema.`,
    );
  }
  const sourceSchemaName = sourceEnv.SUPABASE_SCHEMA?.trim() || "cinatra";
  const client = await createClient(connectionString);
  await client.connect();
  try {
    // Fresh branch schemas ledger-FAKE the core migration chain (the
    // bootstrap produces the current shape); a re-run against an existing
    // branch schema applies real migrations. Probe before base tables exist.
    // Runs BEFORE the seed copy so the branch ledger reflects the chain the
    // copied (already-migrated) source rows were produced under.
    //
    // Resolve the runner CODE from `guardRepoRoot` — the INSTALLED main checkout
    // (a fresh `git worktree` is not `pnpm install`ed, so its node_modules may
    // be absent; this branch setup runs BEFORE any install in the worktree).
    // The migration SOURCES still come from `rootDir: worktreePath` below — the
    // worktree's `migrations/core/` is the chain to apply to the branch schema
    // (codex must-fix: runner-from-installed-main, sources-from-worktree).
    const { isFreshCoreSchema, runCoreMigrations } = await loadMigrations(guardRepoRoot);
    const freshCoreSchema = await isFreshCoreSchema(client, schemaName);
    await ensureStoreSchema(client, schemaName);
    const coreMigrations = await runCoreMigrations({
      connectionString,
      schemaName,
      rootDir: worktreePath,
      direction: "up",
      fake: freshCoreSchema,
    });
    console.log(
      `  Core migrations: ${coreMigrations.ranNames.length === 0 ? "up to date" : `${coreMigrations.faked ? "ledger-recorded" : "applied"} ${coreMigrations.ranNames.length}`}`,
    );
    // Seed all reference/business-data tables from source schema.
    // Skips operational tables (per-run state, audit trail, metrics) that should
    // start fresh on every branch. Seeds everything else so the branch has full
    // data parity with source on day one — objects (contacts, typed data),
    // agent_templates, skills, campaigns, model_pricing, MCP config, etc.
    // SEED_SKIP_TABLES is defined at module scope (shared with runRefreshSeed).
    const sourceTables = await client.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name`,
      [sourceSchemaName],
    ).catch(() => ({ rows: [] }));
    // Resolve primary key column per table — not always "id" (e.g. metadata uses "key").
    const pkResult = await client.query(
      `SELECT kcu.table_name, kcu.column_name
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
       WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = $1`,
      [sourceSchemaName],
    ).catch(() => ({ rows: [] }));
    const pkByTable = {};
    for (const { table_name, column_name } of pkResult.rows) {
      pkByTable[table_name] = column_name;
    }

    for (const { table_name } of sourceTables.rows) {
      if (SEED_SKIP_TABLES.has(table_name)) continue;
      // The migrations ledger is recorded by the runner above, never copied:
      // copying the source's rows would duplicate names under fresh serial
      // ids and could import history the branch's migrations/core does not
      // have. (Deliberately NOT in SEED_SKIP_TABLES — runRefreshSeed uses
      // that list to TRUNCATE, and truncating a clone's ledger would re-run
      // the whole chain against already-migrated data.)
      if (table_name === "pgmigrations") continue;
      const rows = await client.query(
        `SELECT * FROM ${quoteIdentifier(sourceSchemaName)}.${quoteIdentifier(table_name)}`,
      ).catch(() => ({ rows: [] }));
      if (rows.rows.length === 0) continue;
      const pk = pkByTable[table_name] ?? "id";
      let seeded = 0;
      for (const row of rows.rows) {
        const cols = Object.keys(row);
        const colNames = cols.map((c) => quoteIdentifier(c)).join(", ");
        const placeholders = cols.map((_, i) => `$${i + 1}`).join(", ");
        const updateSet = cols
          .filter((c) => c !== pk)
          .map((c) => `${quoteIdentifier(c)} = EXCLUDED.${quoteIdentifier(c)}`)
          .join(", ");
        const conflict = updateSet
          ? `ON CONFLICT (${quoteIdentifier(pk)}) DO UPDATE SET ${updateSet}`
          : `ON CONFLICT (${quoteIdentifier(pk)}) DO NOTHING`;
        await client.query(
          `INSERT INTO ${quoteIdentifier(schemaName)}.${quoteIdentifier(table_name)} (${colNames}) VALUES (${placeholders}) ${conflict}`,
          cols.map((c) => row[c]),
        ).catch(() => {});
        seeded++;
      }
      console.log(`  Seeded ${seeded} ${table_name} rows from ${sourceSchemaName}`);
    }
  } finally {
    await client.end();
  }

  // Worktree symlink hygiene.
  // Detect and remove cross-worktree symlinks under packages/*/node_modules.
  // When a pnpm install runs from a sibling worktree root, sub-package
  // node_modules can end up as symlinks pointing outside this worktree's
  // filesystem root. Turbopack rejects these with
  //   "Symlink [project]/packages/X/node_modules is invalid, it points
  //    out of the filesystem root"
  // and the dev server fails on first compile. Auto-repair surfaces it at
  // setup time so the operator can run `pnpm install` once before `pnpm dev`.
  const repairedSymlinks = [];
  try {
    const packagesDir = path.join(worktreePath, "packages");
    if (existsSync(packagesDir)) {
      const { readdirSync, lstatSync, readlinkSync, unlinkSync } = await import("node:fs");
      const pkgEntries = readdirSync(packagesDir, { withFileTypes: true });
      for (const entry of pkgEntries) {
        if (!entry.isDirectory()) continue;
        const linkPath = path.join(packagesDir, entry.name, "node_modules");
        let stat;
        try {
          stat = lstatSync(linkPath);
        } catch {
          continue; // node_modules absent — fine, pnpm install will create
        }
        if (!stat.isSymbolicLink()) continue;
        const target = readlinkSync(linkPath);
        const absoluteTarget = path.isAbsolute(target)
          ? target
          : path.resolve(path.dirname(linkPath), target);
        // Cross-worktree if the target resolves outside the worktree's filesystem root.
        const isCrossWorktree = !absoluteTarget.startsWith(worktreePath + path.sep);
        // Broken if the target doesn't exist at all.
        const isBroken = !existsSync(absoluteTarget);
        if (isCrossWorktree || isBroken) {
          unlinkSync(linkPath);
          repairedSymlinks.push({
            link: path.relative(worktreePath, linkPath),
            target,
            reason: isBroken ? "broken" : "cross-worktree",
          });
        }
      }
    }
  } catch (err) {
    console.warn(
      `[setup] Worktree symlink hygiene scan skipped: ${err && err.message ? err.message : err}`,
    );
  }

  // 6b. Sync dev-app clones into THIS worktree (loud-but-
  // non-fatal — branch isolation above is already complete).
  try {
    await syncDevApps({
      repoRoot: resolveMainRepoRoot(worktreePath),
      targetRoot: worktreePath,
      argv,
    });
  } catch (err) {
    // Loud + non-zero exit (worktree/clone provisioning above stays intact), so
    // a wrong-origin / non-git / clone failure can't masquerade as clean setup.
    console.error(`⚠ Dev app sync FAILED: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
  }

  // 6c. Sync the companion extension repos into THIS worktree (no-op until
  // `cinatra.devExtensions` is populated). Same loud-but-non-fatal posture.
  let branchExtensionSync;
  let branchExtensionSyncFailed = false;
  try {
    branchExtensionSync = await syncCinatraDevExtensions({
      repoRoot: resolveMainRepoRoot(worktreePath),
      targetRoot: worktreePath,
      argv,
    });
  } catch (err) {
    branchExtensionSyncFailed = true;
    console.error(`⚠ Dev extension sync FAILED: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
  }
  // cinatra-cli#41: verify + non-destructively repair the link invariant before
  // regen so the manifest never references an emitted-but-unlinked connector.
  const branchLinkState = ensureClonedExtensionsLinked(worktreePath);
  // Keep THIS worktree's generated maps matching the extension set the sync
  // just put on its disk (cinatra#109/#110) — same gating as `setup dev`, plus
  // the #41 link gate.
  const branchGate = decideManifestRegenGate({
    syncFailed: branchExtensionSyncFailed,
    linkOk: branchLinkState.ok,
    stillMissing: branchLinkState.stillMissing,
    // No install runs on this path, so there is no install verdict to read —
    // but a blocked run must still name a re-link command THIS host can run.
    resolveInstallLabel: () => resolvePnpmInstallInvocation({ repoRoot: worktreePath }).label,
  });
  regenerateExtensionManifestAfterSync(worktreePath, branchExtensionSync, {
    failed: branchGate.blocked,
    blockedBy: branchGate.blockedBy,
    recovery: branchGate.recovery,
  });

  // 7. Print summary
  console.log(`Branch isolation configured for worktree ${worktreePath}`);
  if (branch) {
    console.log(`  Branch:      ${branch}`);
  }
  console.log(`  Slug:        ${slug}`);
  console.log(`  Port:        ${port}`);
  console.log(`  Schema:      ${schemaName}`);
  console.log(`  Queue:       ${queueName}`);
  console.log(`  .env.local:  ${outPath}`);
  // Name an install command this host can actually run (cinatra-cli#207). The
  // familiar bare `pnpm install` guidance is kept verbatim wherever pnpm exists;
  // only a host without it is told something different.
  const branchInstall = commandExists("pnpm", ["--version"])
    ? { label: "pnpm install" }
    : resolvePnpmInstallInvocation({ repoRoot: worktreePath });
  if (repairedSymlinks.length > 0) {
    console.log("");
    console.log(`Removed ${repairedSymlinks.length} cross-worktree / broken node_modules symlink(s):`);
    for (const { link, target, reason } of repairedSymlinks) {
      console.log(`  - ${link} -> ${target}  (${reason})`);
    }
    console.log(`  Run \`${branchInstall.label}\` in ${worktreePath} before \`pnpm dev\` to re-populate them locally.`);
  }
  console.log("");
  console.log(`Next: cd ${worktreePath} && ${branchInstall.label} && pnpm dev`);
}

async function runTeardownBranch(argv) {
  // 1. Resolve worktree path
  const worktreePath = path.resolve(readOptionValue(argv, "--worktree-path") ?? process.cwd());

  // 2. Require --yes (destructive-action gate; checked BEFORE any git / DB work)
  if (!argv.includes("--yes")) {
    throw new Error("cinatra instance branch teardown is destructive. Re-run with --yes to confirm.");
  }

  // 3. Derive slug — prefer --slug, else read git branch
  let slug = readOptionValue(argv, "--slug");
  let branch = null;
  if (!slug) {
    try {
      branch = execFileSync(
        "git",
        ["-C", worktreePath, "rev-parse", "--abbrev-ref", "HEAD"],
        { encoding: "utf8" },
      )
        .toString()
        .trim();
    } catch (error) {
      throw new Error(
        `Could not read git branch from ${worktreePath}: ${error.message}. ` +
          `Use --slug <slug> to override.`,
      );
    }
    slug = sanitizeBranchSlug(branch);
  }
  if (!/^[a-z0-9][a-z0-9-]{0,29}$/.test(slug)) {
    throw new Error(
      `Derived slug "${slug}" is invalid. Must match /^[a-z0-9][a-z0-9-]{0,29}$/. ` +
        `Use --slug <slug> to override.`,
    );
  }

  // 4. Read the worktree's .env.local ONCE. It's the authoritative record of
  //    what schema and queue this worktree actually used at provisioning
  //    time. If it declares SUPABASE_SCHEMA / BULLMQ_QUEUE_NAME, those win
  //    over the slug-derived names — otherwise the teardown drops a phantom
  //    schema and leaves the real one orphaned (this exact bug shipped a real
  //    worktree schema into orphan-land before the
  //    fix). MAIN-REPO .env.local is deliberately NOT consulted here: it
  //    would point teardown at `SUPABASE_SCHEMA=cinatra`, which is the live
  //    app schema. See packages/cli/src/teardown-config.mjs for the guards.
  let connectionString;
  let worktreeEnvValues = null;
  const worktreeEnvPath = path.join(worktreePath, ".env.local");
  if (existsSync(worktreeEnvPath)) {
    worktreeEnvValues = readEnvFileOrdered(worktreeEnvPath).values;
    connectionString = worktreeEnvValues.SUPABASE_DB_URL?.trim();
  }
  const { schemaName, queueName, schemaSource, queueSource } = resolveTeardownNames({
    slug,
    envSchema: worktreeEnvValues?.SUPABASE_SCHEMA?.trim(),
    envQueue: worktreeEnvValues?.BULLMQ_QUEUE_NAME?.trim(),
    envSource: worktreeEnvValues ? worktreeEnvPath : undefined,
  });

  // 5. Connection-string fallback — main repo .env.local is fine for DB / Redis
  //    URLs (worktrees share the same Postgres + Redis host), but only as a
  //    LAST RESORT after the worktree's own value was already preferred above.
  if (!connectionString) {
    // Fall back to main repo .env.local — mirrors runSetupBranch's git-common-dir walk.
    try {
      const commonDir = execFileSync(
        "git",
        ["-C", worktreePath, "rev-parse", "--path-format=absolute", "--git-common-dir"],
        { encoding: "utf8" },
      )
        .toString()
        .trim();
      if (commonDir) {
        const mainRepoRoot = path.dirname(path.resolve(commonDir));
        const mainEnvPath = path.join(mainRepoRoot, ".env.local");
        if (existsSync(mainEnvPath)) {
          const { values } = readEnvFileOrdered(mainEnvPath);
          connectionString = values.SUPABASE_DB_URL?.trim();
        }
      }
    } catch {
      /* fall through to error below */
    }
  }
  if (!connectionString) {
    throw new Error(
      `SUPABASE_DB_URL not found in ${worktreeEnvPath} or the main repo .env.local. ` +
        `Cannot drop the branch schema.`,
    );
  }

  // 6. Drop the schema (quoteIdentifier prevents SQL injection via slug)
  const client = await createClient(connectionString);
  await client.connect();
  try {
    await client.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schemaName)} CASCADE`);
  } finally {
    await client.end();
  }

  // 7. Auto-remove Redis queue keys (BullMQ does not clean them up itself).
  //    Falls back to printing the manual command if redis-cli is unreachable.
  const redisUrl = readRedisUrl(worktreePath);
  const redisResult = cleanupRedisQueueKeys(queueName, redisUrl);
  let queueSummary;
  console.log("");
  if (redisResult.ok) {
    if (redisResult.deletedCount === 0) {
      console.log(`Redis: no bull:${queueName}:* keys found (already clean).`);
      queueSummary = "no keys present";
    } else {
      console.log(`Redis: removed ${redisResult.deletedCount} bull:${queueName}:* key(s).`);
      queueSummary = `${redisResult.deletedCount} keys removed`;
    }
  } else {
    console.log(`Redis cleanup skipped: ${redisResult.error}`);
    console.log("To clean up manually, run:");
    console.log(`  redis-cli --scan --pattern 'bull:${queueName}:*' | xargs redis-cli del`);
    queueSummary = "manual cleanup needed — see above";
  }
  console.log("");

  // 8. Print summary (mirrors runSetupBranch's style)
  console.log(`Branch teardown complete for worktree ${worktreePath}`);
  if (branch) {
    console.log(`  Branch:  ${branch}`);
  }
  console.log(`  Slug:    ${slug}`);
  console.log(`  Schema:  ${schemaName}  (DROPPED, source: ${schemaSource})`);
  console.log(`  Queue:   ${queueName}  (${queueSummary}, source: ${queueSource})`);
}

function readRedisUrl(worktreePath) {
  const worktreeEnvPath = path.join(worktreePath, ".env.local");
  if (existsSync(worktreeEnvPath)) {
    const { values } = readEnvFileOrdered(worktreeEnvPath);
    const url = values.REDIS_URL?.trim();
    if (url) return url;
  }
  try {
    const commonDir = execFileSync(
      "git",
      ["-C", worktreePath, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { encoding: "utf8" },
    )
      .toString()
      .trim();
    if (commonDir) {
      const mainRepoRoot = path.dirname(path.resolve(commonDir));
      const mainEnvPath = path.join(mainRepoRoot, ".env.local");
      if (existsSync(mainEnvPath)) {
        const { values } = readEnvFileOrdered(mainEnvPath);
        const url = values.REDIS_URL?.trim();
        if (url) return url;
      }
    }
  } catch {
    /* fall through to default */
  }
  return undefined;  // redis-cli defaults to 127.0.0.1:6379
}

// Parse a redis connection string into { host, port, isLoopback, parsed }.
// `parsed:false` means an explicit REDIS_URL was set but the host could not
// be determined — callers MUST then fail closed (no in-container runner),
// never silently assume loopback:6379, which could clean the wrong Redis /
// falsely release the slot. `ioredis` accepts protocol-less
// forms (`host:port`, bare `host`) as well as `redis://` / `rediss://`, so
// try a scheme-prefixed parse before giving up.
export function parseRedisTarget(redisUrl) {
  if (!redisUrl) {
    // No URL configured → redis-cli's documented default.
    return { host: "127.0.0.1", port: 6379, isLoopback: true, parsed: true };
  }
  let host = null;
  let port = 6379;
  for (const candidate of [redisUrl, `redis://${redisUrl}`]) {
    try {
      const u = new URL(candidate);
      if (u.hostname) {
        host = u.hostname.replace(/^\[|\]$/g, ""); // unbracket IPv6 [::1]
        if (u.port) port = Number.parseInt(u.port, 10);
        break;
      }
    } catch {
      /* try the scheme-prefixed form next */
    }
  }
  if (!host) {
    // Explicit but unparseable REDIS_URL → fail closed.
    return { host: null, port: null, isLoopback: false, parsed: false };
  }
  const isLoopback =
    host === "127.0.0.1" || host === "localhost" || host === "::1";
  return { host, port: Number.isFinite(port) ? port : 6379, isLoopback, parsed: true };
}

function cleanupRedisQueueKeys(queueName, redisUrl) {
  const pattern = `bull:${queueName}:*`;
  const target = parseRedisTarget(redisUrl);

  const runner = resolveRedisCliRunner(redisUrl, target);
  if (!runner) {
    return {
      ok: false,
      error:
        "no usable redis-cli (host redis-cli absent; and for a local Redis no " +
        "single container publishes the configured port — failing closed)",
    };
  }

  const scan = runner.run(["--scan", "--pattern", pattern]);
  if (scan.error || scan.status !== 0) {
    const detail = scan.error?.message || scan.stderr?.trim() || `exit code ${scan.status}`;
    return { ok: false, error: `redis-cli scan failed via ${runner.label} (${detail})` };
  }
  const keys = scan.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
  if (keys.length === 0) {
    return { ok: true, deletedCount: 0 };
  }
  // Chunk the key list so a large queue cannot blow the argv limit (E2BIG)
  // — that would otherwise make prune fail for exactly the stale-key-heavy
  // case it exists to clean. UNLINK (non-blocking) when
  // available; redis-cli treats an unknown command as an error so fall back
  // to DEL on the first chunk if UNLINK is unsupported.
  let deletedCount = 0;
  let verb = "UNLINK";
  for (let i = 0; i < keys.length; i += 200) {
    const chunk = keys.slice(i, i + 200);
    let res = runner.run([verb, ...chunk]);
    if ((res.error || res.status !== 0) && verb === "UNLINK") {
      verb = "DEL";
      res = runner.run([verb, ...chunk]);
    }
    if (res.error || res.status !== 0) {
      const detail = res.error?.message || res.stderr?.trim() || `exit code ${res.status}`;
      return { ok: false, error: `redis-cli ${verb} failed via ${runner.label} (${detail})` };
    }
    const n = parseInt(String(res.stdout).trim(), 10);
    deletedCount += Number.isFinite(n) ? n : chunk.length;
  }
  return { ok: true, deletedCount };
}

// Resolve a redis-cli runner. The runner OWNS the connection target:
//  - host runner passes `-u <redisUrl>` (works for ANY url, incl. remote);
//  - in-container runners run plain `redis-cli` (default localhost:6379
//    INSIDE the matched Redis container) and are ONLY used when the clone's
//    Redis is loopback — a host-loopback URL means something different
//    inside an arbitrary container.
// Container identity is resolved UNAMBIGUOUSLY by the host port the clone's
// REDIS_URL actually targets: the single running container that publishes
// `<port>->6379/tcp` IS, by definition, the Redis it connects to. 0 or >1
// matches → no in-container runner (fail closed; never guess by name and
// risk DEL-ing the wrong project's keys / a false slot release).
function resolveRedisCliRunner(redisUrl, target) {
  // 1. Host redis-cli — authoritative for any URL (local or remote).
  const hostProbe = spawnSync("redis-cli", ["--version"], { encoding: "utf8" });
  if (!hostProbe.error && hostProbe.status === 0) {
    const urlArgs = redisUrl ? ["-u", redisUrl] : [];
    return {
      label: "host redis-cli",
      run: (args) => spawnSync("redis-cli", [...urlArgs, ...args], { encoding: "utf8" }),
    };
  }

  // In-container runners only make sense for a positively-parsed LOCAL
  // (loopback) Redis. A remote / non-loopback / unparseable REDIS_URL must
  // go through host redis-cli; if that's absent we fail closed rather than
  // exec into an unrelated local container.
  if (!target.parsed || !target.isLoopback) {
    return undefined;
  }

  // 2. The single container publishing the clone's Redis port. `docker ps`
  //    Ports look like `0.0.0.0:6379->6379/tcp, [::]:6379->6379/tcp`.
  const psProbe = spawnSync(
    "docker",
    ["ps", "--format", "{{.Names}}\t{{.Ports}}"],
    { encoding: "utf8" },
  );
  if (!psProbe.error && psProbe.status === 0) {
    // Require the published host port to map to Redis' standard INTERNAL
    // port 6379 (`<hostport>->6379/tcp`). Matching `->\d+/tcp` could pick a
    // container that merely publishes the port but whose in-container
    // `redis-cli` localhost:6379 is an unrelated Redis. A non-standard
    // internal port simply won't match
    // → fail closed (slot retained), which is safe.
    const portRe = new RegExp(`(?:^|[^0-9])${target.port}->6379/tcp`);
    const matches = psProbe.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const tab = line.indexOf("\t");
        return tab === -1
          ? { name: line, ports: "" }
          : { name: line.slice(0, tab), ports: line.slice(tab + 1) };
      })
      .filter((c) => portRe.test(c.ports));
    if (matches.length === 1) {
      const container = matches[0].name;
      const execProbe = spawnSync(
        "docker",
        ["exec", "-i", container, "redis-cli", "--version"],
        { encoding: "utf8" },
      );
      if (!execProbe.error && execProbe.status === 0) {
        return {
          label: `docker exec ${container}`,
          run: (args) =>
            spawnSync("docker", ["exec", "-i", container, "redis-cli", ...args], {
              encoding: "utf8",
            }),
        };
      }
    }
    // 0 matches (Redis not in docker / not published) or >1 (ambiguous):
    // fall through → fail closed. Slot is retained; prune is idempotent.
  }

  return undefined;
}

// ===========================================================================
// Clone-on-demand: seed DB + dormant deep-fork clone provisioning.
//
//   cinatra instance clone refresh-seed   — (re)build the `cinatra_seed` template DB
//   cinatra instance clone new          — provision a dormant clone for a worktree
//   cinatra instance clone prune --yes    — destroy a clone's DB + registry slot
//   cinatra instance clone list           — list registered clones
//
// A "clone" is a deep fork: a SEPARATE Postgres database `cinatra_clone_<slug>`
// (vs the light `cinatra instance branch setup`, which is a `cinatra_<slug>` *schema* in
// the shared `postgres` DB). Pure registry/slug/port logic lives in
// `./clone-registry.mjs`; this file owns the DB + filesystem side effects.
// ===========================================================================

// Resolve the source `.env.local` (the main repo's). Mirrors runSetupBranch's
// git-common-dir walk; honours an explicit --source-env override.
function resolveMainEnvPath(fromDir, explicitSourceEnv) {
  if (explicitSourceEnv) {
    const resolved = path.resolve(explicitSourceEnv);
    if (!existsSync(resolved)) {
      throw new Error(`Source .env.local not found at ${resolved}.`);
    }
    return resolved;
  }
  let mainRepoRoot;
  try {
    const commonDir = execFileSync(
      "git",
      ["-C", fromDir, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { encoding: "utf8" },
    )
      .toString()
      .trim();
    if (!commonDir) {
      throw new Error("git rev-parse returned empty common-dir");
    }
    mainRepoRoot = path.dirname(path.resolve(commonDir));
  } catch (error) {
    throw new Error(
      `Could not locate the main repo root via git: ${error.message}. ` +
        `Use --source-env <path> to point at the source .env.local.`,
    );
  }
  const envPath = path.join(mainRepoRoot, ".env.local");
  if (!existsSync(envPath)) {
    throw new Error(
      `Source .env.local not found at ${envPath}. Use --source-env <path> to override.`,
    );
  }
  return envPath;
}

function redactConnString(connectionString) {
  return String(connectionString).replace(/:\/\/([^:@/]+):[^@/]*@/, "://$1:***@");
}

async function runRefreshSeed(argv) {
  const repoRoot = getRepoRoot();
  const sourceEnvPath = resolveMainEnvPath(
    process.cwd(),
    readOptionValue(argv, "--source-env"),
  );
  const { values: sourceEnv } = readEnvFileOrdered(sourceEnvPath);
  const connectionString = sourceEnv.SUPABASE_DB_URL?.trim();
  if (!connectionString) {
    throw new Error(`SUPABASE_DB_URL missing from ${sourceEnvPath}.`);
  }
  const appSchema = sourceEnv.SUPABASE_SCHEMA?.trim() || "cinatra";
  if (appSchema !== "cinatra") {
    throw new Error(
      `cinatra instance clone refresh-seed only supports the default 'cinatra' app schema ` +
        `(found SUPABASE_SCHEMA=${appSchema}).`,
    );
  }

  const adminUrl = adminConnString(connectionString);
  const seedUrl = connStringForDatabase(connectionString, SEED_DB_NAME);
  const env = collectEnvironment(repoRoot);

  // 1. Drop any existing seed DB, then create a fresh empty one.
  let adminClient = await createClient(adminUrl);
  await adminClient.connect();
  try {
    const exists = await adminClient.query(
      `SELECT 1 FROM pg_database WHERE datname = $1`,
      [SEED_DB_NAME],
    );
    if (exists.rows.length > 0) {
      // It may be marked IS_TEMPLATE / ALLOW_CONNECTIONS false from a prior run.
      await adminClient.query(
        `ALTER DATABASE ${quoteIdentifier(SEED_DB_NAME)} WITH IS_TEMPLATE false ALLOW_CONNECTIONS true`,
      );
      await adminClient.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [SEED_DB_NAME],
      );
      await adminClient.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(SEED_DB_NAME)}`);
    }
    await adminClient.query(`CREATE DATABASE ${quoteIdentifier(SEED_DB_NAME)}`);
  } finally {
    await adminClient.end().catch(() => null);
  }

  // 2. Snapshot the live app DB into the seed DB (public + cinatra schemas only,
  //    so branch-worktree `cinatra_<slug>` schemas are excluded). Reuses the
  //    existing runPostgresCommand helper — host pg_dump/psql, or a pinned
  //    postgres:17-alpine docker client with host.docker.internal rewriting.
  const dumpFile = path.join(os.tmpdir(), `cinatra-seed-${Date.now()}-${process.pid}.sql`);
  try {
    runPostgresCommand(
      repoRoot,
      env,
      "pg_dump",
      [
        "--format=plain",
        // --clean --if-exists: a bare plain-format dump emits unconditional
        // `CREATE SCHEMA` statements; the freshly-CREATEd cinatra_seed already
        // carries `public`, and ANY schema collision aborts the ON_ERROR_STOP
        // restore (observed live: `schema "cinatra" already exists`). Emitting
        // `DROP SCHEMA IF EXISTS ...` first makes the restore idempotent — the
        // same flag set the proven `createBackupFile` helper uses.
        "--clean",
        "--if-exists",
        "--no-owner",
        "--no-privileges",
        "--schema=public",
        `--schema=${appSchema}`,
        `--file=${dumpFile}`,
        // Dump the ACTUAL configured app database (connectionString), not the
        // forced-/postgres adminUrl — if SUPABASE_DB_URL ever points at a
        // non-`postgres` database the snapshot must follow it.
        connectionString,
      ],
      "Seed snapshot (pg_dump) failed. Ensure pg_dump is installed or Docker is available.",
      { cwd: repoRoot },
    );
    runPostgresCommand(
      repoRoot,
      env,
      "psql",
      ["-v", "ON_ERROR_STOP=1", "-d", seedUrl, "-f", dumpFile],
      "Seed restore (psql) failed.",
      { cwd: repoRoot },
    );
  } finally {
    try {
      rmSync(dumpFile, { force: true });
    } catch {
      /* best-effort temp cleanup */
    }
  }

  // 3. Scrub operational + volatile-auth tables inside the seed DB.
  const seedClient = await createClient(seedUrl);
  await seedClient.connect();
  const scrubbedOps = [];
  const scrubbedAuth = [];
  let scrubbedMetadata = [];
  try {
    for (const table of SEED_SKIP_TABLES) {
      const present = await seedClient.query(
        `SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2`,
        [appSchema, table],
      );
      if (present.rows.length === 0) continue;
      await seedClient.query(
        `TRUNCATE ${quoteIdentifier(appSchema)}.${quoteIdentifier(table)} RESTART IDENTITY CASCADE`,
      );
      scrubbedOps.push(table);
    }
    // Mixed-case Better Auth identifiers — match exactly via pg_tables.tablename
    // and quote BOTH schema and table so Postgres does not lowercase them.
    for (const table of SEED_AUTH_SCRUB_TABLES) {
      const present = await seedClient.query(
        `SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = $1`,
        [table],
      );
      if (present.rows.length === 0) continue;
      await seedClient.query(
        `TRUNCATE ${quoteIdentifier("public")}.${quoteIdentifier(table)} CASCADE`,
      );
      scrubbedAuth.push(table);
    }

    // 3b. Scrub source-instance metadata rows that are bound to the SOURCE
    //     instance's key (e.g. `instance_identity`) — see SEED_METADATA_SCRUB.
    //     `cinatra.metadata` is NOT in SEED_SKIP_TABLES (operator config carries
    //     forward by design), so this is a NARROW per-key delete, never a broad
    //     `connector_config:*` wipe. Parameterized via the existing seedClient.
    scrubbedMetadata = await scrubSeedMetadata(seedClient);

    // 4. Record seed provenance.
    let gitSha = "unknown";
    try {
      gitSha =
        execFileSync("git", ["-C", repoRoot, "rev-parse", "HEAD"], { encoding: "utf8" })
          .toString()
          .trim() || "unknown";
    } catch {
      /* best effort */
    }
    let sourceDb = "postgres";
    try {
      sourceDb = new URL(connectionString).pathname.slice(1) || "postgres";
    } catch {
      /* keep default */
    }
    const seedInfo = JSON.stringify({
      sourceDb,
      refreshedAt: new Date().toISOString(),
      gitSha,
    });
    await seedClient.query(
      `INSERT INTO ${quoteIdentifier(appSchema)}.metadata (key, value) VALUES ('clone_seed_info', $1) ` +
        `ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [seedInfo],
    );
  } finally {
    await seedClient.end().catch(() => null);
  }

  // 5. Mark the seed as a template and lock out regular connections.
  adminClient = await createClient(adminUrl);
  await adminClient.connect();
  try {
    await adminClient.query(
      `ALTER DATABASE ${quoteIdentifier(SEED_DB_NAME)} WITH IS_TEMPLATE true ALLOW_CONNECTIONS false`,
    );
  } finally {
    await adminClient.end().catch(() => null);
  }

  // 6. Summary.
  console.log(`Seed database refreshed: ${SEED_DB_NAME}`);
  console.log(`  Source:          ${redactConnString(connectionString)}`);
  console.log(`  Scrubbed (ops):  ${scrubbedOps.join(", ") || "(none present)"}`);
  console.log(`  Scrubbed (auth): ${scrubbedAuth.join(", ") || "(none present)"}`);
  console.log(`  Scrubbed (meta): ${scrubbedMetadata.join(", ") || "(none)"}`);
  console.log(`  Marked:          IS_TEMPLATE true, ALLOW_CONNECTIONS false`);
  const reg = readRegistry(defaultRegistryPath());
  const existingCount = reg.registry ? Object.keys(reg.registry.clones).length : 0;
  if (existingCount > 0) {
    console.log("");
    console.log(
      `Note: ${existingCount} existing clone(s) were templated from the PREVIOUS seed ` +
        `and will NOT auto-update. Re-provision them if they need the refreshed data.`,
    );
  }
}

function firstPositionalArg(argv) {
  // Skip subcommand tokens; return the first non-flag token that is also not
  // the value consumed by a recognized --opt. We only need a coarse parse here:
  // the explicit options used by `setup clone` are all "--flag value" pairs.
  const valueFlags = new Set(["--slug", "--worktree-path", "--source-env"]);
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === "setup" || tok === "clone") continue;
    if (tok.startsWith("--")) {
      if (valueFlags.has(tok)) i += 1; // skip its value
      continue;
    }
    return tok;
  }
  return null;
}

// Resolve the main-repo root from any path inside the repo, using the exact
// pattern `runSetupBranch` uses (parent of the git common-dir).
function resolveMainRepoRoot(fromPath) {
  const commonDir = execFileSync(
    "git",
    ["-C", fromPath, "rev-parse", "--path-format=absolute", "--git-common-dir"],
    { encoding: "utf8" },
  )
    .toString()
    .trim();
  if (!commonDir) {
    throw new Error("git rev-parse returned empty common-dir");
  }
  return path.dirname(path.resolve(commonDir));
}

async function runSetupClone(argv) {
  // Heavy-clone ownership: when a slug/name is supplied, this
  // command CREATES the git worktree itself at ../cinatra-ai-<slug> on branch
  // cinatra-ai-<slug> from origin/main, then provisions + auto-installs deps.
  // With NO slug it preserves the legacy behavior: provision an
  // already-existing worktree derived from cwd's branch (no worktree creation).
  const explicitSlugRaw = readOptionValue(argv, "--slug") ?? firstPositionalArg(argv);
  let worktreeJustCreated = false;
  let cliOwnedWorktree = false;
  let targetWorktreePath = null;
  let cliBranchName = null;

  if (explicitSlugRaw != null) {
    const explicitSlug = String(explicitSlugRaw).trim();
    if (!/^[a-z0-9][a-z0-9-]{0,29}$/.test(explicitSlug)) {
      throw new Error(
        `Invalid clone name/slug "${explicitSlug}". ` +
          `Must match /^[a-z0-9][a-z0-9-]{0,29}$/ (lowercase, digits, dashes; max 30 chars).`,
      );
    }
    let mainRepoRoot;
    try {
      mainRepoRoot = resolveMainRepoRoot(process.cwd());
    } catch (error) {
      throw new Error(
        `Could not locate the main repo root via git: ${error.message}. ` +
          `Run 'cinatra instance clone new <name>' from inside the cinatra repo.`,
      );
    }
    const parentDir = path.dirname(mainRepoRoot);
    targetWorktreePath = path.join(parentDir, `cinatra-ai-${explicitSlug}`);
    cliBranchName = `cinatra-ai-${explicitSlug}`;
    cliOwnedWorktree = true;

    // Create the worktree if absent (idempotent).
    let worktreeListed = "";
    try {
      worktreeListed = execFileSync(
        "git",
        ["-C", mainRepoRoot, "worktree", "list", "--porcelain"],
        { encoding: "utf8" },
      ).toString();
    } catch {
      worktreeListed = "";
    }
    const alreadyHasWorktree = worktreeListed
      .split("\n")
      .some((line) => line.startsWith("worktree ") && path.resolve(line.slice("worktree ".length)) === targetWorktreePath);

    if (!alreadyHasWorktree) {
      console.log(`Creating heavy-clone worktree at ${targetWorktreePath} (branch ${cliBranchName}, from origin/main)…`);
      runCommandOrThrow(
        "git",
        ["-C", mainRepoRoot, "fetch", "origin"],
        `git fetch origin failed (needed to base ${cliBranchName} on origin/main).`,
      );
      const addNewBranch = spawnSync(
        "git",
        ["-C", mainRepoRoot, "worktree", "add", targetWorktreePath, "-b", cliBranchName, "origin/main"],
        { stdio: "inherit", env: process.env },
      );
      if (addNewBranch.status !== 0) {
        // Branch likely already exists — retry attaching it without -b.
        runCommandOrThrow(
          "git",
          ["-C", mainRepoRoot, "worktree", "add", targetWorktreePath, cliBranchName],
          `git worktree add failed for ${targetWorktreePath} (branch ${cliBranchName}).`,
        );
      }
      worktreeJustCreated = true;
    } else {
      console.log(`Worktree ${targetWorktreePath} already exists — provisioning idempotently.`);
    }
  }

  const worktreePath = path.resolve(
    targetWorktreePath ??
      readOptionValue(argv, "--worktree-path") ??
      process.cwd(),
  );
  const sourceEnvPath = resolveMainEnvPath(
    worktreePath,
    readOptionValue(argv, "--source-env"),
  );
  if (path.dirname(sourceEnvPath) === worktreePath) {
    throw new Error(
      "Refusing to run setup clone on the main repo root — clones are for branch worktrees.",
    );
  }
  const { order: sourceOrder, values: sourceEnv } = readEnvFileOrdered(sourceEnvPath);
  const connectionString = sourceEnv.SUPABASE_DB_URL?.trim();
  if (!connectionString) {
    throw new Error(`SUPABASE_DB_URL missing from ${sourceEnvPath}.`);
  }
  const appSchema = sourceEnv.SUPABASE_SCHEMA?.trim() || "cinatra";
  if (appSchema !== "cinatra") {
    throw new Error(
      `cinatra instance clone new only supports the default 'cinatra' app schema ` +
        `(found SUPABASE_SCHEMA=${appSchema}).`,
    );
  }

  // Slug — explicit --slug/positional name, else derived from the worktree branch.
  let slug = explicitSlugRaw != null ? String(explicitSlugRaw).trim() : null;
  let branch = null;
  if (!slug) {
    branch = resolveRealBranchName(worktreePath);
    if (!branch) {
      throw new Error(
        `Could not read git branch from ${worktreePath} (detached HEAD?). Use --slug <slug>.`,
      );
    }
    slug = cloneSlugFromBranch(branch);
  }
  if (!/^[a-z0-9][a-z0-9-]{0,29}$/.test(slug)) {
    throw new Error(
      `Derived slug "${slug}" is invalid. Must match /^[a-z0-9][a-z0-9-]{0,29}$/. Use --slug <slug>.`,
    );
  }
  const force = argv.includes("--force");

  // Early .env.local sanity check — runs BEFORE slot allocation so an obviously
  // incompatible worktree env (wired to a light branch env, or a different
  // clone) aborts without leaving a provisioning ghost slot in the registry.
  // The full strict per-key compare still runs after
  // allocation, since the same-slug "stale ports" case needs the allocated slot.
  const earlyEnvPath = path.join(worktreePath, ".env.local");
  if (existsSync(earlyEnvPath) && !force) {
    const existingSlug = readEnvFileOrdered(earlyEnvPath).values.CINATRA_CLONE_SLUG?.trim();
    if (existingSlug !== slug) {
      throw new Error(
        `${earlyEnvPath} exists and is ${
          existingSlug ? `wired to a different clone ("${existingSlug}")` : "not a clone env"
        } — refusing to provision clone "${slug}" over it. Re-run with --force to overwrite, ` +
          `or 'cinatra instance clone prune' the existing clone first.`,
      );
    }
  }

  // Verify the seed DB exists AND is a template.
  const adminUrl = adminConnString(connectionString);
  {
    const adminClient = await createClient(adminUrl);
    await adminClient.connect();
    try {
      const seedRow = await adminClient.query(
        `SELECT datistemplate FROM pg_database WHERE datname = $1`,
        [SEED_DB_NAME],
      );
      if (seedRow.rows.length === 0) {
        throw new Error(
          `Seed database "${SEED_DB_NAME}" does not exist. Run: cinatra instance clone refresh-seed`,
        );
      }
      if (seedRow.rows[0].datistemplate !== true) {
        throw new Error(
          `Database "${SEED_DB_NAME}" exists but is not a template. Run: cinatra instance clone refresh-seed`,
        );
      }
    } finally {
      await adminClient.end().catch(() => null);
    }
  }

  // Allocate the registry slot first (under lock) — the existing-.env.local
  // compat check needs the allocated ports/queue/URLs to compare against.
  const registryPath = defaultRegistryPath();
  const slot = await withRegistryLock(registryPath, async () => {
    const registry = requireUsableRegistry(registryPath);
    const existing = getClone(registry, slug);
    const { registry: next, slot: allocated } = allocateSlot(registry, slug, {
      worktreePath,
    });
    if (!existing) {
      writeRegistry(registryPath, next);
    }
    return allocated;
  });
  const dbName = slot.dbName;

  // Compute the full expected clone-env value set.
  const cloneUrl = connStringForDatabase(connectionString, dbName);
  const baseUrl = `http://localhost:${slot.nextjsPort}`;
  const expected = {
    CINATRA_CLONE_SLUG: slug,
    SUPABASE_DB_URL: cloneUrl,
    SUPABASE_SCHEMA: "cinatra",
    PORT: String(slot.nextjsPort),
    BULLMQ_QUEUE_NAME: `cinatra-clone-${slug}`,
    BETTER_AUTH_URL: baseUrl,
    NEXT_PUBLIC_BETTER_AUTH_URL: baseUrl,
    // LANGGRAPH_CINATRA_BASE_URL is intentionally not written.
  };
  if ("NEXT_PUBLIC_APP_URL" in sourceEnv) expected.NEXT_PUBLIC_APP_URL = baseUrl;
  if ("NEXT_PUBLIC_SITE_URL" in sourceEnv) expected.NEXT_PUBLIC_SITE_URL = baseUrl;

  // Strict compat check against an existing .env.local.
  const outPath = path.join(worktreePath, ".env.local");
  let writeEnv = true;
  if (existsSync(outPath)) {
    const { values: existingEnv } = readEnvFileOrdered(outPath);
    const mismatches = [];
    for (const [key, want] of Object.entries(expected)) {
      const have = existingEnv[key] ?? "";
      if (have !== want) {
        mismatches.push(`  ${key}: have "${have}", want "${want}"`);
      }
    }
    if (mismatches.length === 0) {
      writeEnv = false;
      console.log(`.env.local already matches clone "${slug}" — skipping env write.`);
    } else if (!force) {
      throw new Error(
        `${outPath} exists and does NOT match clone "${slug}":\n` +
          mismatches.join("\n") +
          `\nRe-run with --force to overwrite, or 'cinatra instance clone prune' the existing clone first.`,
      );
    }
  }

  // Create the clone database from the seed template (idempotent).
  {
    const adminClient = await createClient(adminUrl);
    await adminClient.connect();
    try {
      const dbRow = await adminClient.query(
        `SELECT 1 FROM pg_database WHERE datname = $1`,
        [dbName],
      );
      if (dbRow.rows.length === 0) {
        await adminClient.query(
          `CREATE DATABASE ${quoteIdentifier(dbName)} TEMPLATE ${quoteIdentifier(SEED_DB_NAME)}`,
        );
      }
    } finally {
      await adminClient.end().catch(() => null);
    }
  }

  // Write the worktree .env.local (unless an identical one already exists).
  if (writeEnv) {
    const outputEnv = { ...sourceEnv, ...expected };
    writeFileSync(outPath, serializeEnv(outputEnv, sourceOrder), { mode: 0o600 });
  }

  // Clear inherited mcp_server.publicBaseUrl in the clone DB.
  // `cinatra_seed` is built from a scrubbed snapshot of the live app DB, but
  // `cinatra.metadata` is NOT in SEED_SKIP_TABLES (operator settings need to
  // carry forward), so the clone inherits whatever publicBaseUrl main was
  // configured with. A dormant clone with main's tunnel URL would route
  // external MCP traffic at main, not the clone — clear it before the slot
  // becomes "ready". `clone start` will write the clone's own Funnel URL
  // after Tailscale comes up.
  {
    const cloneClient = await createClient(cloneUrl);
    await cloneClient.connect();
    try {
      const current = await readMetadataValue(cloneClient, "cinatra", MCP_SETTINGS_KEY, {});
      const cleared = buildMcpPublicBaseUrlRow(current, null);
      await writeMetadataValue(cloneClient, "cinatra", MCP_SETTINGS_KEY, cleared);

      // Idempotent guard: re-scrub source-instance metadata (e.g.
      // `instance_identity`) in the clone DB. `refresh-seed` already scrubs
      // these from new seeds, but a clone built from an OLD already-built
      // `cinatra_seed` (predating that scrub) would still inherit them — so
      // re-run the same narrow delete here, before the slot flips to "ready",
      // protecting existing seeds without forcing a rebuild.
      await scrubSeedMetadata(cloneClient);
    } finally {
      await cloneClient.end().catch(() => null);
    }
  }

  // Commit: flip the slot to "ready".
  await withRegistryLock(registryPath, async () => {
    const registry = requireUsableRegistry(registryPath);
    if (getClone(registry, slug)) {
      writeRegistry(registryPath, markSlotReady(registry, slug));
    }
  });

  // Auto-install deps for command-managed heavy clones. Only run when the worktree
  // was just created OR node_modules is absent — a re-run on an
  // already-installed clone must NOT pay another slow pnpm pass. The pnpm@11.1.2
  // pin MUST be honored (the lockfile / patches depend on it), which is why
  // Corepack is still the first choice; where Corepack does not exist — Node 25
  // unbundled it (cinatra-cli#207) — the shared resolver keeps the pin by
  // running the pinned pnpm through `npm exec` instead of failing outright.
  let depsAutoInstalled = false;
  let depsInvocation = null;
  if (cliOwnedWorktree) {
    const nodeModulesPath = path.join(worktreePath, "node_modules");
    depsInvocation = resolvePnpmInstallInvocation({ repoRoot: worktreePath });
    if (worktreeJustCreated || !existsSync(nodeModulesPath)) {
      console.log("");
      console.log(`Installing dependencies (${depsInvocation.label}) in ${worktreePath}…`);
      const install = spawnSync(depsInvocation.command, depsInvocation.args, {
        cwd: worktreePath,
        stdio: "inherit",
        env: process.env,
      });
      if (install.status !== 0) {
        console.error("");
        console.error(
          "ERROR: dependency install FAILED, but the deep-fork database, registry " +
            "slot, and git worktree were all provisioned SUCCESSFULLY and are intact.",
        );
        console.error(
          `Re-run the install manually: cd ${worktreePath} && ${depsInvocation.label}`,
        );
        console.error("(Do NOT re-run 'cinatra instance clone new' — that work is already done.)");
        process.exitCode = 1;
        return;
      }
      depsAutoInstalled = true;
    } else {
      console.log(`Dependencies already present at ${nodeModulesPath} — skipping install.`);
    }
  }

  // Sync dev-app clones into THIS clone worktree (loud-
  // but-non-fatal — the clone provisioning above is already complete).
  try {
    await syncDevApps({
      repoRoot: resolveMainRepoRoot(worktreePath),
      targetRoot: worktreePath,
      argv,
    });
  } catch (err) {
    // Loud + non-zero exit (worktree/clone provisioning above stays intact), so
    // a wrong-origin / non-git / clone failure can't masquerade as clean setup.
    console.error(`⚠ Dev app sync FAILED: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
  }

  // Sync the companion extension repos into THIS clone worktree (no-op until
  // `cinatra.devExtensions` is populated). Same loud-but-non-fatal posture.
  let extensionSync;
  let extensionSyncFailed = false;
  try {
    extensionSync = await syncCinatraDevExtensions({
      repoRoot: resolveMainRepoRoot(worktreePath),
      targetRoot: worktreePath,
      argv,
    });
  } catch (err) {
    extensionSyncFailed = true;
    console.error(`⚠ Dev extension sync FAILED: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
  }
  // The deps install above runs BEFORE this sync, so the freshly-cloned
  // extensions would be unlinked — re-link them now (guarded no-op on warm runs).
  const installResult = installAfterExtensionSync(worktreePath, extensionSync);
  // cinatra-cli#41: `corepack pnpm install` only links a workspace member that a
  // dependant declares — the synced devExtension connectors are members but
  // undeclared, so they land on disk yet UNLINKED. The manifest generator emits
  // a literal `import()` per on-disk connector, so an unlinked one makes
  // Turbopack fail to compile (every route 500s). Guarantee the link invariant
  // (verify + non-destructive symlink repair) BEFORE regenerating, and GATE the
  // regen on it: never regenerate against a tree whose connectors aren't linked.
  const linkState = ensureClonedExtensionsLinked(worktreePath);
  // Keep THIS worktree's generated maps matching the extension set the sync
  // just put on its disk (cinatra#109/#110) — same gating as `setup dev`, and
  // the same loud, host-resolved recovery when something blocks it (cinatra#2637).
  const cloneGate = decideManifestRegenGate({
    syncFailed: extensionSyncFailed,
    linkOk: linkState.ok,
    stillMissing: linkState.stillMissing,
    installOk: installResult ? installResult.ok !== false : true,
    installLabel: installResult?.label ?? null,
    resolveInstallLabel: () => resolvePnpmInstallInvocation({ repoRoot: worktreePath }).label,
  });
  regenerateExtensionManifestAfterSync(worktreePath, extensionSync, {
    failed: cloneGate.blocked,
    blockedBy: cloneGate.blockedBy,
    recovery: cloneGate.recovery,
  });

  // Summary.
  console.log(`Clone provisioned (dormant) for worktree ${worktreePath}`);
  if (cliBranchName) console.log(`  Branch:        ${cliBranchName}`);
  else if (branch) console.log(`  Branch:        ${branch}`);
  console.log(`  Slug:          ${slug}`);
  console.log(`  Index:         ${slot.index}`);
  console.log(`  Next.js port:  ${slot.nextjsPort}`);
  console.log(`  WayFlow port:  ${slot.wayflowPort}  (container starts on 'cinatra instance clone start')`);
  console.log(`  Database:      ${dbName}  (from template ${SEED_DB_NAME})`);
  console.log(`  .env.local:    ${outPath}`);
  console.log("");
  if (cliOwnedWorktree && depsAutoInstalled) {
    console.log(`Next: cd ${worktreePath} && pnpm dev`);
  } else if (cliOwnedWorktree) {
    console.log(`Next: cd ${worktreePath} && ${depsInvocation.label} && pnpm dev`);
  } else {
    // Not a CLI-owned worktree, so no install ran and none was resolved above.
    // Keep the familiar bare `pnpm install` wherever pnpm exists; only a host
    // without it is told something different (cinatra-cli#207).
    const manualInstall = commandExists("pnpm", ["--version"])
      ? "pnpm install"
      : resolvePnpmInstallInvocation({ repoRoot: worktreePath }).label;
    console.log(`Next: cd ${worktreePath} && ${manualInstall} && pnpm dev`);
  }
}

// Guarded removal of a command-managed heavy-clone git worktree.
// SAFETY: only removes a path that EXACTLY equals the expected sibling
// `<parentDir>/cinatra-ai-<slug>` AND is listed in `git worktree list`.
// NEVER removes mainRepoRoot or any path outside parentDir; light-branch
// worktree entries are skipped entirely so
// DB/slot/Redis-only behavior is preserved for them.
function pruneCliOwnedWorktree(slug, recordedWorktreePath) {
  if (!recordedWorktreePath) return;
  let mainRepoRoot;
  try {
    mainRepoRoot = resolveMainRepoRoot(process.cwd());
  } catch {
    console.warn(
      `  [skip worktree] Could not locate main repo root — leaving worktree at ` +
        `${recordedWorktreePath} untouched.`,
    );
    return;
  }
  const parentDir = path.dirname(mainRepoRoot);
  const expectedSibling = path.join(parentDir, `cinatra-ai-${slug}`);
  const recorded = path.resolve(recordedWorktreePath);

  if (recorded === path.resolve(mainRepoRoot)) {
    console.warn(`  [skip worktree] Recorded path is the main repo root — refusing to remove.`);
    return;
  }
  if (recorded !== expectedSibling) {
    // Unmanaged worktree — DB/slot/
    // Redis-only behavior; do not touch any worktree (back-compat).
    return;
  }

  let listed = "";
  try {
    listed = execFileSync(
      "git",
      ["-C", mainRepoRoot, "worktree", "list", "--porcelain"],
      { encoding: "utf8" },
    ).toString();
  } catch {
    listed = "";
  }
  const isRegistered = listed
    .split("\n")
    .some((line) => line.startsWith("worktree ") && path.resolve(line.slice("worktree ".length)) === expectedSibling);
  if (!isRegistered) {
    return; // already gone / not a git worktree — nothing to remove
  }

  const remove = spawnSync(
    "git",
    ["-C", mainRepoRoot, "worktree", "remove", expectedSibling],
    { stdio: ["ignore", "inherit", "inherit"], env: process.env },
  );
  if (remove.status !== 0) {
    const forced = spawnSync(
      "git",
      ["-C", mainRepoRoot, "worktree", "remove", "--force", expectedSibling],
      { stdio: ["ignore", "inherit", "inherit"], env: process.env },
    );
    if (forced.status !== 0) {
      console.warn(
        `  [partial] git worktree remove failed for ${expectedSibling}. ` +
          `Remove it manually: git worktree remove --force ${expectedSibling}`,
      );
      return;
    }
  }
  console.log(`  Worktree: ${expectedSibling}  (REMOVED)`);

  // Delete the command-managed branch too — `git worktree remove` leaves it behind.
  // The branch name is deterministic (`cinatra-ai-<slug>`, slug already
  // validated), so the exact-name `-D` is safe; best-effort, never fatal.
  const branchName = `cinatra-ai-${slug}`;
  const delBranch = spawnSync(
    "git",
    ["-C", mainRepoRoot, "branch", "-D", branchName],
    { stdio: ["ignore", "ignore", "ignore"], env: process.env },
  );
  if (delBranch.status === 0) {
    console.log(`  Branch:   ${branchName}  (DELETED)`);
  } else {
    console.warn(
      `  [partial] Could not delete branch ${branchName} ` +
        `(may be checked out elsewhere). Remove it manually: git branch -D ${branchName}`,
    );
  }
}

async function runClonePrune(argv) {
  // --stale bulk-prunes every slot whose worktreePath no longer resolves to
  // a directory. Combine with --dry-run to preview.
  if (argv.includes("--stale")) {
    return runClonePruneStale(argv);
  }

  if (!argv.includes("--yes")) {
    throw new Error("cinatra instance clone prune is destructive. Re-run with --yes to confirm.");
  }
  const worktreePath = path.resolve(
    readOptionValue(argv, "--worktree-path") ?? process.cwd(),
  );

  let slug = readOptionValue(argv, "--slug");
  let branch = null;
  if (!slug) {
    // Accept a positional <slug> as a convenience form. Use the shared helper
    // so `cinatra instance clone prune --worktree-path /tmp/wt --yes` doesn't read
    // `/tmp/wt` as the slug.
    slug = findPositionalSlug(argv);
  }
  if (!slug) {
    branch = resolveRealBranchName(worktreePath);
    if (!branch) {
      throw new Error(
        `Could not read git branch from ${worktreePath} (detached HEAD?). Use --slug <slug>.`,
      );
    }
    slug = cloneSlugFromBranch(branch);
  }
  if (!/^[a-z0-9][a-z0-9-]{0,29}$/.test(slug)) {
    throw new Error(
      `Derived slug "${slug}" is invalid. Must match /^[a-z0-9][a-z0-9-]{0,29}$/. Use --slug <slug>.`,
    );
  }

  // Validate the registry BEFORE any destructive work — a malformed registry
  // must never let a DROP through.
  const registryPath = defaultRegistryPath();
  const registry = requireUsableRegistry(registryPath);

  // Derive the database name deterministically — NEVER trust a stored dbName for
  // the destructive path. Cross-check the registry entry as a corruption signal.
  const dbName = cloneDbName(slug);
  const slot = getClone(registry, slug);
  if (slot && slot.dbName !== dbName) {
    throw new Error(
      `Registry entry for "${slug}" records dbName "${slot.dbName}" but the slug derives ` +
        `"${dbName}" — registry is inconsistent. Repair ${registryPath} before pruning.`,
    );
  }
  if (!slot) {
    console.warn(
      `[clone prune] No registry entry for "${slug}" — proceeding on the derived name ${dbName}.`,
    );
  }

  // Hard guard — fail closed on anything that is not a clone database.
  if (isProtectedDbName(dbName)) {
    throw new Error(
      `Refusing to drop "${dbName}" — not a clone database. This is a safety guard.`,
    );
  }

  // clone-runtime teardown BEFORE the destructive DB drop.
  //
  // Lifecycle invariants enforced here:
  //   - runtime LOCK held = another `clone start` / `clone stop` is in flight;
  //     always refuse, no --force-stop bypass. Bypassing would race a partial
  //     bring-up.
  //   - clone RUNNING (pid alive + cwd-matched) = a started clone; refuse
  //     unless --force-stop, which then invokes the full `runCloneStop` to
  //     gracefully SIGTERM → SIGKILL → wait. Only after stop succeeds do we
  //     proceed with rm + DROP DB.
  //
  // Order: refuse-if-lock → refuse-if-running (or --force-stop → stop first) →
  // docker compose down → rm -rf ~/.cinatra/clones/<slug>/ → DROP DATABASE →
  // Redis → release slot. Slot retained on any failure after compose-down
  // (the retain-on-failure contract is preserved).
  const slotIndex = slot?.index ?? null;
  const forceStop = argv.includes("--force-stop");

  // Hold the per-clone runtime lock across the ENTIRE destructive sequence
  // (stop → compose down → rm runtime dir → DROP DATABASE). The lock must stay
  // held between stop and the drop so a concurrent `clone start` cannot acquire
  // it and boot a clone while DB/runtime-dir prune is deleting it.
  // `acquireRuntimeLock` fail-fast-throws if another start/stop holds it.
  acquireRuntimeLock(slug);
  // Declared OUT here so the post-finally runtime-dir cleanup can see it:
  // the dir must only be removed once the registry slot was ACTUALLY
  // released. On a retained slot (Redis cleanup failed) a concurrent
  // `clone start` can still resolve the slot — deleting the dir would nuke
  // its fresh lock.
  let slotReleased = false;
  try {
  if (slotIndex !== null) {
    // Detect a running clone: pid file exists, process alive, cwd matches
    // the worktree path stored in the registry slot.
    const pidPath = clonePidPath(slug);
    let isCloneRunning = false;
    if (existsSync(pidPath)) {
      const pid = readPidFromFile(pidPath);
      if (pid != null && isPidAlive(pid)) {
        const match = processCommandLineMatches(pid, {
          cwdMustEqual: slot?.worktreePath ?? null,
        });
        // Fail CLOSED on a live recorded pid we could not VERIFY (ps/lsof/
        // proc lookup failed) — only a POSITIVE mismatch (different command
        // / different cwd) is safe to treat as a stale/reused pid and let
        // the DROP proceed. This is symmetric to the slot-less fail-open.
        if (match.ours || match.indeterminate) isCloneRunning = true;
      }
    }
    if (isCloneRunning && !forceStop) {
      throw new Error(
        `Clone "${slug}" is running. Run 'cinatra instance clone stop --slug ${slug}' first, or re-run prune with --force-stop.`,
      );
    }
    if (isCloneRunning && forceStop) {
      console.log(`  --force-stop: stopping the clone before prune...`);
      // Call the lock-free stop core directly — prune already holds the
      // runtime lock, so runCloneStop (which re-acquires) would EEXIST.
      // stopCloneRuntime uses slot.worktreePath internally, so a prune run
      // from the main worktree never clears main's mcp_server.publicBaseUrl.
      const stopResult = await stopCloneRuntime(slug, slot);
      if (!stopResult.stopped) {
        // Could NOT prove the clone stopped (unverifiable pid, or it
        // survived SIGKILL). Refuse the destructive DROP rather than yank
        // the DB out from under a possibly-live clone.
        throw new Error(
          `Clone "${slug}": --force-stop could not prove the clone is stopped ` +
            `(${stopResult.reason}). Refusing to DROP the database. Stop the ` +
            `process manually, then re-run 'cinatra instance clone prune --slug ${slug} --yes'.`,
        );
      }
    }

    const projectName = cloneComposeProjectName(slug, slotIndex);
    const cloneComposeYml = cloneComposePath(slug);

    // Stop + remove docker compose stack (best-effort — even after
    // runCloneStop the stack may have an orphaned container if compose
    // diverged from pid state).
    if (existsSync(cloneComposeYml) && isComposeAvailable()) {
      const downResult = spawnSync(
        "docker",
        ["compose", "-p", projectName, "-f", cloneComposeYml, "down"],
        { stdio: ["ignore", "inherit", "inherit"] },
      );
      if (downResult.status !== 0) {
        console.warn(`  [partial] docker compose down exited ${downResult.status} — continuing.`);
      }
    }

    // NOTE: the per-clone runtime dir is deliberately NOT removed here.
    // `acquireRuntimeLock` placed `clone.lock` INSIDE that dir; deleting it
    // now (before DROP DATABASE / Redis / slot-release) would physically
    // drop our own lock mid-sequence, letting a concurrent `clone start`
    // re-acquire and race the DB drop. The dir is cleaned up at the very
    // end, AFTER the lock is released and the registry slot is gone.
  } else {
    // Slot-less prune (registry entry absent/corrupt/already removed). The
    // running-clone check above is skipped because there is no
    // slot.worktreePath to cwd-match — but `~/.cinatra/clones/<slug>/
    // nextjs.pid` may still point at a LIVE clone. The runtime lock does
    // NOT prove the clone is stopped (a started clone does not hold it
    // after `clone start` returns), so dropping the DB here would yank it
    // out from under a running process.
    //
    // Hard refuse — NO --force-stop bypass. Without slot.worktreePath we
    // cannot cwd-disambiguate, so a `nextjs.pid` reused by an unrelated
    // `pnpm dev`/`next dev` would satisfy the command-shape check; force-
    // killing it would signal the wrong process group.
    // The operator must repair the registry or stop the process so a
    // normal slot-backed (cwd-verified) prune can run.
    const pidPath = clonePidPath(slug);
    if (existsSync(pidPath)) {
      const pid = readPidFromFile(pidPath);
      // Refuse if the recorded pid is alive AT ALL. We deliberately do NOT
      // gate on processCommandLineMatches here: it can return
      // ours:false for a transient `ps` failure / permission error on a
      // genuinely-live clone; clearing the pid file and dropping the DB then
      // yanks it from under a running clone. A live
      // recorded pid + slot-less destructive prune = always fail closed;
      // only a DEAD pid file is safe to clear and proceed.
      if (pid != null && isPidAlive(pid)) {
        throw new Error(
          `Clone "${slug}" has no registry slot but the recorded process ` +
            `(pid ${pid} at ${pidPath}) is still alive. Refusing to DROP the ` +
            `database — without a registry slot the process cannot be ` +
            `cwd-verified, so it is unsafe to signal or to assume it is ` +
            `unrelated. Stop pid ${pid} yourself (or repair ` +
            `${defaultRegistryPath()}), then re-run prune.`,
        );
      }
      // Dead pid file → safe to clear before the destructive drop.
      try { rmSync(pidPath, { force: true }); } catch { /* best-effort */ }
    }
  }

  // Resolve a connection string: worktree .env.local first, then main repo's.
  let connectionString;
  const worktreeEnvPath = path.join(worktreePath, ".env.local");
  if (existsSync(worktreeEnvPath)) {
    connectionString = readEnvFileOrdered(worktreeEnvPath).values.SUPABASE_DB_URL?.trim();
  }
  if (!connectionString) {
    try {
      const mainEnvPath = resolveMainEnvPath(worktreePath, null);
      connectionString = readEnvFileOrdered(mainEnvPath).values.SUPABASE_DB_URL?.trim();
    } catch {
      /* fall through to the error below */
    }
  }
  if (!connectionString) {
    throw new Error(
      `SUPABASE_DB_URL not found in ${worktreeEnvPath} or the main repo .env.local. ` +
        `Cannot drop the clone database.`,
    );
  }
  const adminUrl = adminConnString(connectionString);

  // Drop the clone database from the maintenance DB.
  const adminClient = await createClient(adminUrl);
  await adminClient.connect();
  try {
    await adminClient.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [dbName],
    );
    await adminClient.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(dbName)} WITH (FORCE)`);
  } finally {
    await adminClient.end().catch(() => null);
  }

  // Redis queue cleanup (BullMQ does not clean its own keys).
  const queueName = `cinatra-clone-${slug}`;
  const redisUrl = readRedisUrl(worktreePath);
  const redisResult = cleanupRedisQueueKeys(queueName, redisUrl);
  let queueSummary;
  if (redisResult.ok) {
    queueSummary =
      redisResult.deletedCount === 0
        ? "no keys present"
        : `${redisResult.deletedCount} key(s) removed`;
  } else {
    queueSummary = `manual cleanup needed — ${redisResult.error}`;
  }

  // Release the registry slot ONLY when every cleanup step succeeded. If Redis
  // cleanup failed, keep the slot so the slug + queue name stay reserved — the
  // clone DB is already dropped, so re-running 'cinatra instance clone prune' is a safe,
  // idempotent way to retry the Redis cleanup and then release the slot
  // idempotent way to retry the Redis cleanup and then release the slot.
  if (redisResult.ok) {
    await withRegistryLock(registryPath, async () => {
      const current = requireUsableRegistry(registryPath);
      const { registry: next, removed } = releaseSlot(current, slug);
      if (removed) {
        writeRegistry(registryPath, next);
      }
    });
    slotReleased = true;
  }

  console.log(`Clone pruned: ${slug}`);
  if (branch) console.log(`  Branch:   ${branch}`);
  console.log(`  Database: ${dbName}  (DROPPED)`);
  console.log(`  Queue:    ${queueName}  (${queueSummary})`);
  console.log(
    `  Registry: ${slotReleased ? "slot released" : "slot RETAINED (Redis cleanup failed — see below)"}`,
  );
  if (!redisResult.ok) {
    console.log("");
    console.log(
      "Redis cleanup failed — the registry slot was retained. Clear the keys, then re-run " +
        `'cinatra instance clone prune --slug ${slug} --yes' to release the slot. Manual key cleanup:`,
    );
    console.log(`  redis-cli --scan --pattern 'bull:${queueName}:*' | xargs redis-cli del`);
  }

  // Remove the command-managed heavy-clone worktree (guarded). Only runs when the
  // slot was actually released (full cleanup succeeded) so a
  // retained-slot retry path is unaffected. Uses the slot's recorded
  // worktreePath; the helper itself enforces the sibling/path-equality and
  // legacy-skip guards.
  if (slotReleased) {
    pruneCliOwnedWorktree(slug, slot?.worktreePath ?? null);
  }
  } finally {
    releaseRuntimeLock(slug);
  }

  // Runtime-dir cleanup runs LAST: the lock has been released and (on
  // success) the registry slot is gone, so a concurrent `clone start` can
  // no longer resolve this clone and there is no DB left to race. Removing
  // the dir is disposable cleanup — warn (don't throw) if it fails; a
  // leftover dir is harmless and `clone prune --stale` / manual rm reclaim
  // it.
  // Remove the runtime dir when it is provably safe:
  //   - slot released (the registry no longer resolves this clone), OR
  //   - there was no registry slot at all (slotIndex === null) — a derived
  //     prune; `clone start` would fail "no clone registered", so nothing
  //     can re-resolve it. This also cleans the dir that the unconditional
  //     `acquireRuntimeLock(slug)` created for a slot-less prune.
  // It is NOT removed when the slot was RETAINED (Redis cleanup failed):
  // a concurrent `clone start --slug X` can still resolve that slot and
  // recreate the runtime dir + lock, which removing here would nuke. A
  // retained slot's dir is reclaimed on the idempotent prune re-run that
  // finally releases it.
  if (slotReleased || slotIndex === null) {
    const runtimeDir = cloneRuntimeDir(slug);
    if (existsSync(runtimeDir)) {
      try {
        rmSync(runtimeDir, { recursive: true, force: true });
      } catch (err) {
        console.warn(
          `  [partial] Could not remove runtime dir ${runtimeDir}: ${err?.message ?? err}. ` +
            `The clone DB is already dropped; remove the dir manually.`,
        );
      }
    }
  }
}

function runCloneList() {
  const registryPath = defaultRegistryPath();
  const result = readRegistry(registryPath);
  if (result.status === "malformed") {
    console.error(`Clone registry at ${registryPath} is malformed — cannot list.`);
    console.error("Inspect/repair it by hand, then retry.");
    process.exitCode = 1;
    return;
  }
  const clones = listClones(result.registry);
  if (clones.length === 0) {
    console.log(
      `No clones registered (${
        result.status === "missing" ? "registry not created yet" : "registry empty"
      }).`,
    );
    return;
  }
  console.log(`Registered clones — ${registryPath}`);
  console.log("");
  for (const clone of clones) {
    // Show STALE when the worktreePath no longer resolves to a directory.
    const stale = isWorktreePathStale(clone) ? "  [STALE]" : "";
    console.log(`  ${clone.slug}  [${clone.state}]${stale}`);
    console.log(
      `    index=${clone.index}  next.js=${clone.nextjsPort}  wayflow=${clone.wayflowPort}`,
    );
    console.log(`    database=${clone.dbName}`);
    console.log(`    worktree=${clone.worktreePath}`);
    console.log(`    created=${clone.createdAt}`);
  }
}

// ---------------------------------------------------------------------------
// Clone start/stop/status lifecycle.
//
//   cinatra instance clone start [--slug <s>] [--worktree-path <p>] [--rebuild-wayflow]
//                       [--tailscale-host-network]
//   cinatra instance clone stop  [--slug <s>] [--worktree-path <p>]
//   cinatra instance clone status [--slug <s>] [--worktree-path <p>]
//
// `start` brings up host-native Next.js on port 31NN + a per-clone WayFlow
// container on 32NN. A Tailscale Funnel sidecar is layered on top when
// `TS_AUTHKEY` is set in the operator's env; the start path runs
// **local-only** when it is unset.
//
// Lifecycle invariants enforced here:
//   - registry slot must be state=ready (`cinatra instance clone new` succeeded)
//   - clone DB must exist (`pg_ping` succeeds against `cinatra_clone_<slug>`)
//   - per-band port guard (3100-3119, 3200-3219) catches corrupt rows
//   - per-clone runtime-state at `~/.cinatra/clones/<slug>/`:
//       nextjs.pid     — pgid of the spawned `pnpm dev` for SIGTERM/SIGKILL
//       nextjs.log     — truncated on each start
//       compose.yml    — rendered from docker/wayflow/compose.clone.template.yml
//       clone.lock     — file lock held only during start orchestration
//       tailscale-state/    — bind-mount for Tailscale state
//       tailscale-serve.json — Funnel TS_SERVE_CONFIG
// ---------------------------------------------------------------------------

function resolveCloneSlug(argv, worktreePath) {
  const flagSlug = readOptionValue(argv,"--slug");
  if (flagSlug) return flagSlug;
  const positional = findPositionalSlug(argv);
  if (positional) return positional;
  const branch = resolveRealBranchName(worktreePath);
  return cloneSlugFromBranch(branch);
}

function loadReadyCloneSlot(slug) {
  const registryPath = defaultRegistryPath();
  const registry = requireUsableRegistry(registryPath);
  const slot = getClone(registry, slug);
  if (!slot) {
    throw new Error(
      `No clone registered for slug "${slug}". Run 'cinatra instance clone new' from the worktree first.`,
    );
  }
  if (slot.state !== "ready") {
    throw new Error(
      `Clone "${slug}" is in state "${slot.state}", not ready. Re-run 'cinatra instance clone new' to repair.`,
    );
  }
  return { slot, registryPath };
}

async function pingCloneDb(connString) {
  const client = await createClient(connString);
  try {
    await Promise.race([
      client.connect(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("connect timeout")), 3000)),
    ]);
    await client.query("SELECT 1");
    return true;
  } finally {
    await client.end().catch(() => null);
  }
}

function isComposeAvailable() {
  try {
    const out = spawnSync("docker", ["compose", "version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      // Bounded (cinatra#260 Step 3): this metadata probe is now on the
      // `cinatra instance setup dev` auto-bring-up path — a hung docker CLI must not
      // block setup. On timeout spawnSync returns non-zero/`error` → treated as
      // "not available" by the `status === 0` check.
      timeout: DOCKER_CLI_PROBE_TIMEOUT_MS,
    });
    return out.status === 0;
  } catch {
    return false;
  }
}

// Fail-closed port-in-use precheck. ECONNREFUSED → port free. Anything else
// (timeout, transient
// network errors) → treat as "possibly bound" so we don't proceed past an
// ambiguous signal and trash a port we cannot prove is free.
async function isHostPortBound(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    let resolved = false;
    const done = (bound) => {
      if (!resolved) {
        resolved = true;
        try { socket.destroy(); } catch { /* best-effort */ }
        resolve(bound);
      }
    };
    socket.once("connect", () => done(true));
    socket.once("error", (err) => {
      // ECONNREFUSED is the only signal that proves "free".
      done(err?.code !== "ECONNREFUSED");
    });
    setTimeout(() => done(true), 1_500); // fail-closed on timeout
  });
}

// Check whether a compose project has any running service before declaring
// "already running" on idempotent re-entry.
function isComposeProjectUp(projectName) {
  const result = spawnSync(
    "docker",
    ["compose", "-p", projectName, "ps", "--status=running", "--format", "{{.Name}}"],
    // Bounded (cinatra#260 Step 3): now on the setup auto-bring-up path. On
    // timeout, non-zero/`error` status → treated as "not up".
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: DOCKER_CLI_PROBE_TIMEOUT_MS },
  );
  if (result.error || result.status !== 0) return false;
  const lines = (result.stdout ?? "").trim().split("\n").filter((l) => l.length > 0);
  return lines.length > 0;
}

// Per-clone CINATRA_BRIDGE_TOKEN. Generate once per clone, persist to clone
// DB metadata (`cinatra.metadata['bridge_token']`),
// and propagate to both the host-native Next.js (via .env.local) and the
// per-clone WayFlow container (via compose env).
async function ensureCloneBridgeToken(cloneConnString) {
  const client = await createClient(cloneConnString);
  await client.connect();
  try {
    const current = await readMetadataValue(client, "cinatra", "bridge_token", {});
    if (typeof current?.token === "string" && current.token.length >= 32) {
      return current.token;
    }
    const token = randomBytes(32).toString("base64url");
    await writeMetadataValue(client, "cinatra", "bridge_token", {
      token,
      createdAt: new Date().toISOString(),
    });
    return token;
  } finally {
    await client.end().catch(() => null);
  }
}

function ensureWayflowImage({
  forceRebuild = false,
  repoRoot,
  readRevision = readCheckoutHeadSha,
  rebuildFlag = "--rebuild-wayflow",
  spawnFn = spawnSync,
  log = console.log,
} = {}) {
  // Stable local tag, build-on-first-start, and --rebuild-wayflow escape
  // hatch. The shared docker-compose.yml currently builds the WayFlow image
  // into an auto-named tag on every `up`; we tag it as `cinatra-wayflow:local`
  // here so the per-clone compose can reference it without rebuilding.
  const inspect = spawnFn(
    "docker",
    ["image", "inspect", "cinatra-wayflow:local"],
    // Bounded (cinatra#260 Step 3): now on the setup auto-bring-up path. On
    // timeout, non-zero/`error` → falls through to the (bounded) build.
    { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: DOCKER_CLI_PROBE_TIMEOUT_MS },
  );
  if (inspect.status === 0 && !forceRebuild) return;
  log(
    forceRebuild
      ? "Rebuilding cinatra-wayflow:local image from this checkout..."
      : "Building cinatra-wayflow:local image (one-time per host)...",
  );
  // WHICH COMMIT THIS IMAGE CARRIES (cinatra-cli#279). The tag is stable, so a
  // running container says nothing about the checkout it was built from — the
  // standard OCI revision label does, and a caller can read it back off the
  // image. Read only now, because only a build can record it; outside a
  // checkout there is no commit to name and the label is simply absent.
  const sha = readRevision(repoRoot);
  const build = spawnFn(
    "docker",
    [
      "build", "-t", "cinatra-wayflow:local",
      ...imageRevisionLabelArgs(sha),
      path.join(repoRoot, "docker", "wayflow"),
    ],
    // Finite safety bound (cinatra#260 Step 3): a HUNG docker build must not
    // block forever — the dev-tunnel auto-bring-up from `cinatra instance setup dev`
    // calls this path, and setup must never hang. Generous (10m) so a normal
    // cold build is unaffected; on timeout spawnSync kills the child and
    // returns a non-zero/`error` result → the throw below surfaces it.
    { stdio: ["ignore", "inherit", "inherit"], timeout: WAYFLOW_BUILD_TIMEOUT_MS },
  );
  if (build.error || build.status !== 0) {
    throw new Error(
      "docker build of cinatra-wayflow:local failed" +
        (build.error?.code === "ETIMEDOUT" ? " (timed out)" : "") +
        `. Re-run with ${rebuildFlag} once the underlying error is fixed.`,
    );
  }
}

/**
 * The substitution ALONE, template text in and document text out. Split from
 * the writer (cinatra-cli#260) so a caller can ask "is the document already on
 * disk the one I would write now?" without writing anything — which is what
 * makes the per-instance runtime verb's idempotence answerable rather than
 * assumed.
 */
function renderComposeTemplateText(template, vars) {
  let rendered = String(template);
  for (const [name, value] of Object.entries(vars)) {
    const str = String(value);
    // Values are raw-substituted into double-quoted YAML scalars. Reject the
    // few characters that could break out of the scalar / inject YAML rather
    // than pulling in a serializer. The only free-form value is the worktree
    // path; `"`, newline or CR in it is pathological and never legitimate.
    if (/["\n\r]/.test(str)) {
      throw new Error(
        `Refusing to render clone compose template: value for "${name}" contains an unsafe character (quote/newline). Value: ${JSON.stringify(str)}`,
      );
    }
    rendered = rendered.split(`@@${name}@@`).join(str);
  }
  return rendered;
}

function renderCloneComposeTemplate({ templatePath, outPath, vars, transform = null }) {
  // TS_AUTHKEY is rendered as the LITERAL string `${TS_AUTHKEY}` so docker
  // compose substitutes from the spawned-process env at exec time. The raw
  // secret never lands on disk.
  const rendered = renderComposeTemplateText(readFileSync(templatePath, "utf8"), vars);
  // A caller that has something to say about the rendered document says it
  // HERE, so the text that is written is the same text a caller can compute and
  // compare against without writing anything (cinatra-cli#279).
  const document = transform ? transform(rendered) : rendered;
  ensureDirOf(outPath);
  writeFileSync(outPath, document, { mode: 0o600 });
}

function ensureDirOf(filePath) {
  const dir = path.dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
}

async function probeHttp(url, { timeoutMs = 30_000, intervalMs = 500 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 2_000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(t);
      if (res.ok) return { ok: true, status: res.status };
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err?.message ?? String(err);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return { ok: false, error: lastError ?? "timeout" };
}

function findRepoRootFromWorktree(worktreePath) {
  try {
    const out = execFileSync(
      "git",
      ["-C", worktreePath, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { encoding: "utf8" },
    ).trim();
    return path.dirname(out);
  } catch {
    return process.cwd();
  }
}

// ---------------------------------------------------------------------------
// Lazy loaders for the tailscale connector's CLI modules (cinatra#151
// Stage 5c — manifest-discovered): the connector DECLARES its modules under
// `cinatra.devCliModules` and the CLI resolves them by KEY through
// dev-cli-modules.mjs, naming no extension package or path. The
// extension-empty lazy bootstrap is preserved: each loader resolves on
// demand, and a missing declarer throws with `.code = ERR_MODULE_NOT_FOUND`
// — the same failure class as the retired literal import — so every caller's
// graceful-degradation guard keeps working.
// ---------------------------------------------------------------------------
// Resolve the extensions tree from the operator's CHECKOUT, not relative to the
// published CLI's own location: dev-cli-modules.mjs's default REPO_ROOT is a
// monorepo-layout assumption (`packages/cli/src` → 3-up) that no longer holds
// for the extracted standalone CLI. All callers below are post-config dev paths
// where `getRepoRoot()` resolves the checkout; an extension-empty checkout still
// throws ERR_MODULE_NOT_FOUND, preserving each caller's graceful degradation.
function loadTailscaleApiModule() {
  return loadDevCliModule("tailscale-api", getRepoRoot());
}
function loadTailscaleHostnameModule() {
  return loadDevCliModule("tailscale-hostname", getRepoRoot());
}

// ---------------------------------------------------------------------------
// Auto-declare the reserved main tunnel identity for a canonical install.
//
// The I/O half of `src/dev-main-declaration.mjs` (which owns the decision and
// documents every gate). It runs inside `runSetup("dev")`, so BOTH entry points
// the operator can reach — `cinatra install` (which hands setup off to the
// target checkout's own binary) and `cinatra instance setup dev` — get it from
// one place.
//
// The endpoint fingerprint comes from the connector's `parseDatabaseEndpoint`,
// loaded out of the extensions tree, so the declared value is produced by the
// SAME parser the classifier compares it against. Re-implementing that shape
// here would be a silent drift surface between two repos.
//
// SOFT by contract, exactly like the public-MCP self-establish step beside it:
// an absent declarer, an unreadable env file or a failed write become one
// warning line and setup continues. A missing auto-declaration costs an
// auto-derived Funnel URL; it never costs an install.
//
// @returns {Promise<{ declared: boolean, code: string, value: string | null }>}
async function ensureDevMainDeclaration({ repoRoot, env, dbUrl, schemaName, deps = {} }) {
  const envPath = path.join(repoRoot, ".env.local");
  const result = (code, value = null) => ({ declared: value !== null, code, value });

  // Non-pure boundaries, injectable for hermetic tests.
  const loadHostnameModule = deps.loadTailscaleHostnameModule ?? loadTailscaleHostnameModule;
  const readBody = deps.readEnvBody ?? ((p) => readFileSync(p, "utf8"));
  const writeBody = deps.writeEnvBody ?? ((p, body) => writeFileSync(p, body, { mode: 0o600 }));
  const log = deps.log ?? console.log;

  // Answer the two cheapest gates BEFORE touching the extensions tree, so an
  // already-declared or non-development instance reports the REAL reason it was
  // skipped instead of whatever the declarer lookup happens to say.
  if (String(env?.[DEV_MAIN_DECLARATION_VAR] ?? "").trim() !== "") {
    return result("already-declared");
  }
  if (readConfiguredRuntimeMode(env) !== "development") {
    return result("not-development");
  }

  let parseDatabaseEndpoint = null;
  try {
    const helperModule = await loadHostnameModule();
    parseDatabaseEndpoint = helperModule?.parseDatabaseEndpoint ?? null;
  } catch (err) {
    // An extension-empty checkout is a legitimate state, not a defect — the
    // same graceful degradation every other reader of this declarer applies.
    if (err?.cinatraDevCliDeclarerMissing !== true) throw err;
    return result("declarer-unresolvable");
  }
  if (typeof parseDatabaseEndpoint !== "function") {
    return result("declarer-outdated");
  }

  const plan = planDevMainDeclaration({
    runtimeMode: readConfiguredRuntimeMode(env),
    endpoint: parseDatabaseEndpoint(dbUrl),
    schema: schemaName,
    existingDeclaration: env?.[DEV_MAIN_DECLARATION_VAR],
  });
  if (!plan.declare) return result(plan.code);

  if (!existsSync(envPath)) return result("no-env-file");
  const body = readBody(envPath);
  writeBody(envPath, applyEnvUpsertsToBody(body, [{ key: plan.key, value: plan.value }]));

  // Make the declaration visible to the REST of this same run. The public-MCP
  // self-establish step below reads it off `env`, so without this the first
  // install would still finish with no auto-derived URL and the operator would
  // have to run setup twice for a value this run already computed.
  if (env && typeof env === "object") env[plan.key] = plan.value;

  log(
    `  Declared this instance as the dev main tunnel identity ` +
      `(${plan.key}=${plan.value} in .env.local), so its Funnel URL can be ` +
      `derived automatically.`,
  );
  return result(plan.code, plan.value);
}

// ---------------------------------------------------------------------------
// cinatra#260 Step 3 — self-establishing + self-healing public MCP URL.
//
// `runSetup("dev")` calls `ensureDevPublicMcpUrl` AFTER the OAuth/JWKS steps.
// The write path (token mint → public URL → provider reaches /api/mcp → CMS
// write) silently rots when the stored `publicBaseUrl` points at a node that
// is no longer registered (a torn-down or never-established dev-main Funnel).
// This step makes the URL VERIFY-BEFORE-REUSE and SELF-HEAL.
//
// HARD GATES (all must hold, else the helper SKIPS without side effect):
//   - dev mode only (caller passes mode === "dev"),
//   - NO operator/env override (`MCP_PUBLIC_BASE_URL` / `APP_PUBLIC_URL`, or a
//     stored `publicBaseUrlSource === "manual"`) — we never clobber a URL the
//     operator manages by hand,
//   - the runtime config + DB connection are dev-shaped.
//
// OWNERSHIP / LIVENESS — codex must-fix: a fresh node's Funnel URL is written
// OPTIMISTICALLY before DNS/cert propagation, so a just-provisioned URL that
// NXDOMAINs is NOT dead. We therefore validate by SOURCE/OWNERSHIP (does the
// node's live registered `Self.DNSName` match `deriveDevTailscaleHostname`?),
// reusing `waitForTailscaleFunnelUrl` + `verifyRegisteredHostnameMatchesPrediction`
// — NEVER a reachability/HTTP probe. No poller: ONE bounded read at setup.
//
// OWNER DECISION — AUTO-BRING-UP: when the URL is missing/unowned and the
// dev-main sidecar is DOWN, setup brings the Funnel up via `runDevTunnel("start")`
// (bounded by its existing 60s `waitForTailscaleFunnelUrl` cap). Strictly
// conditional + soft-fail: any failure → a LOUD actionable warning, NEVER an
// aborted setup. Setup stays usable for developers who don't need the public
// URL (they get a warning, not a hang/failure).
//
// Returns a status object (never throws past this boundary) for the runSetup
// summary. SECRET BOUNDARY: statuses/booleans/hostnames only — never a token.
//
// @param {object} args
// @param {string} args.dbUrl  resolved SUPABASE_DB_URL
// @param {string} args.schemaName  resolved SUPABASE_SCHEMA (codex must-fix:
//   the write uses THIS, never a hardcoded "cinatra")
// @param {Record<string,string>} args.env  collectEnvironment(repoRoot)
// @param {{ url: string | null }} args.operatorUrl  the operator/env override
//   resolved by runSetup (null when none / localhost-only)
// @param {object} [args.deps]  test seams for the non-pure boundaries (Docker /
//   Tailscale / tunnel bring-up / DB). DEFAULTS wire to the real module
//   functions so production behavior is identical; the vitest suite overrides
//   them to drive every branch hermetically (no Docker, no live DB).
// @returns {Promise<{ status: string, owned: boolean, broughtUp: boolean,
//   publicBaseUrl: string | null, fixHint: string | null }>}
async function ensureDevPublicMcpUrl({ dbUrl, schemaName, env, operatorUrl, repoRoot, deps = {} }) {
  const resolvedSchema = schemaName?.trim() || "cinatra";
  // cinatra#1919 — resolve the checkout root ONCE so the hostname prediction's
  // `tailscale-hostname` dev-CLI module is discovered from the operator's
  // extensions tree (not the loader's monorepo-relative default, which is wrong
  // for the published/extracted CLI). Callers pass it; default defensively.
  const resolvedRepoRoot = repoRoot ?? getRepoRoot();

  // Non-pure boundaries, injectable for hermetic tests. Each defaults to the
  // real implementation — production callers pass no `deps`.
  const composePathExists = deps.composePathExists ?? ((p) => existsSync(p));
  const composeAvailable = deps.composeAvailable ?? (() => isComposeAvailable());
  const composeProjectUp = deps.composeProjectUp ?? ((p) => isComposeProjectUp(p));
  const readFunnel = deps.waitForTailscaleFunnelUrl ?? waitForTailscaleFunnelUrl;
  const verifyHostname =
    deps.verifyRegisteredHostnameMatchesPrediction ??
    verifyRegisteredHostnameMatchesPrediction;
  const bringUpTunnel = deps.runDevTunnel ?? runDevTunnel;
  const writeUrl = deps.writeClonePublicBaseUrl ?? writeClonePublicBaseUrl;
  const readStoredSettings =
    deps.readStoredMcpSettings ??
    (async (connString, schema) => {
      const client = await createClient(connString);
      try {
        await client.connect();
        return await readMetadataValue(client, schema, MCP_SETTINGS_KEY, {});
      } catch {
        return {};
      } finally {
        await client.end().catch(() => null);
      }
    });

  // cinatra#1919 — the hostname prediction (`verifyHostname`) resolves the
  // `tailscale-hostname` dev-CLI module lazily from the extensions tree; when no
  // present extension DECLARES it, the loader throws its own marked error. That
  // is a legitimate "declarer genuinely unresolvable" state (a fresh/empty tree,
  // or a deliberately-removed connector), NOT an unexpected crash — it must
  // NEVER escape this boundary and cascade into the caller's misleading
  // "self-establish failed unexpectedly" warning + four downstream hosted-LLM
  // assertion failures. Wrap every hostname read so an unresolvable declarer
  // degrades to ONE attributable status the summary + doctor can name truthfully.
  //
  // The check keys on the loader's DISTINCT `cinatraDevCliDeclarerMissing`
  // marker, NOT on the bare ERR_MODULE_NOT_FOUND code — a declared-but-broken
  // module (missing file, missing transitive dep) also surfaces
  // ERR_MODULE_NOT_FOUND from the dynamic import(), and that is a REAL defect
  // that must propagate, not be masked as "declarer absent".
  // cinatra#2172 — thread the explicit reserved-main declaration so a declared
  // dev main still predicts its own hostname here. Without it the classifier
  // would (correctly) report "no sanctioned identity" and self-heal would skip
  // the write.
  const declaredMainDatabase =
    env?.CINATRA_DEV_MAIN_DATABASE ?? process.env.CINATRA_DEV_MAIN_DATABASE ?? null;
  async function verifyHostnameSafe(args) {
    try {
      return {
        ok: true,
        result: await verifyHostname({
          mainDatabase: declaredMainDatabase,
          ...args,
          repoRoot: resolvedRepoRoot,
        }),
      };
    } catch (err) {
      if (err && err.cinatraDevCliDeclarerMissing === true) {
        return { ok: false, declarerUnresolvable: err };
      }
      throw err;
    }
  }
  const declarerUnresolvableStatus = (err, { broughtUp = false } = {}) => ({
    status: "hostname-declarer-unresolvable",
    owned: false,
    broughtUp,
    publicBaseUrl: null,
    // The declarer lives in the extensions tree, populated by `setup dev`; the
    // attributable remediation is to (re)run setup so the tree materializes.
    fixHint: "cinatra instance setup dev",
    reason: err && err.message ? err.message : String(err),
  });

  // GATE 1 — operator-supplied env URL wins.
  // Only an EXPLICIT public URL counts as operator-supplied. BETTER_AUTH_URL /
  // NEXT_PUBLIC_BETTER_AUTH_URL default to http://localhost:3000, which is NOT
  // a public MCP URL — runSetup already folds those into `operatorUrl`, but we
  // re-derive the explicit signal here so a localhost fallback never blocks
  // self-heal.
  const explicitOperatorUrl =
    normalizeOptionalUrl(env.MCP_PUBLIC_BASE_URL) ??
    normalizeOptionalUrl(env.APP_PUBLIC_URL) ??
    // Belt-and-suspenders: honor any operator URL runSetup already resolved.
    (operatorUrl?.url ?? null);
  if (explicitOperatorUrl && !isLocalhostUrl(explicitOperatorUrl)) {
    // RECONCILE the DB to the operator URL (codex must-fix): a stale
    // auto-provisioned (tailscale-auto/-funnel) row must not survive while the
    // summary reports the operator URL. ensureMcpSettings already releases the
    // auto row + writes the incoming operator URL earlier in runSetup, but we
    // re-assert it here into the RESOLVED schema, tagged "manual" (operator-
    // owned), so the DB is authoritatively the operator URL. Soft-fail.
    if (dbUrl) {
      try {
        await writeUrl(dbUrl, explicitOperatorUrl, {
          source: "manual",
          schemaName: resolvedSchema,
        });
      } catch (err) {
        console.warn(
          `⚠ Public MCP URL: failed to reconcile the operator URL into the DB (continuing): ${
            err && err.message ? err.message : err
          }`,
        );
      }
    }
    return {
      status: "operator-url",
      owned: true,
      broughtUp: false,
      publicBaseUrl: explicitOperatorUrl,
      fixHint: null,
    };
  }

  if (!dbUrl) {
    return {
      status: "skipped-no-db",
      owned: false,
      broughtUp: false,
      publicBaseUrl: null,
      fixHint: null,
    };
  }

  // Read the currently-stored URL + its source from THIS schema's metadata.
  const current = (await readStoredSettings(dbUrl, resolvedSchema)) ?? {};
  const storedUrl = normalizeOptionalUrl(current?.publicBaseUrl);
  const storedSource =
    current && typeof current === "object" ? current.publicBaseUrlSource ?? null : null;

  // GATE 2 — a stored operator-managed ("manual") URL is the operator's to
  // own. Never override it (codex must-fix: respect operator URLs). A null /
  // localhost manual URL is not a real public URL, so it does NOT block heal.
  if (storedSource === "manual" && storedUrl && !isLocalhostUrl(storedUrl)) {
    return {
      status: "operator-url",
      owned: true,
      broughtUp: false,
      publicBaseUrl: storedUrl,
      fixHint: null,
    };
  }

  // --- Ownership read: is the dev-main Funnel up AND registered under the
  // predicted hostname? Reuse the dev-tunnel slug + path builders so this
  // reads the EXACT compose project the tunnel manages.
  const DEV_MAIN_SLUG = "dev-main";
  const DEV_MAIN_INDEX = 0;
  const composePath = cloneComposePath(DEV_MAIN_SLUG);
  const projectName = cloneComposeProjectName(DEV_MAIN_SLUG, DEV_MAIN_INDEX);

  // Probe the live registered DNSName ONLY when the project is up — a cheap
  // `isComposeProjectUp` short-circuit avoids the ~3s wait loop when down.
  let registeredDnsName = null;
  let funnelUrl = null;
  const sidecarUp =
    composePathExists(composePath) && composeAvailable() && composeProjectUp(projectName);
  if (sidecarUp) {
    try {
      const tailscaleFunnel = await readFunnel({
        projectName,
        composePath,
        composeEnv: process.env,
        // Short bounded READ — the node is already registered if up; we are not
        // waiting for a fresh join (that is auto-bring-up's job, with its own
        // 60s cap). One-shot, NOT a poller.
        timeoutMs: 3_000,
      });
      registeredDnsName = tailscaleFunnel?.registeredDnsName ?? null;
      funnelUrl = tailscaleFunnel?.url ?? null;
    } catch {
      registeredDnsName = null;
      funnelUrl = null;
    }
  }

  // SOURCE/OWNERSHIP validation — NOT reachability. Matches → owned; a fresh
  // un-propagated URL still validates here because we compare node identity,
  // never DNS resolution.
  const hostnameProbe = await verifyHostnameSafe({
    registered: registeredDnsName,
    dbUrl,
    schema: resolvedSchema,
  });
  if (!hostnameProbe.ok) {
    // Declarer genuinely unresolvable (empty/fresh extensions tree). Degrade to
    // ONE attributable status instead of throwing (cinatra#1919).
    return declarerUnresolvableStatus(hostnameProbe.declarerUnresolvable);
  }
  const hostnameCheck = hostnameProbe.result;

  if (sidecarUp && shouldWritePublicBaseUrl({ funnelUrl, hostnameCheck })) {
    // OWNED. (Re)write `publicBaseUrl` from the live DNSName into THIS schema —
    // idempotent: a matching stored URL is rewritten to the identical value; a
    // missing/dead one is replaced. Tagged `tailscale-auto` (the dev-main
    // self-establish source; same tag the dev tab uses for auto-provisioned).
    try {
      await writeUrl(dbUrl, funnelUrl, {
        source: "tailscale-auto",
        schemaName: resolvedSchema,
      });
      return {
        status: storedUrl === funnelUrl ? "owned" : "rewritten",
        owned: true,
        broughtUp: false,
        publicBaseUrl: funnelUrl,
        fixHint: null,
      };
    } catch (err) {
      // Ownership was confirmed but the AUTHORITATIVE write failed → nothing
      // was reliably (re)established in THIS schema's DB row (the prior auto URL
      // may have just been released by ensureMcpSettings, leaving it empty).
      // Report NOT owned so the loud summary warning fires (codex must-fix: a
      // write failure must never be reported as established/owned).
      console.warn(
        `⚠ Public MCP URL: ownership confirmed but the write failed (continuing): ${
          err && err.message ? err.message : err
        }`,
      );
      return {
        status: "write-failed",
        owned: false,
        broughtUp: false,
        publicBaseUrl: null,
        fixHint: "cinatra instance tunnel start",
      };
    }
  }

  // --- NOT owned. Either nothing is up, or the up node's hostname does not
  // match (a collision-suffixed dead URL). AUTO-BRING-UP the Funnel (owner
  // decision). Strictly conditional (dev + no operator URL + definite
  // ownership failure, all already established above) + SOFT-FAIL.
  if (sidecarUp && !hostnameCheck.ok) {
    // Sidecar up but hostname mismatched (MagicDNS collision): a (re)start is
    // unlikely to fix a collision and could surprise the operator. Do NOT
    // auto-restart; warn loud + name an ACTIONABLE fix command. The collision
    // wants a tunnel stop+start (drops the colliding node, re-registers under
    // the predicted hostname), so `instance tunnel stop && dev tunnel start` is the
    // establishing command — NOT `status`, which only diagnoses.
    return {
      status: "hostname-mismatch",
      owned: false,
      broughtUp: false,
      publicBaseUrl: null,
      fixHint: "cinatra instance tunnel stop && cinatra instance tunnel start",
    };
  }

  // Sidecar down → bring it up. `runDevTunnel("start")` owns the bounded 60s
  // wait + its own optimistic write; it throws on no-authkey / docker errors.
  let broughtUp = false;
  try {
    await bringUpTunnel(["start"]);
    broughtUp = true;
  } catch (err) {
    return {
      status: "bring-up-failed",
      owned: false,
      broughtUp: false,
      publicBaseUrl: null,
      fixHint: "cinatra instance tunnel start",
      reason: err && err.message ? err.message : String(err),
    };
  }

  // After bring-up, re-derive ownership ONE-SHOT and write the URL into the
  // RESOLVED schema (runDevTunnel writes into the hardcoded "cinatra" schema;
  // when this dev instance uses a different schema, THIS write is the
  // authoritative one — codex must-fix: honor schemaName).
  let postRegistered = null;
  let postFunnelUrl = null;
  if (composePathExists(composePath) && composeAvailable() && composeProjectUp(projectName)) {
    try {
      const tailscaleFunnel = await readFunnel({
        projectName,
        composePath,
        composeEnv: process.env,
        timeoutMs: 3_000,
      });
      postRegistered = tailscaleFunnel?.registeredDnsName ?? null;
      postFunnelUrl = tailscaleFunnel?.url ?? null;
    } catch {
      postRegistered = null;
      postFunnelUrl = null;
    }
  }
  const postProbe = await verifyHostnameSafe({
    registered: postRegistered,
    dbUrl,
    schema: resolvedSchema,
  });
  if (!postProbe.ok) {
    // The Funnel bring-up DID succeed here — report it truthfully even though
    // the declarer went unresolvable on the post-bring-up re-derivation.
    return declarerUnresolvableStatus(postProbe.declarerUnresolvable, { broughtUp });
  }
  const postCheck = postProbe.result;
  if (shouldWritePublicBaseUrl({ funnelUrl: postFunnelUrl, hostnameCheck: postCheck })) {
    try {
      await writeUrl(dbUrl, postFunnelUrl, {
        source: "tailscale-auto",
        schemaName: resolvedSchema,
      });
    } catch (err) {
      // The Funnel is up + owned, but the AUTHORITATIVE resolved-schema write
      // failed — so NOTHING was established in THIS schema. Report it as
      // not-owned so the loud summary warning fires (codex must-fix: a write
      // failure must not be reported as "established").
      console.warn(
        `⚠ Public MCP URL: brought the Funnel up but the schema-resolved write failed (continuing): ${
          err && err.message ? err.message : err
        }`,
      );
      return {
        status: "established-write-failed",
        owned: false,
        broughtUp,
        publicBaseUrl: null,
        fixHint: "cinatra instance tunnel start",
      };
    }
    return {
      status: "established",
      owned: true,
      broughtUp,
      publicBaseUrl: postFunnelUrl,
      fixHint: null,
    };
  }

  // Brought up but no owned URL surfaced within the bound (propagation timing
  // or collision). Soft-fail → warn + name the establishing fix command.
  return {
    status: "established-unverified",
    owned: false,
    broughtUp,
    publicBaseUrl: null,
    fixHint: "cinatra instance tunnel start",
  };
}

async function runCloneStart(argv) {
  // Reject every form of --tailscale-authkey. Implementation lives in
  // clone-runtime.mjs so it's hermetically testable (covers space form +
  // equals form).
  rejectTailscaleAuthkeyFlag(argv);
  const worktreeFlag = readOptionValue(argv,"--worktree-path");
  const callerWorktreePath = path.resolve(worktreeFlag ?? process.cwd());
  const slug = resolveCloneSlug(argv, callerWorktreePath);
  if (!slug) {
    throw new Error("Could not resolve clone slug. Pass `--slug <s>` or run from a clone-on-demand worktree.");
  }
  const rebuildWayflow = argv.includes("--rebuild-wayflow");
  const tailscaleHostNetwork = argv.includes("--tailscale-host-network");
  if (tailscaleHostNetwork && process.platform === "darwin") {
    throw new Error(
      "--tailscale-host-network is Linux-only (Docker Desktop on macOS does not support host networking).",
    );
  }

  const { slot } = loadReadyCloneSlot(slug);
  // The REGISTRY caller of the port-band guard (cinatra-cli#260): these two
  // ports came out of an index-derived registry slot, so a value outside the
  // bands means the row is corrupt. A port an operator names on a flag takes
  // the other road (`instance wayflow start --instance <name> --runtime-port`).
  assertCloneSlotPorts(slot);

  // The registry slot is the source of truth for the clone's worktree — a
  // dormant clone has no listening socket, so `clone start --slug <s>` must
  // be invocable from anywhere (e.g. the EnterWorktree hook runs from the
  // main repo, not the clone dir). If the operator passed an explicit
  // `--worktree-path` that disagrees with the registry, hard-error rather
  // than silently driving the wrong tree.
  if (
    worktreeFlag &&
    canonicalizeWorktreePath(callerWorktreePath) !== canonicalizeWorktreePath(slot.worktreePath)
  ) {
    throw new Error(
      `Clone "${slug}" is registered at ${slot.worktreePath}, but --worktree-path resolved to ${callerWorktreePath}. ` +
        `Re-run without --worktree-path, or fix the registry with 'cinatra instance clone new --force'.`,
    );
  }
  const worktreePath = slot.worktreePath;

  // The key the runtime signs its context callbacks with (cinatra-cli#281),
  // read from the clone's own .env.local by KEY and refused by name before
  // anything is started: the runtime's loader refuses to start without it. It
  // reaches the container through the compose launch environment alone — the
  // rendered document carries only its `${…}` reference — and is never printed.
  const cloneEnvPath = path.join(worktreePath, ".env.local");
  const attestKey = String(
    readEnvVarFromWorktree(worktreePath, INSTANCE_RUNTIME_CONTEXT_ATTEST_KEY) ?? "",
  ).trim();
  if (!attestKey) {
    throw new Error(
      `Clone "${slug}": ${cloneEnvPath} carries no ${INSTANCE_RUNTIME_CONTEXT_ATTEST_KEY}. The ` +
        `agent runtime signs its context callbacks to the app with it and refuses to start ` +
        `without one. Re-run \`cinatra install\` on the main checkout to mint it, then ` +
        `'cinatra instance clone new --force' to carry it into this clone, and retry. The value ` +
        `is read from that file and never printed.`,
    );
  }

  const repoRoot = findRepoRootFromWorktree(worktreePath);
  const projectName = cloneComposeProjectName(slug, slot.index);
  // Legacy hostname kept as the backfill candidate for already-
  // provisioned clones; the canonical value is resolved from the clone
  // DB once `cloneUrl` is available (see `resolveCloneTailscaleHostname`).
  const legacyTailscaleHostname = cloneTailscaleHostname(slug, slot.index);
  let tailscaleHostname = legacyTailscaleHostname;
  const composePath = cloneComposePath(slug);
  const tailscaleServePath = cloneTailscaleServePath(slug);
  const pidPath = clonePidPath(slug);
  const logPath = cloneLogPath(slug);
  ensureCloneRuntimeDir(slug);

  // Acquire the per-clone runtime lock; release in `finally` on every failure
  // path past this point.
  acquireRuntimeLock(slug);
  let success = false;
  let spawnedChildPid = null;
  let composeAttempted = false;
  try {
    // Idempotency check: pid file present + process alive + cwd matches the
    // clone's worktree → no-op. cwd is the strong disambiguator; a stale pid
    // reused by another process must NEVER be misclassified as ours.
    if (existsSync(pidPath)) {
      const recordedPid = readPidFromFile(pidPath);
      if (recordedPid != null) {
        const match = processCommandLineMatches(recordedPid, {
          cwdMustEqual: worktreePath,
        });
        if (match.alive && match.ours) {
          // Avoid false-idempotent on partial start. Validate the FULL stack
          // before declaring "already running".
          const nextProbe = await probeHttp(
            `http://localhost:${slot.nextjsPort}/api/health`,
            { timeoutMs: 1_500, intervalMs: 500 },
          );
          if (nextProbe.ok) {
            const composeUp = isComposeProjectUp(projectName);
            if (composeUp) {
              console.log(`Clone "${slug}" already running (pid ${recordedPid}).`);
              success = true;
              return;
            }
            console.log(
              `Clone "${slug}": Next.js is up but WayFlow compose is not — repairing stack.`,
            );
            // Fall through to (re-)bring up docker compose; skip Next spawn.
          } else {
            console.log(
              `Clone "${slug}": pid ${recordedPid} alive but Next.js health not reachable — repairing stack.`,
            );
          }
        }
        if (match.alive && !match.ours) {
          throw new Error(
            `Clone "${slug}": pid ${recordedPid} is alive but does not match our worktree (${match.why}). Refusing to spawn a second instance.`,
          );
        }
        if (!match.alive) {
          // Process is dead — pid file is stale. Auto-clean.
          try { rmSync(pidPath, { force: true }); } catch { /* best-effort */ }
        }
      }
    }

    // Port-not-already-bound precheck. Catches a 3100 / 3200 conflict before
    // partial startup. Skipped if our own pid file already owns the port
    // (idempotency / partial-stack repair path above).
    const ourPidOwnsPort = existsSync(pidPath) && (() => {
      const p = readPidFromFile(pidPath);
      if (p == null) return false;
      return isPidAlive(p);
    })();
    if (!ourPidOwnsPort) {
      if (await isHostPortBound(slot.nextjsPort)) {
        throw new Error(
          `Clone "${slug}": port ${slot.nextjsPort} (Next.js) is already bound by another process. Free it before starting.`,
        );
      }
    }
    // WayFlow port — docker compose will fail loudly if it's bound, but
    // surface it up-front for symmetry.
    if (await isHostPortBound(slot.wayflowPort)) {
      console.warn(
        `Clone "${slug}": port ${slot.wayflowPort} (WayFlow) already bound. docker compose may fail or attach to an existing container.`,
      );
    }

    // Clone-DB existence precheck. Tailscale auto-mint needs the clone DB URL
    // to read this instance's `instance_identity.instanceNamespace` for the
    // dynamic tag.
    const cloneUrl = readEnvVarFromWorktree(worktreePath, "SUPABASE_DB_URL");

    // Derive the dedicated Tailscale hostname from this clone's immutable
    // isolation inputs (DB name + schema) so the
    // dev-tab flyout's predicted URL equals what the sidecar registers.
    // Already-provisioned clones keep their legacy name (backfill) to
    // avoid live-URL churn. Pure + deterministic — no DB persistence.
    if (cloneUrl) {
      tailscaleHostname = await resolveCloneTailscaleHostname({
        cloneConnString: cloneUrl,
        schemaName:
          readEnvVarFromWorktree(worktreePath, "SUPABASE_SCHEMA") || "cinatra",
        legacyHostname: legacyTailscaleHostname,
        stateDir: cloneTailscaleStateDir(slug),
      });
    }

    // TS_AUTHKEY is optional. Local-only mode runs without a
    // Tailscale sidecar; publicBaseUrl in the clone DB stays cleared.
    // TS_AUTHKEY is env-only; no `--tailscale-authkey` CLI flag exists
    // because it would leak via shell history + ps.
    //
    // When TS_AUTHKEY env is UNSET, fall back to the Nango
    // `cinatra-tailscale` API access token
    // (configured at /connectors/tailscale). The CLI mints a fresh per-
    // clone tag-scoped auth-key on every start using the API token as
    // the Bearer; the resulting publicBaseUrl is tagged `"tailscale-auto"`
    // (vs `"tailscale-funnel"` for the env-keyed legacy path) so the dev
    // tab can distinguish operator-pasted from auto-provisioned URLs.
    let tsAuthkey = process.env.TS_AUTHKEY ?? "";
    let tailscaleEnabled = false;
    /** @type {"env" | "nango"} */
    let tailscaleAuthkeySource = "env";
    if (tsAuthkey.length > 0) {
      validateTailscaleAuthkey(tsAuthkey);
      tailscaleEnabled = true;
      tailscaleAuthkeySource = "env";
    } else if (cloneUrl) {
      // Declared in the outer scope so the catch can `instanceof`-test it; it
      // stays `undefined` when the lazy import below was the throwing call (an
      // extension-empty checkout), in which case we fall through to local-only
      // mode rather than hard-failing.
      let TailscaleApiError;
      try {
        // Lazy-load the connector's typed error INSIDE the try so an
        // extension-empty checkout (ERR_MODULE_NOT_FOUND on the gitignored
        // source) is caught and falls through to local-only mode.
        ({ TailscaleApiError } = await loadTailscaleApiModule());
        const mintedFromNango = await autoMintTailscaleAuthKeyFromNango(cloneUrl);
        if (mintedFromNango) {
          validateTailscaleAuthkey(mintedFromNango);
          tsAuthkey = mintedFromNango;
          tailscaleEnabled = true;
          tailscaleAuthkeySource = "nango";
          console.log(
            "Tailscale auth-key minted from Nango `cinatra-tailscale` (auto-tunnel).",
          );
        }
      } catch (err) {
        // Surface typed errors to the operator without leaking secrets. Both
        // the connector's `TailscaleApiError` (API-key mint) and the OAuth
        // proxy-mint's `TailscaleProxyMintError` (marked `err.tailscale`) carry
        // a sanitised `.code`/`.message` (never a secret/token/key/body).
        if ((TailscaleApiError && err instanceof TailscaleApiError) || err?.tailscale === true) {
          console.warn(
            `Tailscale auto-tunnel skipped: ${err.code} — ${err.message}`,
          );
        } else {
          console.warn(
            `Tailscale auto-tunnel skipped: ${err?.name ?? "unknown error"}`,
          );
        }
        // Fall through to local-only mode.
      }
    }

    // Clone-DB existence precheck (post-move: validate cloneUrl after
    // potential Tailscale auto-mint has had a chance to use it).
    if (!cloneUrl) {
      throw new Error(
        `Clone "${slug}": ${path.join(worktreePath, ".env.local")} missing SUPABASE_DB_URL. Re-run 'cinatra instance clone new --force'.`,
      );
    }
    try {
      await pingCloneDb(cloneUrl);
    } catch (err) {
      throw new Error(
        `Clone "${slug}": cannot reach clone database (${err?.message ?? err}). Run 'cinatra instance clone new --force' or check that Postgres is up.`,
      );
    }

    // Make sure the cinatra-wayflow:local image exists.
    if (!isComposeAvailable()) {
      throw new Error("`docker compose` is not available on PATH.");
    }
    ensureWayflowImage({ forceRebuild: rebuildWayflow, repoRoot });

    // Render per-clone compose.yml. The template lives in the repo at
    // docker/wayflow/compose.clone.template.yml.
    const templatePath = path.join(repoRoot, "docker", "wayflow", "compose.clone.template.yml");
    if (!existsSync(templatePath)) {
      throw new Error(
        `Per-clone compose template missing at ${templatePath}. Is the clone runtime template present?`,
      );
    }
    renderCloneComposeTemplate({
      templatePath,
      outPath: composePath,
      vars: {
        NEXTJS_PORT: slot.nextjsPort,
        WAYFLOW_PORT: slot.wayflowPort,
        WORKTREE_PATH: worktreePath,
        TS_HOSTNAME: tailscaleHostname,
        CLONE_STATE_DIR: cloneRuntimeDir(slug),
        TAILSCALE_NETWORK_MODE: tailscaleHostNetwork ? "host" : "bridge",
      },
      // The template hands the runtime the bridge token and not the attest
      // key, so the key's reference is added beside the token's.
      transform: (rendered) => cloneRuntimeComposeDocument(rendered, slug),
    });

    // Write Tailscale serve config only when the sidecar is enabled.
    if (tailscaleEnabled) {
      // cinatra-cli#177 — no hostname goes in: the serve keys are the
      // `${TS_CERT_DOMAIN}` placeholder the sidecar resolves to its own FQDN.
      writeTailscaleServeConfig({
        servePath: tailscaleServePath,
        nextjsPort: slot.nextjsPort,
        hostNetwork: tailscaleHostNetwork,
      });
    }

    // Per-clone bridge token. Generate once, persist in clone DB, propagate to
    // BOTH the host Next.js process (via the env we spawn pnpm dev with) AND
    // the per-clone WayFlow container (via the compose env at docker up time).
    const bridgeToken = await ensureCloneBridgeToken(cloneUrl);

    // Skip the pnpm-dev spawn only when our pid file points at a live, cwd-
    // matched process AND `/api/health` actually returns 200. pid+cwd match
    // alone isn't enough; Next.js might be stuck or in a startup loop. Without
    // the health probe we'd skip the respawn and never recover.
    const existingPid = existsSync(pidPath) ? readPidFromFile(pidPath) : null;
    const existingMatchesUs = existingPid != null && processCommandLineMatches(existingPid, {
      cwdMustEqual: worktreePath,
    }).ours;
    let skipNextSpawn = false;
    if (existingMatchesUs) {
      const probe = await probeHttp(`http://localhost:${slot.nextjsPort}/api/health`, {
        timeoutMs: 1_500,
        intervalMs: 500,
      });
      skipNextSpawn = probe.ok;
      if (!probe.ok) {
        // Pid alive + cwd-matched but unhealthy — kill it before respawn.
        console.log(`  Next.js pid ${existingPid} alive but unhealthy — restarting.`);
        try { process.kill(-existingPid, "SIGTERM"); } catch { /* best-effort */ }
        // Brief grace, then SIGKILL if still alive.
        await new Promise((r) => setTimeout(r, 3_000));
        if (isPidAlive(existingPid)) {
          try { process.kill(-existingPid, "SIGKILL"); } catch { /* gone */ }
        }
        try { rmSync(pidPath, { force: true }); } catch { /* best-effort */ }
      }
    }

    if (!skipNextSpawn) {
      // Spawn host-native Next.js. Truncate log + write pid file. Process group
      // leader (detached=true) so `clone stop` SIGTERMs the whole tree (turbopack,
      // tsc-watch, etc.).
      truncateCloneLog(slug);
      const logFd = openSync(logPath, "a", 0o600);
      // The host Next.js process must NOT inherit TS_AUTHKEY — it is a
      // Tailscale secret only the compose/sidecar process needs. Strip it
      // from the spawned env (it would otherwise leak via `...process.env`).
      const childEnv = {
        ...process.env,
        ...readEnvFileSnapshot(path.join(worktreePath, ".env.local")),
        CINATRA_BRIDGE_TOKEN: bridgeToken,
        CINATRA_CLONE_SLUG: slug,
      };
      delete childEnv.TS_AUTHKEY;
      const child = spawn("pnpm", ["dev"], {
        cwd: worktreePath,
        env: childEnv,
        detached: true,
        stdio: ["ignore", logFd, logFd],
      });
      closeSync(logFd);
      if (!child.pid) {
        throw new Error("Failed to spawn `pnpm dev` for the clone.");
      }
      writeFileSync(pidPath, `${child.pid}\n${new Date().toISOString()}\n`, { mode: 0o600 });
      spawnedChildPid = child.pid;
      child.unref();
    }

    // Bring up WayFlow (+ Tailscale if enabled). Pass the clone-specific
    // bridge token and the clone's own attest key so the per-clone WayFlow
    // doesn't inherit main's values from the operator's shell.
    const composeEnv = {
      ...process.env,
      CINATRA_BRIDGE_TOKEN: bridgeToken,
      [INSTANCE_RUNTIME_CONTEXT_ATTEST_KEY]: attestKey,
    };
    if (tailscaleEnabled) composeEnv.TS_AUTHKEY = tsAuthkey;
    const services = ["wayflow"];
    if (tailscaleEnabled) services.push("tailscale");
    const upArgs = ["compose", "-p", projectName, "-f", composePath, "up", "-d", ...services];
    // Scrub TS_AUTHKEY out of any forwarded stderr. Pipe + scrub instead of
    // inheriting stdio when Tailscale is enabled.
    composeAttempted = true;
    const upResult = spawnSync("docker", upArgs, {
      env: composeEnv,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const upStdout = tailscaleEnabled
      ? scrubTailscaleAuthkey(upResult.stdout ?? "", tsAuthkey)
      : (upResult.stdout ?? "");
    const upStderr = tailscaleEnabled
      ? scrubTailscaleAuthkey(upResult.stderr ?? "", tsAuthkey)
      : (upResult.stderr ?? "");
    if (upStdout) process.stdout.write(upStdout);
    if (upStderr) process.stderr.write(upStderr);
    if (upResult.status !== 0) {
      throw new Error(`docker compose up failed (exit ${upResult.status}).`);
    }

    // Health probes.
    console.log(`Waiting for Next.js at http://localhost:${slot.nextjsPort}/api/health ...`);
    const nextHealth = await probeHttp(`http://localhost:${slot.nextjsPort}/api/health`, { timeoutMs: 60_000 });
    if (!nextHealth.ok) {
      console.warn(`  Next.js health failed: ${nextHealth.error}. Inspect ${logPath}.`);
    } else {
      console.log("  Next.js: OK");
    }
    console.log(`Waiting for WayFlow at http://localhost:${slot.wayflowPort}/.health ...`);
    const wfHealth = await probeHttp(`http://localhost:${slot.wayflowPort}/.health`, { timeoutMs: 60_000 });
    if (!wfHealth.ok) {
      console.warn(`  WayFlow health failed: ${wfHealth.error}.`);
    } else {
      console.log("  WayFlow: OK");
    }

    // Tailscale Funnel: derive the deterministic
    // URL from `Self.DNSName`, fail loud on a MagicDNS collision,
    // then write clone DB `publicBaseUrl` IMMEDIATELY. The write is
    // intentionally DECOUPLED from `/api/mcp/health` reachability:
    // Fresh ephemeral nodes can hold NXDOMAIN for longer than any practical
    // probe window while `Self.DNSName` is byte-identical to the deterministic
    // prediction, so gating the write on a racing probe leaves a race-losing
    // clone with NO publicBaseUrl. Reachability is NOT probed by a background
    // poll because this is a one-shot CLI that exits on event-loop drain; it is
    // surfaced as one honest log line, and propagation timing lies outside this
    // CLI's lifecycle.
    if (tailscaleEnabled) {
      const tailscaleFunnel = await waitForTailscaleFunnelUrl({
        projectName,
        composePath,
        composeEnv,
        timeoutMs: 60_000,
      });
      const funnelUrl = tailscaleFunnel?.url ?? null;
      // Guard the RAW registered Self.DNSName, never a prediction-reconstructed
      // value, because that would be circular.
      const registeredDnsName = tailscaleFunnel?.registeredDnsName ?? null;
      if (funnelUrl) {
        console.log(`Tailscale Funnel URL: ${funnelUrl}`);
        // Compare the actually-registered MagicDNS hostname against the
        // deterministic prediction. Mismatch / unresolved ⇒ fail loud, NO
        // write (a `-1` collision suffix yields a dead predicted URL).
        const schema =
          readEnvVarFromWorktree(worktreePath, "SUPABASE_SCHEMA") || "cinatra";
        const hostnameCheck = await verifyRegisteredHostnameMatchesPrediction({
          registered: registeredDnsName,
          dbUrl: cloneUrl,
          schema,
          // cinatra#1919 — discover the tailscale-hostname declarer from the
          // CLONE's own worktree (where `setup clone` materialized the
          // extensions tree), NOT `repoRoot` (the shared main-repo root) nor the
          // loader's monorepo-relative default.
          repoRoot: worktreePath,
        });
        // Tag the source so the dev tab can distinguish auto-provisioned
        // (Nango OAuth client) from operator-pasted URLs.
        const urlSource =
          tailscaleAuthkeySource === "nango" ? "tailscale-auto" : "tailscale-funnel";
        if (shouldWritePublicBaseUrl({ funnelUrl, hostnameCheck })) {
          await writeClonePublicBaseUrl(cloneUrl, funnelUrl, { source: urlSource });
          // A detached reachability poll is architecturally incoherent in a
          // one-shot non-daemon CLI: `runCli` returns and the process exits on
          // event-loop drain, so an unref'd inter-iteration timer makes the
          // loop unreachable after the first failed probe. The optimistic write
          // above is the fix; the URL is deterministic and proven byte-
          // identical to `Self.DNSName`. Reachability is DNS/cert propagation
          // timing outside this CLI's lifecycle, so we state it honestly in
          // one line and exit promptly. No probe, no timers.
          console.log(
            `  publicBaseUrl written (source: ${urlSource}). Tailscale Funnel ` +
              `cert/DNS for a fresh node typically takes a few minutes to ` +
              `propagate — the URL is deterministic and correct; it becomes ` +
              `reachable once propagation completes. (One-shot CLI does not ` +
              `probe.)`,
          );
        } else {
          const err = hostnameCheck.error;
          console.warn(
            `  Tailscale hostname check failed: ${
              err instanceof TailscaleProvisionError
                ? `${err.code} — ${err.message}`
                : err?.message ?? "unknown"
            }. publicBaseUrl NOT written.`,
          );
        }
      } else {
        console.warn("Tailscale sidecar started but did not surface a Funnel URL within 60s.");
      }
    } else {
      console.log("(Tailscale Funnel skipped — TS_AUTHKEY unset; publicBaseUrl remains cleared.)");
    }

    success = true;
    console.log("");
    console.log(`Clone "${slug}" started.`);
    console.log(`  Next.js:  http://localhost:${slot.nextjsPort}`);
    console.log(`  WayFlow:  http://localhost:${slot.wayflowPort}`);
    console.log(`  pid:      ${pidPath}`);
    console.log(`  log:      ${logPath}`);
  } finally {
    if (!success && spawnedChildPid != null) {
      // We spawned `pnpm dev` THIS run but start ultimately failed. Don't
      // leak the Next.js process group + a dangling pid file. (We only kill
      // a pid WE spawned — a pre-existing healthy Next.js from an
      // idempotent-repair start is never signalled.)
      try {
        process.kill(-spawnedChildPid, "SIGTERM");
      } catch {
        try { process.kill(spawnedChildPid, "SIGTERM"); } catch { /* gone */ }
      }
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && isPidAlive(spawnedChildPid)) {
        await new Promise((r) => setTimeout(r, 200));
      }
      if (isPidAlive(spawnedChildPid)) {
        try { process.kill(-spawnedChildPid, "SIGKILL"); } catch { /* gone */ }
        try { process.kill(spawnedChildPid, "SIGKILL"); } catch { /* gone */ }
      }
      try { rmSync(pidPath, { force: true }); } catch { /* best-effort */ }
    }
    if (!success && composeAttempted && existsSync(composePath) && isComposeAvailable()) {
      // Tear down compose on ANY failed start once `docker compose up` was
      // attempted — independent of whether we spawned Next.js this run. A
      // `skipNextSpawn` repair where compose up then fails would otherwise
      // leave orphaned containers if cleanup were gated on spawnedChildPid.
      spawnSync("docker", ["compose", "-p", projectName, "-f", composePath, "down"], {
        stdio: ["ignore", "ignore", "ignore"],
      });
    }
    releaseRuntimeLock(slug);
  }
}

// ---------------------------------------------------------------------------
// `cinatra instance start|stop|restart` — main-instance lifecycle (cinatra#10).
//
// `clone start|stop` only ever drove the 3100+/3200+ deep-fork clones; the
// MAIN dev instance still had to be launched by hand with `pnpm dev` (even
// `cinatra doctor` instructs "Start the app (`pnpm dev`)"). These verbs give
// the main instance the same ergonomics as a clone, mirroring the
// `runCloneStart`/`runCloneStop` spawn+kill pattern (host-native `pnpm dev`
// as a detached process-group LEADER, a pid + log file under the per-main
// runtime dir, a health-probe-before-skip idempotency check, and a
// cwd-verified SIGTERM→SIGKILL group stop).
//
// Reuses the SAME reserved per-main slug as `instance tunnel` ("dev-main",
// imported from `dev-tunnel-identity.mjs` — one definition, no drift) so the
// clone-runtime PURE path builders (`clonePidPath` / `cloneLogPath` /
// `cloneRuntimeDir`) yield the per-main pid/log under
// `~/.cinatra/clones/dev-main/`. `instance tunnel` uses that dir only for the
// compose / Tailscale-serve files (it has no pid file), so there is no
// collision: `instance start` owns `dev-main/nextjs.pid` + `dev-main/nextjs.log`.
// NOTE (cinatra#2172): the fail-closed identity keying applies to the TUNNEL's
// shared state; `instance start`'s pid/log keying is unchanged here.
//
// Deliberate divergences from `runCloneStart`: NO clone registry, NO docker
// compose / WayFlow / Tailscale, NO bridge-token mint. The main instance is
// the operator's own checkout (resolved via `getRepoRoot()` exactly like
// `instance tunnel`) on the bare `pnpm dev` port (PORT env, default 3000) — the
// only moving parts are the `pnpm dev` process group, its pid/log files, and
// the `/api/health` probe.

// Resolve the SELECTED instance: the checkout it runs from plus the plan that
// names everything it owns — its runtime directory, pid/log/lock paths, its app
// and runtime ports, its container and queue names, the argument list to spawn
// and the environment overlay to spawn it under (cinatra-cli#261).
//
// `getRepoRoot()` is the same resolver `instance tunnel` uses: module-relative
// in-repo, or the operator's checkout when run standalone. Without `--instance`
// the plan is the single-instance one this verb has always produced: the
// reserved slug, the same paths, `PORT` (default 3000) and a bare `pnpm dev`.
function resolveInstanceTarget(argv = []) {
  const repoRoot = getRepoRoot();
  const env = collectEnvironment(repoRoot);
  const plan = resolveInstanceStartPlan({ argv, env });
  return { repoRoot, plan: { ...plan, repoRoot } };
}

async function runDevStart(argv) {
  // Reject `--tailscale-authkey` for parity with the other lifecycle verbs (the
  // main instance never takes the secret as an arg). `--clean` / `--no-clean`
  // drive the `.next` auto-clean (cinatra-cli#105).
  rejectTailscaleAuthkeyFlag(argv);
  const cleanDirective = parseNextCleanDirective(argv);
  const { repoRoot, plan } = resolveInstanceTarget(argv);
  const { port } = plan;
  // cinatra-cli#146: fail-closed — a production-mode checkout must never host-boot
  // `pnpm dev`. Refuse BEFORE taking the runtime lock or spawning.
  assertHostDevStartAllowed(repoRoot);
  const { pidPath, logPath, healthUrl } = plan;
  const restartVerb = plan.isDefault
    ? "cinatra instance restart"
    : `cinatra instance restart --instance ${plan.slug}`;
  ensureCloneRuntimeDir(plan.slug);

  // Take THIS instance's runtime lock so start cannot race a concurrent
  // start/stop of the same instance. Another instance's start takes its own.
  acquireRuntimeLock(plan.slug);
  let success = false;
  let spawnedChildPid = null;
  try {
    // Idempotency: pid file present + process alive + cwd matches the main
    // checkout + `/api/health` 200 → no-op. cwd is the strong disambiguator
    // (a stale pid reused by another process must never read as ours).
    if (existsSync(pidPath)) {
      const recordedPid = readPidFromFile(pidPath);
      if (recordedPid != null) {
        const match = processCommandLineMatches(recordedPid, {
          cwdMustEqual: repoRoot,
        });
        if (match.alive && match.ours) {
          // `start` never stops a server it finds, so a `--clean` purge under a
          // running managed server (healthy OR mid-restart-unhealthy) races /
          // corrupts Turbopack — refuse for ANY alive-ours pid and direct to the
          // stop-first verb `restart --clean` (cinatra-cli#105).
          if (cleanDirective === "force") {
            throw new Error(
              `${plan.label} is already running (pid ${recordedPid}); refusing to purge .next under a running ` +
                `dev server. Run \`${restartVerb} --clean\` to stop, clean, and restart.`,
            );
          }
          const probe = await probeHttp(healthUrl, { timeoutMs: 1_500, intervalMs: 500 });
          if (probe.ok) {
            console.log(`${plan.label} already running (pid ${recordedPid}) at ${plan.appUrl}.`);
            // The HEAD may have moved since `.next` was built (e.g. a manual
            // `git pull` while the server kept running). We cannot purge under a
            // live server, so surface it and point at `restart` — unless
            // `--no-clean` opted out of the staleness signal (cinatra-cli#105).
            if (cleanDirective !== "off" && evaluateNextStaleness(repoRoot).stale) {
              console.warn(
                `  Note: the checkout HEAD has moved since .next was built — run \`${restartVerb}\` ` +
                  "to rebuild against the new HEAD (a live .next purge is unsafe, so start left it in place).",
              );
            }
            // cinatra-cli#287: read back the product's Twenty CRM connection
            // (two booleans, never a write, never a failure).
            await readDevTwentyConnection({ repoRoot, log: console.log });
            success = true;
            return;
          }
          // Alive + cwd-matched but unhealthy — kill the group before respawn
          // (mirrors runCloneStart's unhealthy-restart path).
          console.log(`${plan.label} pid ${recordedPid} alive but unhealthy — restarting.`);
          try { process.kill(-recordedPid, "SIGTERM"); } catch { /* best-effort */ }
          await new Promise((r) => setTimeout(r, 3_000));
          if (isPidAlive(recordedPid)) {
            try { process.kill(-recordedPid, "SIGKILL"); } catch { /* gone */ }
          }
          try { rmSync(pidPath, { force: true }); } catch { /* best-effort */ }
        } else if (match.alive && !match.ours) {
          throw new Error(
            `${plan.label}: pid ${recordedPid} is alive but does not match this checkout (${match.why}). ` +
              `Refusing to spawn a second instance under the same name — start it under another one ` +
              `(\`--instance <name>\`).`,
          );
        } else {
          // Dead — stale pid file. Auto-clean.
          try { rmSync(pidPath, { force: true }); } catch { /* best-effort */ }
        }
      }
    }

    // cinatra-cli#261 — refuse a start this machine cannot honour: another
    // RUNNING instance already holds this name, this app port or this runtime
    // port. Read from the instances' own records — a record PLUS a process that
    // is still that instance's dev server — so a record left behind by a
    // process that is gone, or one whose pid a reboot handed to something else,
    // is repaired rather than refused. `kill -0` alone is not enough for that
    // second case, which is why the liveness probe is the command-line one. The
    // refusal names the instance and the port, nothing else about the holder.
    assertInstanceStartFree(plan, {
      records: listInstanceRecords({ isAlive: isInstanceProcessRunning }),
      repoRoot,
    });

    // Port-not-already-bound precheck. Skip when our own (just-validated) pid
    // owns the port from the idempotent/repair path above.
    const ourPidOwnsPort = existsSync(pidPath) && (() => {
      const p = readPidFromFile(pidPath);
      return p != null && isPidAlive(p);
    })();
    if (!ourPidOwnsPort && await isHostPortBound(port)) {
      throw new Error(
        `${plan.label}: port ${port} is already bound by another process. ` +
          `Free it (or set PORT, or pass \`--port <n>\`) before starting.`,
      );
    }

    // cinatra-cli#105 — auto-clean a stale `.next` (or a `--clean`-forced purge)
    // BEFORE spawning. We are past the idempotency/kill block and the port
    // precheck, so no managed dev server is holding `.next` here (a healthy one
    // already returned above; an unhealthy one was SIGKILLed) — the "never purge
    // under a live server" invariant holds. `--no-clean` suppresses this.
    applyNextCleanBeforeStart(repoRoot, cleanDirective);

    // Spawn host-native `pnpm dev`. Truncate log + write pid file. Process
    // group LEADER (detached=true) so `instance stop` SIGTERMs the whole tree
    // (turbopack, tsc-watch, etc.) — identical to runCloneStart.
    truncateCloneLog(plan.slug);
    const logFd = openSync(logPath, "a", 0o600);
    // The plan carries BOTH moving parts of the spawn: the argument list (a
    // chosen `--bind` travels as the dev server's own `--hostname` argument) and
    // the environment overlay (this instance's port, runtime endpoint and
    // queue, through the product's own keys). With no flags both are what they
    // always were — `["dev"]` and nothing overlaid (cinatra-cli#261).
    const child = spawn("pnpm", plan.spawnArgs, {
      cwd: repoRoot,
      env: {
        ...process.env,
        ...readEnvFileSnapshot(path.join(repoRoot, ".env.local")),
        ...plan.envOverrides,
      },
      detached: true,
      stdio: ["ignore", logFd, logFd],
    });
    closeSync(logFd);
    // A spawn that fails to EXEC (e.g. `pnpm` not on PATH) emits 'error'
    // ASYNCHRONOUSLY rather than throwing — and `child.pid` is still set on
    // Unix (the pid is assigned before exec), so the `!child.pid` guard alone
    // does not catch it. Without a listener the unhandled error crashes the
    // CLI past the `finally` cleanup; without short-circuiting we would also
    // sit in the 60s health probe waiting for a process that never execed,
    // and leave a stale pid file. Capture the error, then yield one event-loop
    // turn so a synchronously-queued ENOENT is delivered before we proceed.
    let spawnError = null;
    child.on("error", (err) => { spawnError = err; });
    if (!child.pid) {
      throw new Error(`Failed to spawn \`pnpm dev\` for ${plan.target}.`);
    }
    writeFileSync(pidPath, `${child.pid}\n${new Date().toISOString()}\n`, { mode: 0o600 });
    // Record what this instance now holds, so every OTHER start on this machine
    // can refuse a colliding name or port by name (cinatra-cli#261).
    writeInstanceRecord(plan, { pid: child.pid });
    spawnedChildPid = child.pid;
    child.unref();
    await new Promise((r) => setImmediate(r));
    if (spawnError) {
      throw new Error(
        `Failed to spawn \`pnpm dev\` for ${plan.target}: ${spawnError.message ?? spawnError}. ` +
          `Is pnpm on PATH? Inspect ${logPath}.`,
      );
    }

    // Health probe. A slow Next.js boot that exceeds the window is NOT a
    // failed start (the process may still be coming up): mirror runCloneStart
    // and WARN rather than kill — `success` stays true so the just-spawned
    // group is not torn down. The message is honest about what was (not)
    // confirmed so the operator knows to check the log on a warn.
    console.log(`Waiting for Next.js at ${healthUrl} ...`);
    const health = await probeHttp(healthUrl, { timeoutMs: 60_000 });
    if (!health.ok) {
      console.warn(`  Next.js health failed: ${health.error}. Inspect ${logPath}.`);
    } else {
      console.log("  Next.js: OK");
    }

    // Stamp `.next` with the current HEAD once a start attempt has PRODUCED it —
    // regardless of the health-probe outcome (cinatra-cli#105). The stamp records
    // WHICH HEAD `.next` was built against (a property of the checkout, not a
    // health assertion), so a slow or unhealthy-but-still-building start still
    // gets stamped; otherwise it would read as "unstamped → stale" and be
    // gratuitously purged on EVERY subsequent start. `stampNextBuildHead` no-ops
    // when `.next` was never produced (spawn failed) — nothing to stamp or purge.
    stampNextBuildHead(repoRoot);

    success = true;
    console.log("");
    console.log(
      health.ok
        ? `${plan.label} started.`
        : `${plan.label} spawned (health not yet confirmed — check the log).`,
    );
    console.log(`  Next.js:  ${plan.appUrl}`);
    console.log(`  pid:      ${pidPath}`);
    console.log(`  log:      ${logPath}`);
    // What a NAMED instance owns beside its pid and log — printed only for one,
    // so the single-instance tail stays exactly the line set it always was.
    if (!plan.isDefault) {
      if (plan.bind) console.log(`  bind:     ${plan.bind}`);
      console.log(`  runtime:  http://localhost:${plan.runtimePort} (container ${plan.runtimeContainer})`);
      if (plan.queueName) console.log(`  queue:    ${plan.queueName}`);
    }
    // cinatra-cli#287: the same read-back after a start that answered its
    // health probe — never after one that did not.
    if (health.ok) await readDevTwentyConnection({ repoRoot, log: console.log });
  } finally {
    if (!success && spawnedChildPid != null) {
      // We spawned `pnpm dev` THIS run but start ultimately failed — don't
      // leak the Next.js process group + a dangling pid file. (Only a pid WE
      // spawned is signalled; a pre-existing healthy main is never touched.)
      try {
        process.kill(-spawnedChildPid, "SIGTERM");
      } catch {
        try { process.kill(spawnedChildPid, "SIGTERM"); } catch { /* gone */ }
      }
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && isPidAlive(spawnedChildPid)) {
        await new Promise((r) => setTimeout(r, 200));
      }
      if (isPidAlive(spawnedChildPid)) {
        try { process.kill(-spawnedChildPid, "SIGKILL"); } catch { /* gone */ }
        try { process.kill(spawnedChildPid, "SIGKILL"); } catch { /* gone */ }
      }
      try { rmSync(pidPath, { force: true }); } catch { /* best-effort */ }
      // The instance holds nothing after a failed start — drop its record so no
      // other start is refused on its behalf (cinatra-cli#261).
      clearInstanceRecord(plan.slug);
    }
    releaseRuntimeLock(plan.slug);
  }
}

// SIGTERM the selected instance's process group; SIGKILL after 10s. cwd-verify
// before signalling so a stale/reused pid is NEVER killed. Returns
// { stopped, reason? } mirroring `stopCloneRuntime`. The pid file is preserved
// on `stopped:false` so the operator / a re-run can still find it.
async function stopInstanceRuntime(repoRoot, plan) {
  const pidPath = plan.pidPath;
  if (!existsSync(pidPath)) {
    clearInstanceRecord(plan.slug);
    return { stopped: true };
  }
  const recordedPid = readPidFromFile(pidPath);
  if (recordedPid == null || !isPidAlive(recordedPid)) {
    try { rmSync(pidPath, { force: true }); } catch { /* best-effort */ }
    clearInstanceRecord(plan.slug);
    return { stopped: true };
  }
  const match = processCommandLineMatches(recordedPid, { cwdMustEqual: repoRoot });
  if (!match.alive) {
    try { rmSync(pidPath, { force: true }); } catch { /* best-effort */ }
    clearInstanceRecord(plan.slug);
    return { stopped: true };
  }
  if (match.indeterminate) {
    console.warn(
      `${plan.label} stop: pid ${recordedPid} alive but unverifiable (${match.why}). NOT signalling.`,
    );
    return { stopped: false, reason: `pid ${recordedPid} alive but unverifiable (${match.why})` };
  }
  if (!match.ours) {
    console.warn(
      `${plan.label} stop: pid ${recordedPid} is a different process (${match.why}); treating ${plan.target} as not running.`,
    );
    try { rmSync(pidPath, { force: true }); } catch { /* best-effort */ }
    clearInstanceRecord(plan.slug);
    return { stopped: true };
  }
  // It's this instance's own process group — SIGTERM, grace, then SIGKILL.
  try {
    process.kill(-recordedPid, "SIGTERM");
  } catch {
    try { process.kill(recordedPid, "SIGTERM"); } catch { /* gone */ }
  }
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && isPidAlive(recordedPid)) {
    await new Promise((r) => setTimeout(r, 250));
  }
  if (isPidAlive(recordedPid)) {
    try { process.kill(-recordedPid, "SIGKILL"); } catch { /* gone */ }
    try { process.kill(recordedPid, "SIGKILL"); } catch { /* gone */ }
    await new Promise((r) => setTimeout(r, 500));
    if (isPidAlive(recordedPid)) {
      return { stopped: false, reason: `pid ${recordedPid} still alive after SIGTERM+SIGKILL` };
    }
  }
  try { rmSync(pidPath, { force: true }); } catch { /* best-effort */ }
  clearInstanceRecord(plan.slug);
  return { stopped: true };
}

// Returns the structured `{ stopped, reason? }` from stopInstanceRuntime so
// callers (runDevRestart) can branch on the real outcome rather than a global
// side-channel. Still owns the CLI-surface concerns: lock acquire/release,
// the success/warn log line, and the `process.exitCode = 1` on a
// could-not-confirm stop.
async function runDevStop(argv) {
  rejectTailscaleAuthkeyFlag(argv);
  // `--instance <slug>` selects WHICH instance to stop; without it, the single
  // instance this verb has always stopped (cinatra-cli#261).
  const { repoRoot, plan } = resolveInstanceTarget(argv);

  // This instance's runtime lock so stop cannot race a concurrent start.
  acquireRuntimeLock(plan.slug);
  let stopResult;
  try {
    stopResult = await stopInstanceRuntime(repoRoot, plan);
  } finally {
    releaseRuntimeLock(plan.slug);
  }

  if (stopResult.stopped) {
    console.log(`${plan.label} stopped.`);
  } else {
    // Best-effort + non-destructive — loud warning, not a throw.
    console.warn(`${plan.label}: could not confirm it stopped (${stopResult.reason}). Investigate manually.`);
    process.exitCode = 1;
  }
  return stopResult;
}

async function runDevRestart(argv) {
  // Validate the clean directive BEFORE stopping so a contradictory
  // `--clean --no-clean` fails fast rather than after tearing the server down.
  // `restart --clean` = stop → clean `.next` → start; `restart` (no flag) =
  // stop → auto-clean iff HEAD moved → start (cinatra-cli#105).
  parseNextCleanDirective(argv);
  // cinatra-cli#146: refuse a production-mode checkout BEFORE stopping the server —
  // restart calls stop→start, so guard here too so a prod checkout is not torn down
  // only to then refuse to start. (runDevStart re-checks; the guard is idempotent.)
  const { repoRoot: restartRoot, plan: restartPlan } = resolveInstanceTarget(argv);
  assertHostDevStartAllowed(restartRoot);
  // Branch on the structured stop RESULT, not the global `process.exitCode`
  // side-channel: a restart must NOT start a second instance on top of a
  // possibly-live one (the start would refuse on the not-ours guard anyway,
  // but failing fast here is clearer and not coupled to exit-code convention).
  const stopResult = await runDevStop(argv);
  if (!stopResult.stopped) {
    throw new Error(
      `${restartPlan.label} restart aborted: stop could not be confirmed (${stopResult.reason}).`,
    );
  }
  await runDevStart(argv);
}

// ---------------------------------------------------------------------------
// `cinatra instance <wordpress|drupal> <start|stop>` (cinatra-cli#15).
//
// A thin, explicit affordance over the profile-gated CMS dev containers
// `cinatra doctor` used to instruct operators to start by hand
// (`docker compose --profile wordpress up -d`).
//
// CRITICAL SCOPING (codex review must-fix): every action is scoped to the
// SINGLE named compose service, never to the profile-as-a-whole. In these
// compose files the CMS service NAME equals its profile name ("wordpress" /
// "drupal") and its container is `cinatra-<service>-1` (mirrored by the doctor
// container-name constants above). We must NOT use `docker compose --profile
// <name> down`: Compose's `down` (and an unscoped `--profile <name> down`)
// stops/removes the profiled service AND every service WITHOUT a profile — i.e.
// it would tear down the always-on dev infra (Postgres/Redis/Nango). So:
//   start ->  docker compose -f … -f … --profile <svc> up -d <svc>
//             (the `--profile` flag is required to ENABLE the profile-gated
//              service; the trailing service arg scopes `up` to just it, so
//              already-running infra is untouched and no OTHER profile starts)
//   stop  ->  docker compose -f … -f … rm -sf <svc>
//             (`-s` stop then `-f` force-remove ONLY that one container; no
//              `-v`, so its named volumes — WP/Drupal DB + uploads — survive.
//              A bare service name needs no `--profile` flag for stop/rm.)
//
// Reuses the same compose-invocation shape as `cinatra logs`: checkout resolved
// via getRepoRoot(), the two bundled compose files passed explicitly, stdio
// inherited so compose owns its progress output, compose-availability gated up
// front (honest error, not a raw ENOENT), and a non-zero compose exit reflected
// onto process.exitCode so a failed start/stop is never reported as success.
const DEV_CMS_SERVICES = new Set(["wordpress", "drupal"]);

function composeCmsArgs(service, verb) {
  const base = ["compose", "-f", "docker-compose.yml", "-f", "docker-compose.dev.yml"];
  // start: enable the profile-gated service, then scope `up` to ONLY it.
  // stop: stop + remove ONLY that one named container (volumes preserved).
  return verb === "start"
    ? [...base, "--profile", service, "up", "-d", service]
    : [...base, "rm", "-sf", service];
}

// `service` is the compose service name (also the descriptor mode token); `argv`
// is the legacy rest (argv.slice(2)), whose first token is the start|stop verb.
async function runDevCms(service, argv = []) {
  rejectTailscaleAuthkeyFlag(argv);
  if (!DEV_CMS_SERVICES.has(service)) {
    // Defensive: the dispatcher only routes the two registered services, but
    // keep the guard so a future descriptor mistake fails loud, not silently.
    throw new Error(
      `Unknown 'cinatra instance' CMS target "${service}". Expected: wordpress | drupal.`,
    );
  }
  const verb = String(argv[0] ?? "").trim();
  if (verb !== "start" && verb !== "stop") {
    throw new Error(
      `Unknown 'cinatra instance ${service}' sub-command "${argv[0] ?? ""}". ` +
        `Expected: cinatra instance ${service} <start|stop>.`,
    );
  }
  // Reject any unexpected trailing token (CodeRabbit): the verb is the ONLY
  // accepted argument, so a malformed `instance <svc> start oops` / `--foo` must
  // fail fast rather than silently perform a container action.
  const extra = argv.slice(1).filter((tok) => String(tok ?? "").trim() !== "");
  if (extra.length > 0) {
    throw new Error(
      `Unexpected argument(s) for 'cinatra instance ${service} ${verb}': ${extra.join(" ")}. ` +
        `Expected: cinatra instance ${service} <start|stop>.`,
    );
  }
  if (!isComposeAvailable()) {
    throw new Error(
      "`docker compose` is not available on PATH. Install Docker + the compose plugin, then retry.",
    );
  }
  const repoRoot = getRepoRoot();
  const args = composeCmsArgs(service, verb);
  // `args` already leads with "compose"; prefix only the "docker" binary so the
  // echoed command is the literal invocation (not "docker compose compose …").
  const shownCmd = `docker ${args.join(" ")}`;
  console.log(
    verb === "start"
      ? `Starting the ${service} dev container (${shownCmd}) ...`
      : `Stopping the ${service} dev container (${shownCmd}) ...`,
  );
  const result = spawnSync("docker", args, {
    cwd: repoRoot,
    stdio: ["ignore", "inherit", "inherit"],
  });
  // `result.error` (e.g. ENOENT despite the availability probe) and a non-zero
  // exit both mean compose did not succeed — surface it via the exit code so a
  // failed start/stop is never reported as success.
  const status = result.error ? 1 : (result.status ?? 1);
  if (status !== 0) {
    process.exitCode = status || 1;
    console.error(
      `\`${shownCmd}\` failed (exit ${status}).` + (result.error ? ` ${result.error.message}` : ""),
    );
    return;
  }
  console.log(
    verb === "start"
      ? `${service} dev container started. Re-run \`cinatra doctor\` to verify readiness.`
      : `${service} dev container stopped (container removed; named volumes preserved).`,
  );
}

// ---------------------------------------------------------------------------
// `cinatra instance wayflow start|stop`: the shared WayFlow agent runtime.
//
// Parity with the CMS commands above: the `wayflow` compose service is
// profile-gated (profiles: [wayflow, drupal, wordpress]) and the default dev
// bring-up activates NO profile, so a fresh dev install has no runtime on
// :3010 and every agent run dies with ECONNREFUSED. This command is the
// first-class affordance the doctor and setup output point at.
//
// Two deliberate differences from `runDevCms`:
//
//   1. BRIDGE-TOKEN ENV FIRST. The runtime authenticates its callbacks to the
//      app's /api/llm-bridge with CINATRA_BRIDGE_TOKEN, read from the NARROW
//      generated file docker/wayflow/.wayflow.env (compose `env_file`,
//      `required: false`). A start without that file crash-loops the loader
//      ("FATAL: CINATRA_BRIDGE_TOKEN is unset or empty"). So `start` first runs
//      the checkout's own generator (`node scripts/gen-wayflow-env.mjs
//      --require-bridge-token`, the same call `npm run services` and the demo
//      setup path make) and ABORTS on generator failure: a loud, actionable
//      failure instead of a silently 403ing bridge. A checkout without the
//      generator (older tree) warns and proceeds: compose tolerates the
//      missing env_file and the loader still fails loud on a missing token.
//
//   2. `--build`. The service builds from ./docker/wayflow (no registry
//      image), so `up` must be able to produce the image on first start, and a
//      rebuild after a checkout update must be picked up. `--build` covers
//      both; the docker layer cache makes a no-change rebuild cheap. This is
//      the same build+up shape the agents preflight prescribes for a stale
//      runtime.
//
// The CRITICAL SCOPING rule from `runDevCms` applies unchanged: never
// `--profile wayflow down` (it would also tear down the always-on dev infra);
// start scopes `up` to the single named service, stop is `rm -sf wayflow`
// (named volumes untouched; the service has none anyway; agents are a ro
// bind-mount of ./extensions).
const WAYFLOW_SERVICE = "wayflow";

// cinatra-cli#240 — the endpoint this command PRINTS is DERIVED, never
// hardcoded. `http://localhost:3010` is right for exactly ONE instance: the one
// holding the default port. An isolated instance publishes its runtime on its
// own offset port (the cinatra#2654 clean-install matrix observed `:13010`), so
// the start line pointed that operator at a dead port — or, when a default
// stack was also up, at ANOTHER instance's runtime, which is worse: that
// endpoint answers, so the operator drives the wrong stack and nothing says so.
//
// The port comes from the instance's recorded per-service port map
// (`ports.wayflow[0]`) — the SAME expression the isolated install path resolves
// `WAYFLOW_BASE_URL` from (`install.mjs` `writeIsolatedAppEnv`'s
// `first("wayflow")`), so the endpoint printed here and the endpoint the app
// dials cannot disagree.
const DEFAULT_WAYFLOW_HOST_PORT = 3010;

/**
 * The WayFlow host port a recorded per-service port map publishes, or null.
 *
 * A map that records no `wayflow` entry is NOT evidence of a remapped runtime:
 * the default install's recorded band (`install.mjs` DEFAULT_DEV_HOST_PORTS)
 * legitimately holds no entry for the profile-gated service, and that instance
 * does serve the default port. Only an ALLOCATED band carries one, because only
 * a generated isolated compose shifts it.
 */
function recordedWayflowHostPort(ports) {
  const list = ports?.[WAYFLOW_SERVICE];
  const raw = Array.isArray(list) && list.length > 0 ? list[0] : null;
  const port = Number.parseInt(String(raw ?? ""), 10);
  return Number.isInteger(port) && port > 0 ? port : null;
}

/** The endpoint an instance with this recorded port map serves WayFlow on.
 *  Mirrors the resolution cinatra-cli#231 states on the install tail, so the two
 *  surfaces can never name different endpoints for one instance. */
function wayflowEndpointForRecordedPorts(ports) {
  return `http://localhost:${recordedWayflowHostPort(ports) ?? DEFAULT_WAYFLOW_HOST_PORT}`;
}

/**
 * The endpoint THIS checkout's recorded install publishes.
 *
 * Reads the row through the ONE registry install-dir unwrap (cinatra-cli#230) —
 * the same lookup `wayflowComposeContext` performs, with the same injectable
 * seams — so the command names the compose project it addressed and the
 * endpoint that project serves from ONE recorded row. It is a second, cheap
 * read of that small file rather than a widened `wayflowComposeContext` return,
 * and best-effort by the same contract: a missing or malformed registry must
 * never fail a lifecycle command, so every failure degrades to the default
 * port. A checkout with no recorded install is an unmanaged default checkout
 * and gets that port too — exactly what it got before this fix.
 */
function wayflowEndpointForCheckout(repoRoot, deps = {}) {
  const readRegistry = deps.readRegistry ?? (() => readInstanceRegistrySafe().registry);
  const findByInstallDir = deps.findByInstallDir ?? findInstanceRowByInstallDir;
  let row = null;
  try {
    const registry = readRegistry();
    if (registry && typeof registry === "object") {
      row = findByInstallDir(registry, repoRoot) ?? null;
    }
  } catch {
    row = null;
  }
  return wayflowEndpointForRecordedPorts(row?.ports);
}

// cinatra#2654 — the compose project + files THIS checkout's recorded install
// actually uses. A `-p`-less invocation makes Docker derive the project from the
// directory BASENAME, but a default install now records an explicit
// instance-scoped project and an isolated install records its own generated
// compose file. Addressing the basename therefore forks a SECOND, empty project:
// `wayflow start` would build a container the app never reaches, and the doctor
// would report "no container" for a runtime that is up. Falling back to the
// basename keeps a checkout with no recorded install working exactly as before.
function wayflowComposeContext(repoRoot, deps = {}) {
  const readRegistry =
    deps.readRegistry ??
    (() => {
      const { registry } = readInstanceRegistrySafe();
      return registry;
    });
  const findByInstallDir = deps.findByInstallDir ?? findInstanceRowByInstallDir;
  return resolveRecordedComposeContext({
    repoRoot,
    fallbackProject: effectiveComposeProjectName(repoRoot),
    readRegistry,
    findByInstallDir,
  });
}

// Thin sync wrappers over the registry module. Best-effort by contract: a
// missing or malformed registry must never break a lifecycle command.
function readInstanceRegistrySafe() {
  try {
    return readInstanceRegistryFile(instanceRegistryDefaultPath());
  } catch {
    return { registry: null };
  }
}

// cinatra-cli#230 — `findInstanceByInstallDir` returns the `{ slug, slot }`
// ENVELOPE, not the instance row. #227 wired this adapter straight into
// `resolveRecordedComposeContext`, which reads `.composeProject` off the value
// it receives: on the envelope that is `undefined`, so EVERY recorded install
// fell back to the checkout basename while the resolution still reported
// itself as registry-sourced. Unwrap to the flat slot here, keeping the slug
// on it so callers can name the instance they resolved.
//
// This is the ONE unwrap every install-dir lookup in this file goes through —
// doctor's compose context, the wayflow lifecycle, upgrade-preflight,
// upgrade-major, and refresh's version-ledger capture. Calling the registry's
// finder directly is the bug; call this instead.
function findInstanceRowByInstallDir(registry, installDir) {
  try {
    // UNWRAP (cinatra#2654 D1, round 4, merged with cinatra-cli#230's own fix
    // to the same function). `findInstanceByInstallDir` returns the registry's
    // `{slug, slot}` envelope, but `resolveRecordedComposeContext` reads
    // `composeProject` / `composeFiles` off the ROW — as this function's own
    // name promises. Returning the envelope meant every field read as
    // undefined, so a row that WAS found still fell back to the checkout
    // basename and the base compose pair: `cinatra instance wayflow start`
    // addressed a second, empty project instead of the instance's recorded
    // (for an isolated install, GENERATED) compose — the exact failure the
    // recorded-context lookup was added to prevent. It reported
    // `source: "registry"` while doing it, which is why it went unseen; the
    // unit tests inject a `findByInstallDir` that already returns a bare row.
    // The flat slot alone drops `slug`, which upgrade-preflight, upgrade-major
    // and refresh's version-ledger capture all read off this same return
    // value — so the slug is carried forward onto the unwrapped row rather
    // than discarded with the envelope.
    const hit = instanceRowByInstallDir(registry, installDir);
    if (!hit || typeof hit !== "object") return null;
    const slot = hit.slot && typeof hit.slot === "object" ? hit.slot : hit;
    return { ...slot, slug: slot.slug ?? hit.slug ?? null };
  } catch {
    return null;
  }
}

// cinatra#2654 (round 4) — this `up` must be given the SAME `--env-file
// .env.local` every other bring-up of a recorded stack passes. The compose file
// it ups is the recorded one, and for an ISOLATED instance rendered on a Compose
// that could not preserve `env_file:` (the documented FALLBACK route) the
// wayflow service's bridge token is a `${CINATRA_BRIDGE_TOKEN}` placeholder that
// only `.env.local` resolves. Without the flag compose interpolates it from the
// ambient environment, finds nothing, substitutes the EMPTY STRING, and the
// agent runtime starts tokenless — the exact crash loop this issue fixed,
// re-introduced by the one command an operator runs to bring the runtime back.
// The default (non-isolated) compose needs it for the same reason
// (cinatra-cli#144: `${NANGO_ENCRYPTION_KEY}` and friends carry no default).
// Passed on BOTH verbs so `rm` addresses a document interpolated identically to
// the one `up` created.
function composeWayflowArgs(verb, { project = null, composeFiles = null, envFile = null } = {}) {
  const files = composeFiles && composeFiles.length
    ? composeFiles
    : ["docker-compose.yml", "docker-compose.dev.yml"];
  // `--env-file`/`-p`/`-f`/`--profile` are top-level compose flags (before the
  // subcommand), mirroring install.mjs' `composeArgsFor`.
  const base = [
    "compose",
    ...(envFile ? ["--env-file", envFile] : []),
    ...(project ? ["-p", project] : []),
    ...files.flatMap((f) => ["-f", f]),
  ];
  return verb === "start"
    ? [...base, "--profile", WAYFLOW_PROFILE, "up", "-d", "--build", WAYFLOW_SERVICE]
    : [...base, "rm", "-sf", WAYFLOW_SERVICE];
}

// Regenerate docker/wayflow/.wayflow.env from .env.local via the checkout's
// generator. Returns true when the start may proceed (generated OK, or the
// generator does not exist in this checkout), false when the generator exists
// and failed; the caller must abort the start. Seams (`spawnImpl`,
// `existsImpl`) are injectable for hermetic tests.
function ensureWayflowBridgeEnv(
  repoRoot,
  { spawnImpl = spawnSync, existsImpl = existsSync } = {},
) {
  const generator = path.join(repoRoot, "scripts", "gen-wayflow-env.mjs");
  if (!existsImpl(generator)) {
    console.warn(
      "scripts/gen-wayflow-env.mjs not found in this checkout; starting wayflow without " +
        "regenerating docker/wayflow/.wayflow.env. If agent replies stay empty, the bridge " +
        "token is missing; update the checkout and re-run `cinatra instance wayflow start`.",
    );
    return true;
  }
  console.log(
    "Provisioning the WayFlow bridge-token env (docker/wayflow/.wayflow.env) from .env.local ...",
  );
  const result = spawnImpl(process.execPath, [generator, "--require-bridge-token"], {
    cwd: repoRoot,
    stdio: ["ignore", "inherit", "inherit"],
  });
  const status = result.error ? 1 : (result.status ?? 1);
  if (status !== 0) {
    console.error(
      `gen-wayflow-env.mjs failed (exit ${status}).` +
        (result.error ? ` ${result.error.message}` : "") +
        " The wayflow start was NOT attempted: without CINATRA_BRIDGE_TOKEN the runtime " +
        "crash-loops. Fix .env.local (run `cinatra install` / `pnpm services` once), then retry.",
    );
    return false;
  }
  return true;
}

/**
 * cinatra#2654 (round 5) — `instance wayflow start` is the documented hand-start
 * for a runtime the install did not start (`--no-wayflow`), or one an operator
 * is restarting. On the FALLBACK compose-render route (this Docker Compose has
 * no `config --no-env-resolution` — `install.mjs`'s `resolveIsolatedComposeConfig`,
 * "the ONE resolution the isolated paths use, and the one place that decides
 * which env-file route this Compose can give us") an install rendered under
 * `--no-wayflow` never got a bridge-token route baked into the recorded
 * compose at all: reference preservation on the PRESERVING route is generic —
 * driven by the compose SOURCE, not the flag — but the fallback route's
 * `environment:` placeholder is explicitly gated on `wayflow` being in scope
 * at RENDER time (`install-isolation.mjs`'s `composeEnvWiringGaps`, arm (2)).
 * So a `--no-wayflow` FALLBACK install's `wayflow` service carries neither an
 * `env_file:` reference nor a token value, and `--env-file .env.local` at `up`
 * time can only supply a placeholder that is ALREADY there — it cannot restore
 * a directive the render never wrote.
 *
 * Detects that state HONESTLY and reuses the existing machinery rather than
 * inventing a parallel detector: the same wiring-gap check
 * `assertGeneratedEnvWiring` asserts at generation time
 * (`composeEnvWiringGaps`), run here against the RECORDED document — but
 * NEVER gated on the live Compose engine's capability (cinatra#2654 round-5
 * review, codex convergence). The live probe answers what a render started
 * NOW would produce; it says nothing about which route the document ON DISK
 * actually took, possibly at an earlier `cinatra install` against a
 * different Compose version, so classifying the recorded document by it
 * misclassifies an already-healthy document across an engine change. Instead
 * the check runs the invariant under BOTH possible interpretations of the
 * document and treats it as already wired if EITHER one finds nothing
 * missing — the route-agnostic, file-shape-only answer. Regeneration runs
 * ONLY when NEITHER interpretation is satisfied: a preserving-route install
 * (the `env_file:` reference is always present, whatever the wayflow flag
 * was) and a fallback install that already carries its placeholder (wayflow
 * was in scope when it was rendered) are both no-ops here, so today's
 * behavior is unchanged for every install this bug does not reach.
 *
 * `wayflow: true` is passed EXPLICITLY, never left to the regenerator's
 * default — this command IS the act of turning the runtime on, so demanding
 * the token route is what it must do. Contrast the `instance a2a` self-heal,
 * which now threads the install's RECORDED WayFlow choice instead
 * (`recordedWayflowChoice(row)` — cinatra#2654 round-6 review, BLOCKING B):
 * that instance may never have asked to run wayflow at all, and the old
 * `wayflow = true` default there demanded a route a `--no-wayflow` install
 * never needed. Here the explicit `true` is not a default threaded blindly; it
 * is what the command means.
 *
 * A non-isolated row (default/attach/external/co-use), or one with no on-disk
 * generated compose to read, skips the whole detection — not merely a no-op.
 *
 * `.env.local` is reconciled against the effective port map through the install
 * path's own `writeIsolatedAppEnv` before the caller's `up` runs — on EVERY
 * start, not only behind a regeneration, and writing only keys the file already
 * carries plus the one credential-free key whose ABSENCE is itself the leak. See
 * `repointEnv` below (cinatra#2654 round-6 review BLOCKING A, round-7 review
 * BLOCKING A + B, round-8 review BLOCKING 2).
 *
 * That effective map is the map the FILE this start is about to bring up
 * PUBLISHES, never the recorded row — and when the two genuinely disagree this
 * REFUSES rather than adopting either. See `convergedPorts` below (round-8
 * review, BLOCKING 1).
 *
 * A row that recorded the install's `--no-wayflow` opt-out has it CLEARED here:
 * this command is the act of turning the runtime on (round-7 review, NB1).
 *
 * `ports` is that effective map on both arms that read a compose document, so
 * the caller can re-gate on it immediately before the `up` (round-8 review).
 *
 * @returns {Promise<{ regenerated: boolean, reason: string, skipped?: string|null,
 *                     ports?: object|null, envRepointed?: boolean, repointed?: string }>}
 */
async function reconcileIsolatedWayflowRoute({ repoRoot, composeFiles, row, log = console.log, deps = {} } = {}) {
  const isolatedFilename = deps.ISOLATED_COMPOSE_FILENAME ?? ISOLATED_COMPOSE_FILENAME;

  /**
   * cinatra#2654 (round 7 review, NB1) — this command TURNS THE RUNTIME ON, so a
   * row still recording the install's `--no-wayflow` opt-out is now recording
   * something untrue. Left there, the LATER `instance a2a` self-heal reads it
   * (`recordedWayflowChoice`) and skips demanding the bridge-token route for an
   * instance that runs the runtime — the exact assertion this command re-derives
   * the compose to satisfy. Recorded at the point the command changes it,
   * through the install path's own IDENTITY-CHECKED writer.
   *
   * Called on EVERY path this reconcile RETURNS from (round-7 codex
   * convergence, rounds 1 and 2): the caller's `up` proceeds whether the route
   * was repaired, needed no repair, or could not be read at all, so a row left
   * claiming the opt-out on any of those would mislead the self-heal exactly as
   * before. It is deliberately NOT called ahead of the regeneration: a
   * regeneration that THROWS aborts the command without starting anything, and
   * an aborted start must not leave the row claiming a runtime this run never
   * provisioned.
   *
   * A row that never opted out is left completely alone — no lock, no registry
   * write, not even the `install.mjs` import.
   */
  const clearRecordedOptOut = async () => {
    if (!row || recordedWayflowChoice(row) !== false) return;
    const installMod = await import("./install.mjs");
    const record = deps.recordWayflowChoiceOnRow ?? installMod.recordWayflowChoiceOnRow;
    await record({ row, wayflow: true, log, deps });
  };

  // cinatra#2654 (round-8 review, the "every return arm" overstatement): the
  // NOT-ISOLATED return is a return arm too, and the `up` runs after it exactly
  // as it does after the others. A default/attach/external/co-use row can carry
  // the install's recorded `--no-wayflow` opt-out just as an isolated one can —
  // `persistRecordedWayflowChoice` records the choice on whatever row the
  // install wrote, not only on isolated rows — and this command is still the act
  // of turning that runtime on. A checkout with NO row at all has nothing to
  // clear, which `clearRecordedOptOut` answers by itself.
  if (!row || !Array.isArray(composeFiles) || !composeFiles.includes(isolatedFilename)) {
    await clearRecordedOptOut();
    return { regenerated: false, reason: "not-isolated" };
  }
  const existsImpl = deps.existsSync ?? existsSync;
  const isoPath = path.join(repoRoot, isolatedFilename);

  if (!existsImpl(isoPath)) {
    await clearRecordedOptOut();
    return { regenerated: false, reason: "absent" };
  }

  const readFileImpl = deps.readFileSync ?? readFileSync;
  const parseDoc = deps.parseIsolatedComposeDoc ?? parseIsolatedComposeDoc;
  /** Read + parse the recorded compose AS IT STANDS. Null when either fails. */
  const readComposeDoc = () => {
    try {
      return parseDoc(readFileImpl(isoPath, "utf8"));
    } catch {
      return null;
    }
  };
  const doc = readComposeDoc();
  // Cannot parse it → cannot tell. This leaves whatever `docker compose up`
  // already does with an unparseable file UNCHANGED — this fix targets the
  // diagnosed fallback+--no-wayflow chain, not a corrupted checkout; the
  // in-place regenerator's own operator-edits policy is the right place for
  // that, and it already runs on every OTHER recorded-compose reconcile path.
  //
  // cinatra#2654 round-6 review, NB2 (considered, deliberately NOT unified with
  // `isGeneratedComposeShape` in install.mjs): the two guards answer DIFFERENT
  // questions. That one asks "is this a CLI-generated document I can diff the
  // re-render against", so it also demands a `services` map. This one asks only
  // "can I read the file at all", and a document with no `services` map must
  // keep FALLING THROUGH to the regeneration below — a compose that declares no
  // wayflow service is exactly the legacy shape the round-2 fix exists to
  // repair, and adopting the stricter predicate here would turn that repair
  // back into a silent no-op. An array document differs only in spelling: it
  // has no `services` either, so it reaches the same regeneration by the same
  // route. Unifying them would cost behaviour, not buy it.
  //
  // cinatra#2654 (round 7 review, C) — failing open is the right behaviour and
  // the WRONG silence. `parseIsolatedComposeDoc` also returns null for a
  // hand-written YAML compose (it reads the CLI's own JSON-shaped output), so an
  // operator-edited file reaches this line, the check is skipped, and the `up`
  // two steps later starts whatever that file declares — including a `wayflow`
  // service carrying no bridge token, which crash-loops with no explanation of
  // why THIS command did not repair it. Say so, loudly, before the `up`.
  if (!doc || typeof doc !== "object") {
    log(
      `  ⚠ Could not read ${path.join(repoRoot, isolatedFilename)} as a cinatra-generated compose document ` +
        `(hand-edited or hand-written YAML is not re-derivable). SKIPPING the WayFlow bridge-token check: if that ` +
        `file's "${WAYFLOW_SERVICE_NAME}" service carries no ${WAYFLOW_TOKEN_KEY} route, the runtime this start ` +
        `is about to launch will come up WITHOUT a token and crash-loop. Re-run \`cinatra install\` on this ` +
        `checkout to have the CLI re-derive the file, or restore the generated compose from the install.`,
    );
    await clearRecordedOptOut();
    return { regenerated: false, reason: "unparseable" };
  }

  // cinatra#2654 round-5 review (codex convergence): do NOT classify the
  // RECORDED document by the LIVE Compose engine's capability. The live probe
  // answers what a render started NOW would produce; it says nothing about
  // which route the document ON DISK actually took, possibly at an earlier
  // `cinatra install` against a different Compose version. Gating the gap
  // check on it misclassified an already-healthy document whenever the
  // engine changed since install (or the probe transiently failed) —
  // "preserving doc, engine downgraded" and "fallback doc, engine upgraded"
  // both read as a gap that is not really there, turning the promised no-op
  // into an unwanted regeneration or refusal.
  //
  // Ask the SAME invariant `assertGeneratedEnvWiring` runs under BOTH
  // possible interpretations of the document instead: it already carries a
  // working route if EITHER reading finds nothing missing. That is the
  // route-agnostic, file-shape-only answer to "is this document already
  // wired" — no live dependency, and no probe subprocess, in the common case
  // where nothing needs to change.
  //
  // cinatra#2654 round-5 review (codex convergence, round 2): the wayflow
  // ARM of `composeEnvWiringGaps` only runs when `services.wayflow` exists
  // and is an object (install-isolation.mjs's own guard) — a document with
  // no `wayflow` service AT ALL (a LEGACY recorded compose predating
  // cinatra-cli#113's profile-gated-service baking; `isolated-endpoint-
  // offset.test.mjs`'s own fixtures carry exactly this shape) produces NO
  // gap under EITHER interpretation, and would have read as "already wired"
  // — the opposite of true, since a document with no route for a service
  // that is not even IN it plainly needs re-deriving. Checked explicitly,
  // ahead of and independent from the two interpretations.
  const wayflowSvc = doc.services && typeof doc.services === "object" ? doc.services[WAYFLOW_SERVICE_NAME] : undefined;
  const wayflowServicePresent = !!wayflowSvc && typeof wayflowSvc === "object" && !Array.isArray(wayflowSvc);

  const wiringGaps = deps.composeEnvWiringGaps ?? composeEnvWiringGaps;
  const wayflowGapsAs = (envFilesPreserved) =>
    wiringGaps(doc, {
      wayflowEnvFilePath: path.join(repoRoot, WAYFLOW_ENV_FILE),
      wayflow: true,
      envFilesPreserved,
      baseDir: repoRoot,
    }).filter((g) => g.includes(`"${WAYFLOW_SERVICE_NAME}"`));
  const alreadyWired =
    wayflowServicePresent && (wayflowGapsAs(true).length === 0 || wayflowGapsAs(false).length === 0);

  /**
   * cinatra#2654 (round 7 review, BLOCKING B) — the recovery is NOT atomic, so
   * the env re-point is idempotent and runs on EVERY start rather than only
   * behind a regeneration.
   *
   * The regenerator persists the compose file AND the enlarged port map on the
   * registry row durably; the `.env.local` re-point happens after it. A crash
   * (or a `^C`) in that window leaves an install whose compose and row are
   * already REPAIRED while the env file still names the old port — and the next
   * `instance wayflow start` reads that repaired compose, answers
   * "already-wired", and returns before ever reaching the re-point. The stale
   * env then survives every subsequent start: the app keeps dialling the
   * DEFAULT :3010 (a dead port, or worse, another instance's runtime) forever.
   *
   * So the recorded map and the env file are reconciled on every start. What it
   * may write is deliberately narrow (BLOCKING A, `writeIsolatedAppEnv`'s
   * `restricted` mode): a key the env file already CARRIES is re-pointed at the
   * port the file publishes, and a key it does not carry is written only for
   * `wayflow`, whose absence IS the leak this repair exists to close. A repair
   * never invents a connection string the operator did not have — for a key they
   * rely on the runtime's own default for, a synthesized URL would carry no
   * credentials and break it.
   */
  const repointEnv = async (effectivePorts, { appKeys = false } = {}) => {
    const none = { envRepointed: false, repointed: "" };
    if (!effectivePorts || typeof effectivePorts !== "object") return none;
    // `writeIsolatedAppEnv` is a silent no-op without the file; skip the import too.
    if (!existsImpl(path.join(repoRoot, ".env.local"))) return none;
    const install = await import("./install.mjs");
    const repoint = deps.writeIsolatedAppEnv ?? install.writeIsolatedAppEnv;
    const written = repoint({
      targetDir: repoRoot,
      // cinatra#2654 (round-9 review, BLOCKING 1) — the app-identity keys belong
      // to an APP move, and the ONLY thing on this route that can move the app is
      // this run's OWN re-derive. So the caller decides (`appKeys`), and it says
      // yes on exactly one arm: the regeneration below, whose enlarged map IS the
      // install path's full re-point reached through this command. The
      // every-start verify says no.
      //
      // Round 8 handed that decision to the writer, keyed on a per-service
      // `movedServices` set — and in the SAME commit that set became FILE-vs-ROW
      // (see `convergedPorts`), so it was non-empty exactly when the row lagged
      // the file for any service. That is the crash-window state this repair
      // exists for: an infra-only lag then rewrote `PORT`, `BETTER_AUTH_URL` and
      // `NEXT_PUBLIC_BETTER_AUTH_URL` on a start where nothing about the app had
      // moved, from the RECORDED row — the source this same commit ruled may not
      // decide the map, and with no file to check it against, since the app is
      // not a compose service. The recorded `appPort` describes the app, not the
      // port map, and rewriting an operator's PORT on every start of an install
      // nothing moved is not a repair.
      //
      // A FILE-vs-ROW set may not license the rewrite: a lag this run did not
      // produce says nothing about the app (round-9 codex convergence). The
      // caller compares the map BEFORE its re-derive with the map AFTER it,
      // which is the only reading of "the app's own install moved" this route
      // has. So this call site computes no such set at all any more — it passes
      // the mode marker the writer actually reads (round-10 review, NB 1): the
      // set was dead compute under a comment that still explained the decision
      // role this commit's predecessor removed, which is how the round-9 blocker
      // came to be written in the first place.
      appPort: appKeys ? (row.appPort ?? null) : null,
      ports: effectivePorts,
      log,
      restricted: true,
    });
    return { envRepointed: !!written, repointed: (written && written.remapped) || "" };
  };

  /**
   * cinatra#2654 (round-9 review, NB 4) — the OFFSET this run speaks, tracked the
   * way the install path tracks it (`reconvergeIsolated`, src/install.mjs): the
   * recorded one until a regeneration DERIVES and PERSISTS a different one, and
   * that one afterwards. The gates read it to explain a divergence ("its band
   * offset also moved"), so a legacy row that carried none, repaired by the
   * re-derive below, would otherwise leave every later gate — this reconcile's
   * own second gate and the caller's last one before the `up` — judging with an
   * offset this run has already replaced. Stricter, and fail-closed, but it
   * reads an in-band gain as a disagreement; the install path does not, and the
   * two run the same function on the same file.
   */
  let effectiveOffset = Number.isInteger(row.offset) && row.offset > 0 ? row.offset : null;

  /**
   * cinatra#2654 (round-8 review, BLOCKING 1) — the map this command SPEAKS is
   * the map the FILE it is about to bring up publishes, never the recorded row.
   *
   * The re-point above rewrites the operator's `.env.local`. Handed the ROW, it
   * rewrites a CORRECT env to ports the `up` will not publish whenever the row
   * lags the file — which is not hypothetical: the regenerator's own
   * concurrent-row-move abort raises AFTER the compose was written
   * (`composeFileMayBeRewritten`), and a hand-edited generated compose is never
   * regenerated by the already-wired arm at all. That is the exact defect this
   * PR exists to remove, produced by the repair. The rule the repo already
   * states for the install path is the rule here (`reconvergeIsolated`,
   * src/install.mjs): "the ports this re-converge speaks are the ports the file
   * it is about to bring up publishes — never a recorded map that lags it".
   *
   * So the effective map is derived from the PARSED document, through the
   * install path's own `effectiveIsolatedPortsFromDoc` — one spelling of the
   * interpolated-port semantics, not two: a service the file publishes
   * statically is the file's, a service whose published port defers to a `${VAR}`
   * falls back per-service to the row, and a service absent from the file is
   * absent from the map.
   *
   * And when the two genuinely DISAGREE — a shared service publishing a port the
   * row does not hold — this REFUSES, through the same
   * `assertIsolatedPortsConverge` every other isolated route runs, before
   * anything is written. Adopting the file's port silently could launch this
   * stack onto a port another instance owns; adopting the ROW's is the defect
   * above. The refusal names the service, both ports and the three recoveries.
   * It runs BEFORE the env write, the row write and the `up`, so its promise
   * ("nothing was started, and nothing was changed") holds — which is also why
   * this reconcile does not repair the row here: a write is the one thing the
   * pre-mutation gate may not do, and the lagging row is corrected by the
   * install path (`persistIsolatedPortRepair`) on the next `cinatra install`.
   *
   * ORDER, for the same reason the install path states it (`reconvergeIsolated`,
   * cinatra-cli#237 round-2 finding 3): the gate runs on the document EXACTLY as
   * it stands, BEFORE the regeneration below. The in-place regeneration rewrites
   * the compose file AND the registry row, and it re-derives the ports from the
   * checkout at the RECORDED offset — so a regeneration allowed to run first
   * could rewrite an operator's divergent port away entirely, masking the
   * disagreement so the abort never fired, and any refusal AFTER it would be
   * claiming "nothing was changed" about a file and a row it had already
   * written. It then runs a SECOND time on the re-read file, which is the
   * belt-and-braces gate `persistIsolatedPortRepair` runs for the same reason.
   *
   * The refusal SAYS so precisely (round-8 codex convergence, round 2). This
   * command re-provisions the bridge-token env file before the reconcile
   * (`ensureWayflowBridgeEnv`, so the re-derive can see it), so the gate's
   * default promise — "nothing was changed" — would be an overstatement here by
   * one file. That file is idempotent, belongs to this checkout alone and holds
   * no port; the clause below names what the refusal really guarantees instead
   * of claiming more than this command has earned.
   */
  const convergedPorts = async (docNow, fallbackPorts) => {
    const install = await import("./install.mjs");
    const fromDoc = deps.effectiveIsolatedPortsFromDoc ?? install.effectiveIsolatedPortsFromDoc;
    const converge = deps.assertIsolatedPortsConverge ?? install.assertIsolatedPortsConverge;
    const base = fallbackPorts && typeof fallbackPorts === "object" ? fallbackPorts : (row.ports ?? {});
    const effective = docNow ? fromDoc(docNow, base) : base;
    converge({
      slug: row.slug,
      recordedPorts: row.ports ?? {},
      ports: effective,
      composeProject: row.composeProject,
      registryPath: deps.instanceRegistryPath,
      offset: effectiveOffset,
      unchangedClause:
        `Nothing was started, and nothing about this instance's ports was changed: not ` +
        `${isolatedFilename}, not its registry row, not .env.local. (This command re-provisions this ` +
        `checkout's ${WAYFLOW_ENV_FILE} before it checks; that file holds the bridge token and no ports.)`,
    });
    return effective;
  };

  // The PRE-MUTATION gate, on the document as it stands: it must clear before
  // the regeneration below is allowed to rewrite the very file it judges.
  const preRepairPorts = await convergedPorts(doc, row.ports ?? {});

  if (alreadyWired) {
    // The every-start VERIFY: no regeneration ran, so nothing about the app can
    // have moved, so the app-identity keys are out of scope (round-9 review,
    // BLOCKING 1). The infra keys are decided as before, by what the file
    // publishes and what the env already carries.
    const env = await repointEnv(preRepairPorts);
    await clearRecordedOptOut();
    return {
      regenerated: false,
      reason: "already-wired",
      ports: preRepairPorts,
      offset: effectiveOffset,
      ...env,
    };
  }

  log(
    `  ↻ The recorded ${isolatedFilename} carries no WayFlow bridge-token route for "${WAYFLOW_SERVICE_NAME}" ` +
      "under EITHER render route — re-deriving it now that `instance wayflow start` is turning the runtime on.",
  );
  const regenerate =
    deps.regenerateIsolatedCompose ?? (await import("./install.mjs")).regenerateIsolatedCompose;
  const regen = await regenerate({ targetDir: repoRoot, row, log, wayflow: true, deps });

  // cinatra#2654 (round 6, BLOCKING A) — a regeneration can ENLARGE the port
  // map, and the app must be re-pointed at what it enlarged it to.
  //
  // The legacy case this repair exists for is a recorded compose with NO
  // `wayflow` service at all (pre-cinatra-cli#113 profile-gated-service baking).
  // Re-deriving it ADDS that service, on this instance's ISOLATED host port
  // (`3010 + offset`), and `regenerateIsolatedComposeInPlace` persists the
  // enlarged map to the registry row. `.env.local`, however, still names the
  // DEFAULT `:3010` in WAYFLOW_BASE_URL — the file was written when the map
  // held no wayflow entry, so the install's own re-point had nothing to write.
  // The `up` two steps below then starts the runtime on the remapped port while
  // the app dials the default one: a dead port, or — with a default stack also
  // running — ANOTHER instance's runtime, which is the worse failure because it
  // answers. That is cinatra-cli#231's defect, reached through this command.
  //
  // The install path closes it by re-pointing `.env.local` from the EFFECTIVE
  // port map (`writeIsolatedAppEnv`, src/install.mjs). This runs the SAME
  // writer, on the same map, so the two routes cannot disagree — and only when
  // the map actually MOVED, so the common "regenerated, nothing changed"
  // reconcile still leaves the operator's env file untouched.
  const regenPorts = regen.regenerated && regen.ports && typeof regen.ports === "object" ? regen.ports : null;
  // `envRepointed` is what the writer DID, never what we asked it to do
  // (round-6 codex convergence): a checkout with no `.env.local` is a silent
  // no-op inside `writeIsolatedAppEnv`, and reporting a re-point that never
  // happened is the same shape of false success this issue exists to remove.
  // A regeneration that did not move the map still goes through the same
  // reconcile as a start with no regeneration at all (BLOCKING B) — which is
  // why it is one call on one effective map, not two spellings of the rule.
  //
  // cinatra#2654 (round-8 review, BLOCKING 1): re-READ the file the regeneration
  // just wrote and speak what IT publishes, rather than the map the regenerator
  // reports (or, when it validly SKIPPED, the recorded row — the lagging-row
  // case in full). Same rule, same helper and same refusal as the already-wired
  // arm above; the regenerator's map only answers for what the re-read cannot.
  // The offset a regeneration DERIVED and persisted this run supersedes the
  // recorded one for every gate after it, exactly as on the install path
  // (`reconvergeIsolated`, src/install.mjs — round-9 review, NB 4).
  if (regen.regenerated && Number.isInteger(regen.offset) && regen.offset > 0) effectiveOffset = regen.offset;
  const ports = await convergedPorts(readComposeDoc(), regenPorts ?? preRepairPorts);
  // The app keys belong to a re-derive that actually MOVED this install's map:
  // the enlarged map is the one thing on this route that can leave the app's own
  // keys behind, and it is the install path's own full re-point reached through
  // this command (round-9 review, BLOCKING 1).
  //
  // The comparison is BEFORE-vs-AFTER the re-derive, on the two maps the FILE
  // published, and never the file against the ROW (round-9 codex convergence):
  // a row that already lagged on some unrelated service describes a state this
  // run did not create, and reading it as a move rewrites the operator's app
  // keys for a regeneration that moved nothing — the round-8 defect, narrowed to
  // this arm rather than removed from it.
  const sameMaps = deps.samePortMaps ?? (await import("./install.mjs")).samePortMaps;
  const regenMovedMap = !!regen.regenerated && !sameMaps(preRepairPorts ?? {}, ports ?? {});
  const env = await repointEnv(ports, { appKeys: regenMovedMap });
  await clearRecordedOptOut();
  return {
    regenerated: !!regen.regenerated,
    skipped: regen.skipped ?? null,
    reason: "route-repaired",
    ports,
    offset: effectiveOffset,
    ...env,
  };
}

// `argv` is the legacy rest (argv.slice(2)); its first token is the start|stop verb.
//
// `deps` is the test seam (cinatra#2654 round-9 review, NB 2): the four
// boundaries this command crosses before the `up` — the compose-availability
// probe, the checkout root, the bridge-token provisioning and the route
// reconcile — plus the launch itself. It exists so the LAST gate before the `up`
// can be exercised BEHAVIOURALLY: a test lets the REAL reconcile run, rewrites
// the compose file inside the window that reconcile opened, and asserts this
// command then refuses to launch. Pinning that gate by source-text ordering
// alone left a later arm change free to stop returning a map and silently
// disable it with every test still green. Production passes nothing.
// ---------------------------------------------------------------------------
// `cinatra instance wayflow start|stop --instance <name>` (cinatra-cli#260):
// ONE agent-runtime container for ONE instance.
//
// The shared verb below manages the ONE runtime a checkout's own stack owns. An
// operator running several isolated instances side by side on one machine — an
// install pointed at a database, a cache and a connection service it does not
// own starts no runtime at all — needs something else: a runtime per instance,
// on a port they name, under a name that cannot collide with the instance next
// to it, calling back to that instance's own app address.
//
// It renders the checkout's EXISTING runtime compose template rather than a
// second one of its own, and brings up the single runtime service of a project
// named after the instance. Three things make it safe to run beside anything
// else already on the machine:
//
//   1. NOTHING ELSE IS TOUCHED. Every argument list names this instance's own
//      project or its own container: `up` is scoped to the one service, and the
//      stop stops and removes that one container by name.
//   2. THE CREDENTIALS TRAVEL THE WAY THEY ALREADY DO. The bridge token and the
//      context attest key (cinatra-cli#281) are read from the instance's own
//      environment file by key and handed to the launch through the launch
//      environment, exactly as the per-clone road hands them over; the rendered
//      document keeps only the `${…}` references compose resolves at exec time
//      — the template's own for the token, and one this verb adds beside it
//      for the key, which the template does not name. No value reaches an
//      argument list, the output, or a file this verb writes. The runtime is
//      published on this machine's loopback unless `--bind` names another
//      address.
//   3. IT IS HEALTH-GATED AT BOTH ENDS. The verb returns only once the runtime
//      answers on the port it published AND the container itself can reach the
//      app — the second question asked INSIDE the container, because that is
//      the only place the answer is true, with `node` and else `python3`,
//      whichever the image carries. A container that cannot reach the app is a
//      runtime whose every agent run fails at its first call, discovered late
//      and by whoever was trying to use the instance, so the refusal NAMES THE
//      CALLBACK ADDRESS.
//
// Re-running it against a healthy container writes nothing and returns — and
// "healthy" is both halves: the container answers AND it was launched from the
// document this invocation would write. A container answering on the port asked
// for says nothing about the address it calls the app BACK on, so a changed
// `--app-url` must not read as "nothing to do".
async function runInstanceWayflow(verb, argv = [], deps = {}) {
  // The argument list is judged before anything is read or resolved, so a
  // malformed invocation never depends on where it was run.
  const flags = parseInstanceRuntimeFlags(argv);
  const repoRoot = (deps.getRepoRoot ?? getRepoRoot)();
  const envPath = path.join(repoRoot, ".env.local");
  const env = (deps.readEnvFile ?? parseEnvFile)(envPath) ?? {};
  const plan = resolveInstanceRuntimePlan({ verb, flags, env, repoRoot, home: deps.home });

  const log = deps.log ?? console.log;
  const spawn = deps.spawnSync ?? spawnSync;
  const probe = deps.probeHttp ?? probeHttp;
  const readFile = deps.readFileSync ?? readFileSync;
  const exists = deps.existsSync ?? existsSync;
  const homeOpts = deps.home === undefined ? undefined : { home: deps.home };

  /** What the LAST start of this instance wrote, or "" when it wrote nothing. */
  const writtenCompose = () => {
    try {
      return exists(plan.composePath) ? readFile(plan.composePath, "utf8") : "";
    } catch {
      return "";
    }
  };

  if (!(deps.isComposeAvailable ?? isComposeAvailable)()) {
    throw new Error(
      "`docker compose` is not available on PATH. Install Docker + the compose plugin, then retry.",
    );
  }

  // Every docker call this verb makes is BOUNDED, the same discipline the rest
  // of this file's docker calls carry: a wedged daemon must fail the command,
  // not hang it. The graceful stop is given its own grace period on top of the
  // `-t` it asks docker for, and the in-container probe the bound its own
  // `AbortSignal` already carries.
  const stopTimeoutMs = INSTANCE_RUNTIME_STOP_TIMEOUT_SECONDS * 1_000 + DOCKER_CLI_PROBE_TIMEOUT_MS;
  const probeTimeoutMs = INSTANCE_RUNTIME_CALLBACK_PROBE_TIMEOUT_MS + DOCKER_CLI_PROBE_TIMEOUT_MS;

  /** What the machine says about THIS instance's container right now. */
  const readState = () =>
    parseRuntimeContainerState(
      spawn("docker", dockerRuntimeInspectArgs(plan), {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: DOCKER_CLI_PROBE_TIMEOUT_MS,
      }),
    );

  /** Take that one container down: gracefully when it runs, then remove it.
   *  The REMOVAL's own answer is read and returned — a removal that failed
   *  must never be reported as one that happened, and must never be followed
   *  by a launch that will collide with what is still there. */
  const removeContainer = (state) => {
    if (state.running) {
      spawn("docker", dockerRuntimeStopArgs(plan), {
        stdio: ["ignore", "ignore", "inherit"],
        timeout: stopTimeoutMs,
      });
    }
    const removed = spawn("docker", dockerRuntimeRemoveArgs(plan), {
      stdio: ["ignore", "ignore", "inherit"],
      timeout: DOCKER_CLI_PROBE_TIMEOUT_MS,
    });
    return !removed?.error && (removed?.status ?? 1) === 0;
  };

  /** A container found under a name the operator CHOSE is stopped or removed
   *  only when its own labels say it is this instance's: that name could be
   *  any container's on this machine, and this command touches its own alone.
   *  The derived name is this instance's by construction and is not asked. */
  const assertOwnContainer = () => {
    if (!containerNameIsChosen(plan)) return;
    const labels = spawn("docker", dockerContainerProjectArgs(plan), {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: DOCKER_CLI_PROBE_TIMEOUT_MS,
    });
    if (!containerBelongsToInstance(plan, labels)) throw new Error(foreignContainerMessage(plan));
  };

  /** The refusal when that removal did not happen. */
  const removalFailed = () =>
    new Error(
      `Instance "${plan.slug}": the agent runtime container ${plan.container} could not be ` +
        `removed (docker's own words are above). Nothing else on this machine was touched. ` +
        `Remove it by hand with \`docker rm -f ${plan.container}\`, then re-run this command.`,
    );

  if (verb === "stop") {
    // THE NAME THE START RECORDED, not one re-derived now. A start given
    // `--container <name>` wrote that name into the document it launched from,
    // and stopping the derived name instead would stop nothing while reporting
    // that there was nothing to stop. With no document — nothing was ever
    // started here, or it was started by an older build — the derivation stands,
    // because that is the name compose itself would have given the service.
    plan.container = recordedContainerName(writtenCompose(), plan.container);
    const state = readState();
    if (!state.present) {
      log(
        `Instance "${plan.slug}": there is no agent runtime container named ${plan.container} — ` +
          `nothing to stop.`,
      );
      return;
    }
    assertOwnContainer();
    if (!removeContainer(state)) throw removalFailed();
    log(
      `Instance "${plan.slug}": agent runtime container ${plan.container} removed; nothing else on ` +
        `this machine was touched. Agent runs for this instance fail with ECONNREFUSED until it is ` +
        `started again.`,
    );
    return;
  }

  // The template is the cheapest thing that can be missing, and the document
  // the idempotence check below compares against is rendered FROM it, so it is
  // read before any container is touched.
  const templatePath = path.join(repoRoot, "docker", "wayflow", "compose.clone.template.yml");
  if (!exists(templatePath)) {
    throw new Error(
      `Per-clone compose template missing at ${templatePath}. Is the clone runtime template present?`,
    );
  }

  /** What THIS start says in the rendered document beyond the template: the
   *  interface the runtime port is published on and the attest key's
   *  reference on every start, and the callback, the image and the
   *  container's name when the operator named them. */
  const ownDocument = (rendered) => instanceRuntimeComposeDocument(rendered, plan);

  /** The document this invocation WOULD write, without writing it. */
  const wantedCompose = () =>
    ownDocument(
      renderComposeTemplateText(readFile(templatePath, "utf8"), instanceRuntimeTemplateVars(plan)),
    );

  // A document this start could not write is refused NOW, before any container
  // is looked at, let alone touched.
  wantedCompose();

  /** Is the document the running container was launched from the one this
   *  invocation would write now? A container answering on the port asked for
   *  says nothing about the address it calls the app BACK on, so a changed
   *  `--app-url` (or app port, or checkout) would otherwise be reported as
   *  "nothing to do" while every agent run kept dialling the old address. */
  const composeDocumentIsCurrent = () => {
    try {
      if (!exists(plan.composePath)) return false;
      return writtenCompose() === wantedCompose();
    } catch {
      return false;
    }
  };

  // IDEMPOTENCE, before anything is written. A container of this name that is
  // running, answering AND launched from the document this invocation would
  // write is the state this command exists to produce, so it is reported and
  // left exactly as it stands — unless `--rebuild` asked for a fresh image,
  // which a container that is already running cannot be running. One that is
  // up but silent, one launched from a document that no longer says what was
  // asked for, and one that is merely in the way are all replaced: once
  // everything that can still refuse this start has passed, so a refused start
  // leaves the container it found exactly as it was.
  const existing = readState();
  if (existing.present) assertOwnContainer();
  let replacement = null;
  if (existing.running) {
    const already = await probe(plan.runtimeHealthUrl, { timeoutMs: 2_000, intervalMs: 500 });
    const current = already.ok && composeDocumentIsCurrent();
    if (current && !plan.rebuild) {
      log(
        `Instance "${plan.slug}": the agent runtime ${plan.container} is already running and ` +
          `answering on ${plan.runtimeUrl} — nothing to do.`,
      );
      return;
    }
    replacement = {
      state: existing,
      why: current
        ? `Instance "${plan.slug}": ${plan.container} is answering on ${plan.runtimeUrl}, but on ` +
          `the image as it was before this rebuild — replacing it.`
        : already.ok
          ? `Instance "${plan.slug}": ${plan.container} is answering on ${plan.runtimeUrl}, but it ` +
            `was not started from what this command would write now (it publishes ` +
            `${plan.runtimePort} and calls the app back at ${plan.callbackUrl}) — replacing it.`
          : `Instance "${plan.slug}": ${plan.container} is running but not answering on ` +
            `${plan.runtimeHealthUrl} — replacing it.`,
    };
  } else if (existing.present) {
    replacement = {
      state: existing,
      why: `Instance "${plan.slug}": a stopped ${plan.container} is in the way — removing it.`,
    };
  }

  // The credential, by KEY. Without it the runtime crash-loops on its own
  // refusal to start, so this is said before anything is built or launched —
  // and said by naming the variable and the file, never the value.
  const bridgeToken = String(env[INSTANCE_RUNTIME_BRIDGE_TOKEN_KEY] ?? "").trim();
  if (!bridgeToken) {
    throw new Error(
      `Instance "${plan.slug}": ${envPath} carries no ${INSTANCE_RUNTIME_BRIDGE_TOKEN_KEY}. The ` +
        `agent runtime authenticates every callback to the app with it and refuses to start ` +
        `without one. Re-run \`cinatra install\` on this checkout to mint it, then retry. The ` +
        `value is read from that file and never printed.`,
    );
  }
  // Its sibling, the same way (cinatra-cli#281): the key the runtime signs its
  // context callbacks with. The runtime's loader refuses to start without it,
  // so a launch without it is a container that never answers.
  const attestKey = String(env[INSTANCE_RUNTIME_CONTEXT_ATTEST_KEY] ?? "").trim();
  if (!attestKey) {
    throw new Error(
      `Instance "${plan.slug}": ${envPath} carries no ${INSTANCE_RUNTIME_CONTEXT_ATTEST_KEY}. ` +
        `The agent runtime signs its context callbacks to the app with it and refuses to start ` +
        `without one. Re-run \`cinatra install\` on this checkout to mint it, then retry. The ` +
        `value is read from that file and never printed.`,
    );
  }

  // THE IMAGE THE CONTAINER RUNS (cinatra-cli#279). An image the operator NAMED
  // is theirs: this verb neither pulls it nor builds it, so an absent one is a
  // refusal — a build under someone else's tag is not this command's to make.
  // The checkout's OWN image is the other road, unchanged: built when it is
  // missing, and built again on `--rebuild` so a new checkout commit gets a
  // fresh one. Either way this happens before the container found above is
  // replaced, so a refusal or a failed build leaves it running.
  if (plan.imageNamed) {
    const present = spawn("docker", dockerImageInspectArgs(plan.image), {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: DOCKER_CLI_PROBE_TIMEOUT_MS,
    });
    if (present?.error || (present?.status ?? 1) !== 0) {
      throw new Error(missingNamedImageMessage(plan));
    }
  } else {
    (deps.ensureWayflowImage ?? ensureWayflowImage)({
      repoRoot,
      forceRebuild: plan.rebuild,
      readRevision: deps.readCheckoutHeadSha ?? readCheckoutHeadSha,
      rebuildFlag: "--rebuild",
      spawnFn: spawn,
      log,
    });
  }

  if (replacement) {
    log(replacement.why);
    if (!removeContainer(replacement.state)) throw removalFailed();
  }

  (deps.ensureRuntimeDir ?? ensureCloneRuntimeDir)(plan.slug, homeOpts);
  (deps.renderTemplate ?? renderCloneComposeTemplate)({
    templatePath,
    outPath: plan.composePath,
    vars: instanceRuntimeTemplateVars(plan),
    transform: ownDocument,
  });

  const upArgs = composeInstanceRuntimeUpArgs(plan);
  log(`Starting the agent runtime for instance "${plan.slug}" (docker ${upArgs.join(" ")}) ...`);
  // The two keys are handed over HERE and nowhere else — the same hand-over
  // the per-clone road makes, and for the same reason: an operator's shell may
  // carry ANOTHER instance's values, and the instance's own file must win.
  const up = spawn("docker", upArgs, {
    cwd: repoRoot,
    env: {
      ...process.env,
      [INSTANCE_RUNTIME_BRIDGE_TOKEN_KEY]: bridgeToken,
      [INSTANCE_RUNTIME_CONTEXT_ATTEST_KEY]: attestKey,
    },
    stdio: ["ignore", "inherit", "inherit"],
    // The image is already ensured above, so this is a create+start; the bound
    // is the same one a cold image build is given, and it exists so a wedged
    // daemon fails the command instead of holding it open for ever.
    timeout: WAYFLOW_BUILD_TIMEOUT_MS,
  });
  const upStatus = up.error ? 1 : (up.status ?? 1);
  if (upStatus !== 0) {
    throw new Error(
      `\`docker ${upArgs.join(" ")}\` failed (exit ${upStatus}).` +
        (up.error ? ` ${up.error.message}` : ""),
    );
  }

  log(`Waiting for the agent runtime at ${plan.runtimeHealthUrl} ...`);
  const health = await probe(plan.runtimeHealthUrl, { timeoutMs: 120_000 });
  if (!health.ok) {
    throw new Error(
      `Instance "${plan.slug}": the agent runtime container ${plan.container} did not answer ` +
        `${plan.runtimeHealthUrl} (${health.error}). Read its own words with ` +
        `\`docker logs ${plan.container}\`.`,
    );
  }

  // Asked with `node`, and with `python3` when the image has no node — the
  // runtime image carries python only (cinatra-cli#281).
  const reach = probeCallbackInsideContainer(plan, (args) =>
    spawn("docker", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: probeTimeoutMs,
    }),
  );
  // "Unreachable" is a VERDICT, not every non-zero exit: an image with neither
  // interpreter answers 126/127 and a docker CLI that never ran answers with an
  // error, and naming the callback address for either would send the operator
  // to fix an address that is fine. The probe's own output is never echoed —
  // it is read for its exit status alone.
  if (reach.verdict !== "ok") {
    throw new Error(callbackProbeFailureMessage(plan, reach));
  }

  log(`Instance "${plan.slug}": agent runtime started.`);
  log(`  runtime:   ${plan.runtimeUrl} (published on ${plan.bind})`);
  log(`  container: ${plan.container} (compose project ${plan.composeProject})`);
  log(`  image:     ${plan.image}`);
  log(
    `  calls this instance's app back at: ${plan.callbackUrl} ` +
      `(reached from inside the container with ${reach.interpreter})`,
  );
  log(
    `  the loader mounts every agent installed in this checkout; allow up to ~2 min on a cold start.`,
  );
}

async function runDevWayflow(argv = [], deps = {}) {
  rejectTailscaleAuthkeyFlag(argv);
  const verb = String(argv[0] ?? "").trim();
  if (verb !== "start" && verb !== "stop") {
    throw new Error(
      `Unknown 'cinatra instance wayflow' sub-command "${argv[0] ?? ""}". ` +
        `Expected: cinatra instance wayflow <start|stop>.`,
    );
  }
  // cinatra-cli#260 — `--instance <name>` addresses ONE instance's OWN agent
  // runtime container instead of the checkout's shared one. Without the flag
  // nothing below changes: the shared-service road keeps its argument list, its
  // scoping and its "the verb is the only accepted argument" contract.
  const rest = argv.slice(1);
  if (instanceRuntimeRequested(rest)) {
    await runInstanceWayflow(verb, rest, deps);
    return;
  }
  // The verb is the ONLY accepted argument (same contract as the CMS commands):
  // a malformed `instance wayflow start oops` / `--foo` fails fast rather than
  // silently performing a container action.
  const extra = rest.filter((tok) => String(tok ?? "").trim() !== "");
  if (extra.length > 0) {
    throw new Error(
      `Unexpected argument(s) for 'cinatra instance wayflow ${verb}': ${extra.join(" ")}. ` +
        `Expected: cinatra instance wayflow <start|stop>.`,
    );
  }
  if (!(deps.isComposeAvailable ?? isComposeAvailable)()) {
    throw new Error(
      "`docker compose` is not available on PATH. Install Docker + the compose plugin, then retry.",
    );
  }
  const repoRoot = (deps.getRepoRoot ?? getRepoRoot)();
  if (verb === "start" && !(deps.ensureWayflowBridgeEnv ?? ensureWayflowBridgeEnv)(repoRoot)) {
    process.exitCode = 1;
    return;
  }
  const { project, composeFiles } = wayflowComposeContext(repoRoot);
  if (verb === "start") {
    // cinatra#2654 (round 5): re-derive the recorded isolated compose's
    // wayflow token route AFTER the provisioning above succeeded, when (and
    // only when) it is missing — see reconcileIsolatedWayflowRoute. A second,
    // cheap read of the small registry file for THIS checkout's row, mirroring
    // `wayflowEndpointForCheckout` just above.
    const row = findInstanceRowByInstallDir(readInstanceRegistrySafe().registry, repoRoot);
    const reconcile = deps.reconcileIsolatedWayflowRoute ?? reconcileIsolatedWayflowRoute;
    const route = await reconcile({ repoRoot, composeFiles, row });
    // cinatra#2654 (round 7 review, NB4): REPORT the re-point. `.env.local` is
    // the operator's own file and this command may have just rewritten keys in
    // it — silently changing a hand-maintained file and then starting
    // containers is not something an operator should have to diff for. Naming
    // the `svc:port` pairs also tells them which endpoints this start moved.
    // cinatra#2654 (round-9 review, BLOCKING 1): the line says what it
    // re-pointed, not what it usually re-points. The re-point can write the
    // app-identity keys and no infra key at all (a re-derive that enlarged the
    // map onto an env already naming every service correctly), and this line
    // called that "this instance's own infra ports". The writer now names the
    // app port in the summary too, so the parenthetical answers the sentence.
    if (route?.envRepointed) {
      console.log(
        `Re-pointed .env.local at the ports this instance publishes before starting` +
          `${route.repointed ? ` (${route.repointed})` : ""}.`,
      );
    }
    // cinatra#2654 (round-8 review, re-weighting) — RE-GATE on the file as it
    // stands RIGHT NOW, with nothing left between this check and the `up`.
    //
    // The reconcile above cleared its convergence gate against a SNAPSHOT of the
    // compose, and then this run did real work with that verdict in hand: it may
    // have re-derived the document, rewritten `.env.local` and written the
    // registry row. Everything in that window is time in which the file can
    // change — a sibling cinatra process, an editor writing out a buffer, a
    // regeneration in another checkout — and `docker compose up` binds whatever
    // the file says at THAT moment, which nothing has checked. This is the same
    // check-then-use gap the install path closes immediately before its own
    // bring-up (`assertIsolatedPortsStillConverge`, src/install.mjs), and it is
    // closed here by the same function rather than a second spelling of it.
    //
    // Gated on the reconcile having produced a map at all: the `absent`,
    // `unparseable` and `not-isolated` arms deliberately let the `up` proceed on
    // a document this CLI could not audit, and turning that documented fail-open
    // into a refusal is not this item.
    if (route?.ports && row?.slug) {
      const { assertIsolatedPortsStillConverge } = await import("./install.mjs");
      assertIsolatedPortsStillConverge({
        slug: row.slug,
        targetDir: repoRoot,
        ports: route.ports,
        composeProject: row.composeProject,
        // The offset the RECONCILE speaks, not the row's (round-9 review, NB 4):
        // a re-derive that repaired a legacy row's missing offset persisted the
        // new one, and this gate must judge with the same offset the reconcile's
        // own gates did — the parity the install path already keeps
        // (`reconvergeIsolated`, src/install.mjs).
        offset: Number.isInteger(route.offset) && route.offset > 0 ? route.offset : null,
      });
    }
  }
  // Relative, resolved against `cwd: repoRoot` below — which also keeps the
  // echoed command copy-pasteable from the checkout. A checkout with no
  // `.env.local` keeps compose's normal `.env` discovery (null envFile).
  const envFile = existsSync(path.join(repoRoot, ".env.local")) ? ".env.local" : null;
  const args = composeWayflowArgs(verb, { project, composeFiles, envFile });
  const shownCmd = `docker ${args.join(" ")}`;
  console.log(
    verb === "start"
      ? `Starting the WayFlow agent runtime (${shownCmd}) ...`
      : `Stopping the WayFlow agent runtime (${shownCmd}) ...`,
  );
  const result = (deps.spawnSync ?? spawnSync)("docker", args, {
    cwd: repoRoot,
    stdio: ["ignore", "inherit", "inherit"],
  });
  const status = result.error ? 1 : (result.status ?? 1);
  if (status !== 0) {
    process.exitCode = status || 1;
    console.error(
      `\`${shownCmd}\` failed (exit ${status}).` + (result.error ? ` ${result.error.message}` : ""),
    );
    return;
  }
  console.log(
    verb === "start"
      ? `WayFlow agent runtime started (${wayflowEndpointForCheckout(repoRoot)}; the loader mounts every ` +
          `installed agent, allow up to ~2 min on cold start). Re-run \`cinatra doctor\` to verify readiness.`
      : `WayFlow agent runtime stopped (container removed). Agent runs will fail with ` +
          `ECONNREFUSED until it is started again (\`cinatra instance wayflow start\`).`,
  );
}

// ---------------------------------------------------------------------------
// `cinatra logs [--app] [--service <name>] [--follow|-f]` (cinatra#12).
//
// Surfaces the two log sources an operator otherwise has to hunt for by hand:
//   * the app log written by `cinatra instance start` (the host-native
//     `pnpm dev` stdout/stderr at ~/.cinatra/clones/<instance>/nextjs.log —
//     `--instance <name>` selects which one, else the single instance), and
//   * the bundled docker-compose container logs (Postgres/Redis/Nango/…).
//
// Selection (mutually exclusive — `--app` + `--service` is rejected):
//   * --app             ONLY the dev-main app log.
//   * --service <name>  ONLY that compose service's container log.
//   * (neither)         BOTH — app log first, then all container logs.
// `--follow` / `-f` streams instead of printing a snapshot: with --app it
// `tail -f`s the app log; with --service it follows that one container; with
// NEITHER it prints the app-log snapshot first (a file tail and a compose
// stream cannot share one foreground process) and then hands the foreground to
// `docker compose logs --follow`, which natively multiplexes EVERY container.
//
// Read-only: it never starts/stops anything and mutates no state. It resolves
// the checkout via `getRepoRoot()` exactly like `instance start` / `status`. A
// non-zero `docker compose` exit propagates to the process exit code (a failed
// `logs` is never reported as success); a compose-unavailable skip is an honest
// warn + exit 0.
const LOGS_DEFAULT_TAIL_LINES = 200;

function parseLogsFlags(argv) {
  const app = argv.includes("--app");
  const follow = argv.includes("--follow") || argv.includes("-f");
  const service = readOptionValue(argv, "--service"); // null when absent
  if (app && service) {
    throw new Error(
      "`cinatra logs`: pass either --app or --service <name>, not both. " +
        "Omit both to see the app log and all container logs together.",
    );
  }
  // cinatra-cli#261 — `instance start --instance <name>` writes its log under
  // that instance's own runtime directory, so `logs` has to be told which
  // instance to read. The SAME selector the start verb uses (one parser, one
  // slug shape); without it, the single instance, exactly as before.
  const { slug } = parseInstanceStartFlags(argv);
  return { app, service, follow, slug };
}

// Print the last `maxLines` lines of a UTF-8 log file. Returns false when the
// file does not exist yet (no `instance start` has run), true once anything (even an
// empty file) was read, so the caller can print an honest "no log yet" hint.
function printFileTail(logPath, maxLines) {
  if (!existsSync(logPath)) return false;
  let raw = "";
  try {
    raw = readFileSync(logPath, "utf8");
  } catch (err) {
    console.warn(`  Could not read ${logPath}: ${err?.message ?? err}`);
    return true;
  }
  // Drop a single trailing newline so a normal log doesn't render a blank last
  // line, then take the final `maxLines` entries.
  const lines = raw.replace(/\n$/, "").split("\n");
  const tail = lines.length > maxLines ? lines.slice(-maxLines) : lines;
  if (tail.length === 1 && tail[0] === "") {
    console.log("  (app log is empty)");
  } else {
    console.log(tail.join("\n"));
  }
  return true;
}

// Stream the app log live. Prefer `tail -f` (line-buffered, handles truncation
// on a `instance restart`); if `tail` is not on PATH, fall back to a one-shot tail so
// the command is never a hard failure on a `tail`-less host.
function followFileTail(logPath, maxLines) {
  const probe = spawnSync("tail", ["--version"], { stdio: "ignore" });
  const tailAvailable = probe.status === 0 || probe.error == null;
  if (!tailAvailable || probe.error) {
    console.warn("  `tail` is not available — printing a one-shot snapshot instead of following.");
    printFileTail(logPath, maxLines);
    return;
  }
  // Inherit stdio so output streams straight through; this blocks until the
  // user interrupts (Ctrl-C), which is the expected `--follow` UX.
  const result = spawnSync("tail", ["-n", String(maxLines), "-f", logPath], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (result.error) {
    console.warn(`  Could not follow ${logPath}: ${result.error.message}. Printing a snapshot instead.`);
    printFileTail(logPath, maxLines);
  }
}

// Run `docker compose [-f …] logs [--follow] [<service>]` against the bundled
// stack with stdio inherited (so compose owns colorization + the live stream on
// --follow). docker compose `logs` natively multiplexes ALL services, so a
// no-service follow streams every container at once. Honest no-op + hint when
// docker compose is unavailable rather than a confusing ENOENT.
//
// Returns `{ available, status }`: `available:false` when compose is absent (so
// the caller does NOT treat a skipped section as a failure); otherwise `status`
// is the compose exit code (non-zero on an invalid service / missing compose
// file / runtime failure), which the caller surfaces via process.exitCode so a
// failed `cinatra logs` is never reported as success.
function runComposeLogs(repoRoot, { service, follow, tailLines }) {
  if (!isComposeAvailable()) {
    console.warn(
      "  docker compose is not available — skipping container logs. " +
        "Install Docker + the compose plugin to see container logs.",
    );
    return { available: false, status: null };
  }
  const args = [
    "compose",
    "-f",
    "docker-compose.yml",
    "-f",
    "docker-compose.dev.yml",
    "logs",
    "--tail",
    String(tailLines),
  ];
  if (follow) args.push("--follow");
  if (service) args.push(service);
  const result = spawnSync("docker", args, {
    cwd: repoRoot,
    stdio: ["ignore", "inherit", "inherit"],
  });
  // `result.error` (e.g. ENOENT despite the availability probe) and a non-zero
  // exit both mean compose did not succeed.
  const status = result.error ? 1 : (result.status ?? 1);
  return { available: true, status };
}

// Reflect a compose result onto the process exit code: a non-zero compose exit
// (invalid --service, missing compose file, runtime failure) makes `cinatra
// logs` exit non-zero too, instead of masking the failure as success. A
// compose-unavailable skip is NOT a failure (we warned + degraded honestly).
function applyComposeStatus({ available, status }) {
  if (available && status !== 0) {
    process.exitCode = status || 1;
  }
}

async function runLogs(argv = []) {
  rejectTailscaleAuthkeyFlag(argv);
  const { app, service, follow, slug } = parseLogsFlags(argv);
  const repoRoot = getRepoRoot();
  const appLogPath = cloneLogPath(slug);
  // How the app log is named, and how an operator is told to produce one: the
  // single instance keeps the wording it has always printed.
  const isDefaultInstance = slug === DEFAULT_INSTANCE_SLUG;
  const appLogLabel = isDefaultInstance ? "Dev main app log" : `Instance "${slug}" app log`;
  const appLogFollowLabel = isDefaultInstance ? "dev main app log" : `instance "${slug}" app log`;
  const startHint = isDefaultInstance
    ? "`cinatra instance start`"
    : `\`cinatra instance start --instance ${slug}\``;
  const noLogYet = `  No app log yet — start it with ${startHint}.`;

  // --service: container logs only (the app log is irrelevant to a single
  // service). Pass the service + follow straight through to docker compose.
  if (service) {
    applyComposeStatus(
      runComposeLogs(repoRoot, { service, follow, tailLines: LOGS_DEFAULT_TAIL_LINES }),
    );
    return;
  }

  // --app: app log only.
  if (app) {
    if (follow) {
      console.log(`Following ${appLogFollowLabel} (${appLogPath}) — Ctrl-C to stop.`);
      followFileTail(appLogPath, LOGS_DEFAULT_TAIL_LINES);
      return;
    }
    console.log(`${appLogLabel} (${appLogPath}):`);
    if (!printFileTail(appLogPath, LOGS_DEFAULT_TAIL_LINES)) {
      console.log(noLogYet);
    }
    return;
  }

  // Default (neither --app nor --service): BOTH sources. The app log is a file
  // tail and the container logs are a separate stream; one foreground process
  // cannot `tail -f` the file AND stream compose at the same time, so on
  // `--follow` we print a one-shot app-log snapshot FIRST and then hand the
  // foreground to `docker compose logs --follow` (which multiplexes every
  // container). Without `--follow` both are one-shot snapshots.
  console.log(`${appLogLabel} (${appLogPath}):`);
  if (!printFileTail(appLogPath, LOGS_DEFAULT_TAIL_LINES)) {
    console.log(noLogYet);
  }
  console.log("");
  console.log(
    follow
      ? "Container logs (docker compose, following — Ctrl-C to stop):"
      : "Container logs (docker compose):",
  );
  applyComposeStatus(
    runComposeLogs(repoRoot, { service: null, follow, tailLines: LOGS_DEFAULT_TAIL_LINES }),
  );
}

// Bring the dev-tunnel Tailscale sidecar DOWN. Single definition, used by BOTH
// `instance tunnel stop` and the cinatra-cli#176 half-up guard on `start` — the
// teardown is never forked (the reuse-not-duplication invariant asserted in
// tests/dev-tunnel.test.mjs).
//
// Best-effort and NON-throwing: it runs on the failure path of `start`, where
// throwing would replace the operator's actual cause with a cleanup error.
// BOUNDED like every other docker spawn on the setup auto-bring-up path — a
// hung `compose down` on the cleanup path would hang the very command that is
// already failing.
//
// @returns {boolean} true when the sidecar is provably NOT left running:
//   either there was nothing to tear down (no rendered compose file ⇒ no
//   bring-up was ever attempted), or `docker compose down` exited 0. false
//   whenever the teardown could not be completed OR could not be verified —
//   the case the caller must surface, because only the operator can finish it.
function tearDownDevTunnelSidecar({ projectName, composePath }) {
  // No rendered compose file ⇒ no bring-up was ever attempted for this slug.
  if (!existsSync(composePath)) {
    return true;
  }
  // Deliberately NOT gated on `isComposeAvailable()` (codex round-2 must-fix):
  // that probe returns false for BOTH "docker is not installed" AND "the docker
  // CLI hung / the probe timed out". Treating the ambiguous case as "nothing to
  // tear down" would silently leave a half-up sidecar — exactly the state this
  // exists to prevent. A rendered compose file means a bring-up was attempted,
  // so always ATTEMPT the bounded `down` and report what actually happened.
  const downResult = spawnSync(
    "docker",
    ["compose", "-p", projectName, "-f", composePath, "down"],
    { stdio: ["ignore", "inherit", "inherit"], timeout: COMPOSE_DOWN_TIMEOUT_MS },
  );
  if (downResult.error || downResult.status !== 0) {
    const why =
      downResult.error?.code === "ETIMEDOUT"
        ? " (timed out)"
        : downResult.error?.code === "ENOENT"
          ? " (docker CLI not available)"
          : ` (exit ${downResult.status})`;
    console.warn(`docker compose down failed${why}.`);
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// `cinatra instance verify-exposure <up|status|down|check>` (cinatra-cli#246).
//
// The verification exposure mode. Where `instance tunnel` publishes the WHOLE
// local app for general dev use, this publishes exactly ONE path — the app's
// MCP callback prefix `/api/mcp` — so an external verification check can reach
// that endpoint from the public internet without every other page coming along
// with it.
//
// A DEDICATED command, never a flag that narrows `instance tunnel`:
// `instance setup dev`'s auto-bring-up and `cinatra doctor --fix` both call the
// general command today expecting its whole-app mapping, and a shared runtime
// directory would let the two lifecycles overwrite each other. This mode keeps
// its own runtime directory, its own compose project and its own Tailscale
// device hostname (see src/verification-exposure.mjs).
//
// The mapping points at a LOOPBACK ACCESS-LOGGING PROXY, not at the app: every
// request the tunnel forwards is appended to a JSON log (method, path, marker,
// status) at a location `status` prints, and THAT log is what makes the check's
// central claim checkable — a path being absent from it is the proof the edge
// refused the request rather than the app answering it.
//
// The mapping is path-scoped only. Whichever methods the app exposes on that
// path travel through as the app answers them; nothing here filters methods,
// and the app's own authentication gate stays the real admission control.
//
// WHERE THE EXACT MATCH IS ENFORCED. A serve-config handler key is a MOUNT
// POINT at the tunnel edge, not an exact path: the edge resolves a request by
// looking up its full path and then walking its parents, so a `/api/mcp`
// handler also catches `/api/mcp/anything`. The exact match is therefore
// enforced one hop later, by the proxy itself, which answers any path that is
// not exactly the mapped one with the refusal status and forwards nothing — so
// a descendant reaches neither the app nor the access log.
//
// It shares the general command's identity gate, its dev-only refusal, its
// Docker/Tailscale provisioning helpers and its ownership manifest by direct
// call — nothing is forked.
const VERIFY_EXPOSURE_ACTIONS = ["up", "status", "down", "check"];

/**
 * Flags for the mode. All optional; the defaults are the documented ones.
 *   --proxy-port <n>      loopback port for the access-logging proxy
 *   --origin <url>        public origin for `check` (default: the live Funnel URL)
 *   --refused-status <n>  the exact status the edge answers for an unmapped
 *                         path, for an operator whose measured value differs
 *                         from the pinned default
 */
function parseVerifyExposureFlags(argv) {
  const out = {
    proxyPort: VERIFICATION_EXPOSURE_PROXY_PORT_DEFAULT,
    // Whether the operator NAMED a port. A named port that contradicts a proxy
    // already running is a refusal, not something to reconcile silently.
    proxyPortExplicit: false,
    origin: null,
    refusedStatus: VERIFICATION_EXPOSURE_UNMAPPED_STATUS,
  };
  // A number flag takes a WHOLE integer and nothing else: `--proxy-port 3399x`
  // is a typo, and parsing it as 3399 would publish the mapping at a port the
  // operator never named.
  const wholeInteger = (raw, flag) => {
    const text = String(raw ?? "").trim();
    if (!/^[0-9]+$/.test(text)) {
      throw new Error(`${flag} expects a whole number, got "${raw ?? ""}".`);
    }
    return Number.parseInt(text, 10);
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--proxy-port") {
      out.proxyPort = wholeInteger(argv[i + 1], "--proxy-port");
      out.proxyPortExplicit = true;
      i += 1;
    } else if (token === "--origin") {
      out.origin = String(argv[i + 1] ?? "").trim() || null;
      i += 1;
    } else if (token === "--refused-status") {
      out.refusedStatus = wholeInteger(argv[i + 1], "--refused-status");
      i += 1;
    } else {
      // Neither a known flag nor a positional: this verb takes NO positional
      // arguments after its sub-command, and silently ignoring one would let a
      // mistyped flag pass for an accepted default.
      throw new Error(
        `Unexpected 'cinatra instance verify-exposure' argument "${token}". ` +
          `Expected: [--proxy-port <n>] [--origin <url>] [--refused-status <n>].`,
      );
    }
  }
  if (!Number.isInteger(out.proxyPort) || out.proxyPort <= 0 || out.proxyPort > 65535) {
    throw new Error(`--proxy-port expects a port in 1..65535.`);
  }
  if (!Number.isInteger(out.refusedStatus) || out.refusedStatus < 100 || out.refusedStatus > 599) {
    throw new Error(`--refused-status expects an HTTP status in 100..599.`);
  }
  return out;
}

/** The recorded proxy process, or null when none was ever started. */
function readVerifyExposureProxyState(statePath) {
  try {
    const parsed = JSON.parse(readFileSync(statePath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Is the process listening on this port OUR proxy?
 *
 * A pid alone cannot answer that: pids are recycled, so a recorded pid can be
 * alive and belong to something else entirely — and this mode both REPORTS
 * that process as its proxy and SIGNALS it. The proxy therefore answers a
 * loopback-only health path with the nonce minted for it, and that nonce is
 * the ownership proof: no nonce match, no claim and no signal.
 */
async function verifyExposureProxyIsOurs({ proxyPort, nonce, timeoutMs = 1_000 }) {
  if (!Number.isInteger(proxyPort) || typeof nonce !== "string" || nonce.length === 0) {
    return false;
  }
  try {
    const response = await fetch(
      `http://127.0.0.1:${proxyPort}${VERIFICATION_EXPOSURE_HEALTH_PATH}`,
      { signal: AbortSignal.timeout(timeoutMs) },
    );
    if (!response.ok) return false;
    const body = await response.json();
    return body?.nonce === nonce;
  } catch {
    return false;
  }
}

/** The recorded proxy, and whether it is still provably ours. */
async function readVerifyExposureProxy(statePath) {
  const state = readVerifyExposureProxyState(statePath);
  const pid = typeof state?.pid === "number" ? state.pid : null;
  if (!pid || !isPidAlive(pid)) return { state, pid, live: false, ours: false };
  const ours = await verifyExposureProxyIsOurs({
    proxyPort: state?.proxyPort,
    nonce: state?.nonce,
  });
  return { state, pid, live: true, ours };
}

/**
 * Stop the recorded proxy. `stopped` is true only when a proven-ours, live
 * proxy was actually signalled — a recorded pid that is already gone is not a
 * teardown, and `down` must not claim one. A live pid that does NOT answer
 * with our nonce is `indeterminate`: it is never signalled (it may be an
 * unrelated process that inherited the pid) and its record is kept so the
 * operator can see it.
 */
async function stopVerifyExposureProxy(statePath) {
  const { pid, live, ours } = await readVerifyExposureProxy(statePath);
  if (live && !ours) {
    return { stopped: false, indeterminate: true, pid };
  }
  let stopped = false;
  if (live && ours) {
    try {
      process.kill(pid, "SIGTERM");
      stopped = true;
    } catch {
      stopped = false;
    }
  }
  try {
    rmSync(statePath, { force: true });
  } catch {
    // The record is a convenience; its removal failing changes nothing.
  }
  return { stopped, indeterminate: false, pid };
}

/**
 * Start the access-logging proxy as a DETACHED child and record it. The parent
 * is a one-shot CLI that exits on event-loop drain, so the child is unref'd and
 * given its own stdio.
 *
 * IT DOES NOT RETURN UNTIL THE CHILD HAS PROVED IT IS LISTENING. A spawn that
 * "succeeded" proves nothing: if the port were already taken the child would
 * die on EADDRINUSE, and publishing the mapping anyway would point the public
 * tunnel at whatever process DOES hold that port — bypassing the access log
 * that is this mode's whole evidence base. So `up` waits for the child to
 * answer its loopback health path with the nonce minted here, and a child that
 * never does is killed and the failure raised BEFORE any mapping is written.
 */
async function startVerifyExposureProxy({
  statePath,
  logPath,
  proxyPort,
  upstreamPort,
  readyTimeoutMs = 15_000,
}) {
  const runner = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "verification-exposure-proxy.mjs",
  );
  const nonce = randomUUID();
  const child = spawn(process.execPath, [runner], {
    detached: true,
    stdio: "ignore",
    env: {
      ...process.env,
      CINATRA_VERIFY_EXPOSURE_UPSTREAM_PORT: String(upstreamPort),
      CINATRA_VERIFY_EXPOSURE_PROXY_PORT: String(proxyPort),
      CINATRA_VERIFY_EXPOSURE_LOG_PATH: logPath,
      CINATRA_VERIFY_EXPOSURE_NONCE: nonce,
      CINATRA_VERIFY_EXPOSURE_REFUSED_STATUS: String(VERIFICATION_EXPOSURE_PROXY_REFUSED_STATUS),
    },
  });
  child.unref();

  const killChild = () => {
    try {
      if (child.pid) process.kill(child.pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  };

  const deadline = Date.now() + readyTimeoutMs;
  let ready = false;
  while (Date.now() < deadline) {
    if (await verifyExposureProxyIsOurs({ proxyPort, nonce })) {
      ready = true;
      break;
    }
    if (child.exitCode !== null || child.signalCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!ready) {
    killChild();
    throw new Error(
      `The access-logging proxy did not come up on 127.0.0.1:${proxyPort}. ` +
        `Most often that port is already in use by something else — pass ` +
        `--proxy-port <n> to choose another. Nothing was published: the mapping ` +
        `is written only once the proxy has proved it is listening.`,
    );
  }

  try {
    mkdirSync(path.dirname(statePath), { recursive: true, mode: 0o700 });
    writeFileSync(
      statePath,
      `${JSON.stringify(
        {
          pid: child.pid ?? null,
          nonce,
          proxyPort,
          upstreamPort,
          logPath,
          startedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
  } catch (err) {
    // An unrecorded detached proxy is an orphan nothing can stop by name.
    killChild();
    throw err;
  }
  return child.pid ?? null;
}

/**
 * Drive one marked, unauthenticated GET per planned path at the public origin.
 * A request that cannot be driven at all records `status: null`, which the
 * evaluator treats as a FAILURE — an unreachable origin proves nothing about
 * whether a path is refused.
 */
async function driveVerificationProbes({ origin, plan, timeoutMs = 15_000 }) {
  const probes = [];
  for (const probe of plan) {
    let status = null;
    try {
      const response = await fetch(new URL(probe.path, origin), {
        method: "GET",
        redirect: "manual",
        headers: { [VERIFICATION_EXPOSURE_MARKER_HEADER]: probe.marker },
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = response.status;
      await response.arrayBuffer().catch(() => null);
    } catch {
      status = null;
    }
    probes.push({ ...probe, status });
  }
  return probes;
}

/**
 * `down` with no resolvable identity.
 *
 * Saying "nothing was running" here is only honest when nothing IS running:
 * an identity helper that disappeared AFTER a successful `up` leaves the slug
 * unnameable while the Funnel is still live, and a cheerful exit 0 over that
 * would be a lie told about a public exposure. So the mode's own runtime root
 * is scanned first: no artifacts, no exposure, and the message stands;
 * artifacts, and the operator is told exactly where they are and refused.
 */
function reportVerifyExposureDownWithoutIdentity() {
  const artifacts = listVerificationExposureArtifacts();
  if (artifacts.length === 0) {
    console.log(
      describeVerificationExposureDownOutcome({
        identityResolvable: false,
        sidecarTornDown: false,
        proxyStopped: false,
      }).message,
    );
    return;
  }
  for (const artifact of artifacts) {
    console.error(
      `  ${artifact.dir}${artifact.hasCompose ? " (tunnel compose file)" : ""}${
        artifact.hasProxy ? " (proxy record)" : ""
      }`,
    );
  }
  throw new Error(
    "cinatra instance verify-exposure down cannot resolve this instance's tunnel " +
      "identity, but a verification exposure IS published for it (listed above), so " +
      "it will not report that nothing was running. Reinstall the identity helper " +
      "(`cinatra instance setup dev`) and run this verb again.",
  );
}

async function runVerificationExposure(argv) {
  const action = String(argv[0] ?? "").trim();
  if (!VERIFY_EXPOSURE_ACTIONS.includes(action)) {
    throw new Error(
      `Unknown 'cinatra instance verify-exposure' sub-command "${argv[0] ?? ""}". ` +
        `Expected: cinatra instance verify-exposure <${VERIFY_EXPOSURE_ACTIONS.join("|")}>.`,
    );
  }
  const flags = parseVerifyExposureFlags(argv.slice(1));

  const repoRoot = getRepoRoot();
  const env = collectEnvironment(repoRoot);

  // Dev-only HARD REFUSAL, before any Docker / Nango / filesystem work — the
  // same gate the general-purpose command carries, for the same reason: a
  // production main must never be Funnel-exposed by a CLI verb.
  if (readConfiguredRuntimeMode(env) !== "development") {
    throw new Error(
      "cinatra instance verify-exposure is development-only. Set " +
        "CINATRA_RUNTIME_MODE=development (this publishes a Tailscale Funnel " +
        "sidecar for the local dev main; a production main must use the " +
        "operator-supplied public URL at /configuration/development?tab=tunnel).",
    );
  }

  const mainDbUrl = env.SUPABASE_DB_URL ?? process.env.SUPABASE_DB_URL ?? null;
  const mainSchema = env.SUPABASE_SCHEMA || process.env.SUPABASE_SCHEMA || "cinatra";
  const declaredMainDatabase =
    env.CINATRA_DEV_MAIN_DATABASE ?? process.env.CINATRA_DEV_MAIN_DATABASE ?? null;

  // --- identity gate (all four sub-actions, before ANY side effect) --------
  // Identical posture to the general command: an instance whose identity is
  // unknowable is never guessed at. `status` reports, `down` says plainly that
  // nothing was running, `up` / `check` refuse.
  let helperModule = null;
  try {
    helperModule = await loadTailscaleHostnameModule();
  } catch (err) {
    if (err?.cinatraDevCliDeclarerMissing !== true) throw err;
    if (action === "status") {
      console.log("cinatra instance verify-exposure — status");
      console.log("  tunnel identity: (indeterminate — identity helper not installed)");
      console.log(
        "  Run `cinatra instance setup dev` to populate the extensions tree, then retry.",
      );
      return;
    }
    if (action === "down") {
      reportVerifyExposureDownWithoutIdentity();
      return;
    }
    throw new Error(
      `cinatra instance verify-exposure ${action} cannot resolve this instance's ` +
        `tunnel identity: no installed extension provides the identity helper. ` +
        `Refusing to act on shared tunnel state without knowing which instance ` +
        `owns it. Run \`cinatra instance setup dev\` first.`,
    );
  }

  const identity = classifyDevTunnelIdentityFromModule(helperModule, {
    dbUrl: mainDbUrl,
    schema: mainSchema,
    mainDatabase: declaredMainDatabase,
  });
  if (!identity.ok) {
    const refusal =
      typeof helperModule.describeDevTailscaleIdentityRefusal === "function"
        ? helperModule.describeDevTailscaleIdentityRefusal(identity, mainDbUrl)
        : (identity.reason ?? "This dev instance has no sanctioned tunnel identity.");
    if (action === "status") {
      console.log("cinatra instance verify-exposure — status");
      console.log(`  tunnel identity: NONE (${identity.code})`);
      console.log(refusal);
      return;
    }
    if (action === "down") {
      reportVerifyExposureDownWithoutIdentity();
      return;
    }
    throw new Error(refusal);
  }

  // This mode's own runtime state, keyed by the SAME derived identity but laid
  // out under its own root so it can never collide with `instance tunnel`'s.
  const slug = devTunnelRuntimeSlug(identity);
  const runtimeDir = verificationExposureRuntimeDir(slug);
  const composePath = verificationExposureComposePath(slug);
  const servePath = verificationExposureServePath(slug);
  const logPath = verificationExposureAccessLogPath(slug);
  const proxyStatePath = verificationExposureProxyStatePath(slug);
  const projectName = verificationExposureComposeProjectName(slug);
  const tailscaleHostname = verificationExposureTailscaleHostname(identity.hostname);
  const nextjsPort = Number(env.PORT) || 3000;

  // THE LOCK COMES FIRST — before the ownership check and before any state is
  // read. Every decision below is made from a snapshot, so taking that snapshot
  // outside the lock would let a concurrent `down` invalidate it between the
  // read and the act: `up` would reuse a proxy that no longer exists and
  // publish its port, and `down` would decide there was nothing to tear down
  // while an `up` finished behind it. The verbs that MUTATE state (`up`,
  // `down`) hold the lock across the whole decision; `status` and `check` only
  // observe. The lock file lives OUTSIDE the runtime directory, so taking it
  // never conjures an ownerless directory the ownership rules would then
  // refuse (see verificationExposureLockPath).
  const mutates = action === "up" || action === "down";
  const releaseLifecycleLock = mutates
    ? acquireVerificationExposureLock(verificationExposureLockPath(slug))
    : null;
  try {
    return await actOnVerificationExposureState();
  } finally {
    if (releaseLifecycleLock) releaseLifecycleLock();
  }

  async function actOnVerificationExposureState() {
    // The ownership manifest is the general command's, reused by direct call:
    // one identity, one directory, and a directory that proves another owner is
    // refused rather than shared.
    //
    // A runtime directory whose manifest is unreadable is a REFUSAL for `up` and
    // `check` — acting on state whose owner cannot be proven is exactly what the
    // manifest exists to prevent. For `status` and `down` it must not be a crash
    // when there is demonstrably nothing to act on: a crashed `up` can leave the
    // directory without a readable manifest, and `down` on that state has to say
    // plainly that nothing was running (criterion 3's "every reachable no-tunnel
    // state"). When artifacts DO exist under an unprovable owner the refusal
    // stands: this verb will not tear down state it cannot prove is its own.
    try {
      assertDevTunnelRuntimeDirOwnership({ runtimeDir, identity });
    } catch (err) {
      const hasArtifacts = existsSync(composePath) || existsSync(proxyStatePath);
      if (hasArtifacts || (action !== "status" && action !== "down")) throw err;
      if (action === "status") {
        console.log("cinatra instance verify-exposure — status");
        console.log(`  tunnel identity:   ${identity.kind} (${identity.key})`);
        console.log(`  runtime directory: ${runtimeDir} (ownership not provable)`);
        console.log("  nothing is published for this instance.");
        return;
      }
      console.log(
        describeVerificationExposureDownOutcome({
          identityResolvable: true,
          sidecarTornDown: false,
          proxyStopped: false,
        }).message,
      );
      return;
    }

    const proxy = await readVerifyExposureProxy(proxyStatePath);
    const proxyState = proxy.state;
    const proxyAlive = proxy.live && proxy.ours;
    const composeRendered = existsSync(composePath);
    // Whether the sidecar's state is KNOWABLE at all: an unavailable-or-hung
    // docker probe means "unknown", never "not running".
    const composeProbeUsable = isComposeAvailable();
    const sidecarUp = composeRendered && composeProbeUsable && isComposeProjectUp(projectName);

    if (action === "status") {
      console.log("cinatra instance verify-exposure — status");
      console.log(`  tunnel identity:      ${identity.kind} (${identity.key})`);
      console.log(`  runtime slug:         ${slug}`);
      console.log(`  runtime directory:    ${runtimeDir}`);
      console.log(
        `  published path:       ${VERIFICATION_EXPOSURE_MAPPED_PATH} (exact match, enforced at the proxy)`,
      );
      console.log(
        `  tunnel sidecar:       ${
          sidecarUp
            ? "running"
            : composeRendered && !composeProbeUsable
              ? "unknown (docker did not answer)"
              : composeRendered
                ? "not running (per docker)"
                : "not running"
        }`,
      );
      console.log(
        `  access-logging proxy: ${
          proxyAlive
            ? `running (pid ${proxyState.pid}, 127.0.0.1:${proxyState.proxyPort})`
            : proxy.live
              ? `unknown — pid ${proxy.pid} is alive but did not identify itself as this proxy; it will NOT be signalled`
              : "not running"
        }`,
      );
      console.log(`  access log:           ${logPath}`);
      console.log(`  serve config:         ${servePath}`);
      console.log(
        "  Run `cinatra instance verify-exposure check` to prove the mapping " +
          "admits only the published path.",
      );
      return;
    }

    if (action === "down") {
      return await runVerifyExposureDown();
    }

    async function runVerifyExposureDown() {
        // Idempotent by construction: nothing here throws when nothing is running,
        // and the message says so rather than reporting a teardown that never
        // happened.
        //
        // The teardown is driven by the RENDERED COMPOSE FILE, not by the "is it
        // up?" probe: that probe answers false both for "not running" and for
        // "docker did not answer", and skipping the teardown on the ambiguous case
        // would leave a live Funnel behind while this verb reported success. The
        // shared helper is bounded and reports honestly what happened.
        let sidecarTornDown = false;
        if (composeRendered) {
          if (!tearDownDevTunnelSidecar({ projectName, composePath })) {
            throw new Error(
              "cinatra instance verify-exposure down could not complete the tunnel " +
                "teardown, so a Tailscale node may still be publishing this instance. " +
                "Fix the docker error above and run this verb again.",
            );
          }
          // Proven down now. Whether it HAD been running is only knowable when the
          // probe was usable; when it was not, say a teardown happened rather than
          // claim nothing was running.
          sidecarTornDown = sidecarUp || !composeProbeUsable;
          // AND THE RENDERED FILE GOES WITH IT. `docker compose down` leaves
          // compose.yml on disk, and that file is exactly what a later,
          // identity-less `down` scans to decide whether an exposure is still
          // published. Leaving it behind would make an already-torn-down instance
          // look live forever and break this verb's idempotency (criterion 3).
          // Every `up` re-renders it, so removing it costs nothing.
          try {
            rmSync(composePath, { force: true });
          } catch {
            // Still torn down; a leftover file only makes the next scan cautious.
          }
        }
        const proxyOutcome = await stopVerifyExposureProxy(proxyStatePath);
        if (proxyOutcome.indeterminate) {
          console.warn(
            `  A process (pid ${proxyOutcome.pid}) is recorded as this mode's proxy but did ` +
              `not identify itself as one, so it was NOT signalled — a pid can be reused by ` +
              `an unrelated process. Its record is kept at ${proxyStatePath}.`,
          );
        }
        const outcome = describeVerificationExposureDownOutcome({
          identityResolvable: true,
          sidecarTornDown,
          proxyStopped: proxyOutcome.stopped,
        });
        console.log(outcome.message);
    }

    if (action === "check") {
      let origin = flags.origin;
      if (!origin) {
        if (!sidecarUp) {
          throw new Error(
            "cinatra instance verify-exposure check needs a public origin: nothing " +
              "is published for this instance. Run `cinatra instance verify-exposure up` " +
              "first, or pass --origin <url>.",
          );
        }
        const tailscaleFunnel = await waitForTailscaleFunnelUrl({
          projectName,
          composePath,
          composeEnv: process.env,
          timeoutMs: 10_000,
        });
        origin = tailscaleFunnel?.url ?? null;
        if (!origin) {
          throw new Error(
            "cinatra instance verify-exposure check could not resolve the published " +
              "origin from the running sidecar. Pass --origin <url>.",
          );
        }
      }

      // The marker set is per-run, so a previous run's log lines can never be
      // mistaken for this run's evidence.
      const plan = buildVerificationProbePlan({ marker: `verify-${randomUUID()}` });
      const probes = await driveVerificationProbes({ origin, plan });
      const log = readAccessLogWithDiagnostics(logPath);
      const outcome = evaluateVerificationExposureCheck({
        probes,
        logEntries: log.entries,
        malformedLogLines: log.malformedLines,
        unmappedStatus: flags.refusedStatus,
        proxyRefusedStatus: VERIFICATION_EXPOSURE_PROXY_REFUSED_STATUS,
        appStatus: VERIFICATION_EXPOSURE_APP_UNAUTHENTICATED_STATUS,
      });

      console.log(`cinatra instance verify-exposure check — ${origin}`);
      console.log(`  access log: ${logPath}`);
      for (const result of outcome.results) {
        console.log(
          `  ${result.ok ? "ok  " : "FAIL"}  ${result.path}  status=${
            result.observedStatus ?? "(none)"
          } expected=${result.expectedStatus} reached-app=${result.reachedApp ? "yes" : "no"}`,
        );
      }
      if (!outcome.ok) {
        for (const failure of outcome.failures) console.error(`  - ${failure}`);
        throw new Error(
          `cinatra instance verify-exposure check FAILED: the published mapping does ` +
            `not admit only ${VERIFICATION_EXPOSURE_MAPPED_PATH}.`,
        );
      }
      console.log(
        `  PASS — only ${VERIFICATION_EXPOSURE_MAPPED_PATH} is admitted; every other probed ` +
          `path was refused (${flags.refusedStatus} at the edge, ` +
          `${VERIFICATION_EXPOSURE_PROXY_REFUSED_STATUS} at the proxy for a descendant of the ` +
          `mapped prefix) and none of them reached the app.`,
      );
      return;
    }

    // --- action === "up" ----------------------------------------------------

    if (sidecarUp && proxyAlive) {
      console.log(`cinatra instance verify-exposure already up for ${slug}.`);
      return;
    }

    return await bringVerificationExposureUp();

    async function bringVerificationExposureUp() {
      if (!isComposeAvailable()) {
        throw new Error("`docker compose` is not available on PATH.");
      }
      ensureWayflowImage({ repoRoot });

      let tsAuthkey = process.env.TS_AUTHKEY ?? "";
      if (tsAuthkey.length > 0) {
        validateTailscaleAuthkey(tsAuthkey);
      } else {
        const { TailscaleApiError } = await loadTailscaleApiModule();
        let mintedFromNango = null;
        try {
          mintedFromNango = await autoMintTailscaleAuthKeyFromNango(mainDbUrl);
        } catch (err) {
          // SECRET BOUNDARY: both typed errors carry a sanitised code/message.
          if (err instanceof TailscaleApiError || err?.tailscale === true) {
            throw new Error(
              `No Tailscale auth-key: Nango mint failed (${err.code} — ${err.message}). ` +
                `Set TS_AUTHKEY or connect Tailscale at /connectors/tailscale.`,
            );
          }
          throw new Error(
            `No Tailscale auth-key: Nango mint failed (${err?.name ?? "unknown error"}). ` +
              `Set TS_AUTHKEY or connect Tailscale at /connectors/tailscale.`,
          );
        }
        if (!mintedFromNango) {
          throw new Error(
            "No Tailscale auth-key: set TS_AUTHKEY or connect Tailscale at /connectors/tailscale.",
          );
        }
        validateTailscaleAuthkey(mintedFromNango);
        tsAuthkey = mintedFromNango;
      }

      claimDevTunnelRuntimeDir({ runtimeDir, identity });

      // The proxy comes up BEFORE the mapping does: the mapping must never point
      // at a port with nothing listening on it, and every request the tunnel
      // forwards has to be logged from the very first one.
      if (proxy.live && !proxyAlive) {
        throw new Error(
          `A process (pid ${proxy.pid}) is recorded as this instance's access-logging ` +
            `proxy but does not identify itself as one. Run ` +
            `\`cinatra instance verify-exposure down\` and check that process before retrying.`,
        );
      }

      // WHICH PORT THE MAPPING NAMES. When a verified proxy is already running (the
      // sidecar was stopped, the proxy was not), its OWN recorded port is the only
      // port the mapping may name — writing the flag default there would publish
      // the tunnel at a port this mode never verified, possibly the app itself,
      // which would hand every descendant path straight past the exact match.
      const effectiveProxyPort = decideVerificationExposureProxyPort({
        live: proxyAlive,
        recorded: proxyState,
        requestedPort: flags.proxyPort,
        portWasExplicit: flags.proxyPortExplicit,
        upstreamPort: nextjsPort,
      });

      let startedProxy = false;
      if (!proxyAlive) {
        const pid = await startVerifyExposureProxy({
          statePath: proxyStatePath,
          logPath,
          proxyPort: effectiveProxyPort,
          upstreamPort: nextjsPort,
        });
        startedProxy = true;
        console.log(
          `Access-logging proxy started (pid ${pid ?? "?"}) on 127.0.0.1:${effectiveProxyPort} ` +
            `-> 127.0.0.1:${nextjsPort}.`,
        );
      }

      // From here on the proxy is running. ANY failure before the sidecar is
      // provisioned must take it back down again if THIS run started it —
      // otherwise a missing compose template or a failed render leaves a detached
      // orphan behind that nothing will stop by name.
      try {
        await publishVerificationExposureMapping();
      } catch (err) {
        if (startedProxy) await stopVerifyExposureProxy(proxyStatePath);
        throw err;
      }
      return;

    async function publishVerificationExposureMapping() {
        // The path-scoped mapping: ONE handler, keyed on the callback path, pointed
        // at the proxy rather than at the app.
        writeScopedTailscaleServeConfig({
          servePath,
          proxyPort: effectiveProxyPort,
          hostNetwork: false,
        });

        const templatePath = path.join(
          repoRoot,
          "docker",
          "wayflow",
          "compose.clone.template.yml",
        );
        if (!existsSync(templatePath)) {
          throw new Error(
            `Per-clone compose template missing at ${templatePath}. Is the clone runtime template present?`,
          );
        }
        const VERIFY_EXPOSURE_UNUSED_WAYFLOW_PORT = 39998;
        renderCloneComposeTemplate({
          templatePath,
          outPath: composePath,
          vars: {
            NEXTJS_PORT: effectiveProxyPort,
            // Deliberately-unused: only the `tailscale` service is brought up.
            WAYFLOW_PORT: VERIFY_EXPOSURE_UNUSED_WAYFLOW_PORT,
            WORKTREE_PATH: repoRoot,
            TS_HOSTNAME: tailscaleHostname,
            CLONE_STATE_DIR: runtimeDir,
            TAILSCALE_NETWORK_MODE: "bridge",
          },
        });

        const composeEnv = { ...process.env, TS_AUTHKEY: tsAuthkey };
        await runPostSidecarProvisioning(
          async (markProvisioned) => {
            const upResult = spawnSync(
              "docker",
              ["compose", "-p", projectName, "-f", composePath, "up", "-d", "tailscale"],
              {
                env: composeEnv,
                encoding: "utf8",
                stdio: ["ignore", "pipe", "pipe"],
                timeout: COMPOSE_UP_TIMEOUT_MS,
              },
            );
            const upStdout = scrubTailscaleAuthkey(upResult.stdout ?? "", tsAuthkey);
            const upStderr = scrubTailscaleAuthkey(upResult.stderr ?? "", tsAuthkey);
            if (upStdout) process.stdout.write(upStdout);
            if (upStderr) process.stderr.write(upStderr);
            if (upResult.error || upResult.status !== 0) {
              throw new Error(
                `docker compose up failed${
                  upResult.error?.code === "ETIMEDOUT" ? " (timed out)" : ` (exit ${upResult.status})`
                }.`,
              );
            }
            const tailscaleFunnel = await waitForTailscaleFunnelUrl({
              projectName,
              composePath,
              composeEnv,
              timeoutMs: 60_000,
            });
            // The durable outcome is the published sidecar itself. This mode
            // deliberately writes NOTHING into the app DB: the publicBaseUrl row
            // belongs to `instance tunnel` and to the operator-supplied URL surface,
            // and a narrow verification exposure must not be mistaken for the app's
            // real public URL.
            markProvisioned();
            const funnelUrl = tailscaleFunnel?.url ?? null;
            if (funnelUrl) {
              console.log(`Verification exposure origin: ${funnelUrl}`);
              console.log(`  Published path: ${funnelUrl.replace(/\/$/, "")}${VERIFICATION_EXPOSURE_MAPPED_PATH}`);
            } else {
              console.warn(
                "Tailscale sidecar started but did not surface a Funnel URL within 60s.",
              );
            }
          },
          async (cause) => {
            console.warn(
              `  Provisioning failed after the Tailscale sidecar came up (${
                cause?.code ?? cause?.name ?? "error"
              }) — tearing the sidecar down so nothing is left half-up.`,
            );
            if (!tearDownDevTunnelSidecar({ projectName, composePath })) {
              console.warn(
                "  Sidecar teardown did not complete — a Tailscale node may still be " +
                  "running for this instance. Run `cinatra instance verify-exposure down`.",
              );
            }
            await stopVerifyExposureProxy(proxyStatePath);
          },
        );

        console.log("");
        console.log(`cinatra instance verify-exposure up for ${slug}.`);
        console.log(
          `  Only ${VERIFICATION_EXPOSURE_MAPPED_PATH} is admitted — every other path is either ` +
            `unmapped at the edge or refused at the proxy, and neither reaches the app.`,
        );
        console.log(`  Access log: ${logPath}`);
        console.log(
          "  Prove it with `cinatra instance verify-exposure check`; take it down with " +
            "`cinatra instance verify-exposure down`.",
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// `cinatra instance tunnel <start|stop|status>`.
//
// This is a CLI verb, not a dev-boot hook: explicit, no surprise sidecars,
// independently testable, and composed with the flat `runCli` if-ladder exactly
// like `clone start/stop/status`. It brings a bare `pnpm dev` instance its OWN
// dedicated Tailscale Funnel, named by the single-source-of-truth identity
// classifier (`classifyDevTailscaleIdentity`).
//
// HARD CONSTRAINT: every piece of provisioning machinery is REUSED from
// clone-start by direct call — `renderCloneComposeTemplate`,
// `writeTailscaleServeConfig`, `autoMintTailscaleAuthKeyFromNango`,
// `waitForTailscaleFunnelUrl`, `writeClonePublicBaseUrl`, the hostname guard
// (`verifyRegisteredHostnameMatchesPrediction`) + the write-decision
// (`shouldWritePublicBaseUrl`). Nothing is forked /
// duplicated (regression-asserted in tests/dev-tunnel.test.mjs).
//
// The outcome here matches `runCloneStart`: derive funnelUrl → guard on the
// RAW registered Self.DNSName → optimistic immediate `writeClonePublicBaseUrl`
// into the MAIN app DB's `connector_config:mcp_server` row (the same row the
// dev tab reads) → one honest informational log line (NO background
// `/api/mcp/health` poll because this is a one-shot CLI that exits on
// event-loop drain) → on a guard mismatch a typed `TailscaleProvisionError`,
// NO write.
//
// Dev-only HARD GATE:
// refuses to run unless the configured runtime mode is "development", so
// a production main is NEVER Funnel-exposed (it keeps the operator-
// supplied URL model at /configuration/development?tab=tunnel).
//
// FAIL-CLOSED IDENTITY GATE (cinatra#2172):
// every runtime path is keyed by the instance's DERIVED identity, not by a
// hardcoded slug. An instance with no sanctioned identity is REFUSED before
// any filesystem or Docker side effect — it used to derive the reserved
// `cinatra-main` identity by fallthrough and write the reserved runtime
// directory, squatting state it does not own. The reserved `dev-main` slug
// survives (so the declared main's existing state is not orphaned) but is now
// reachable ONLY from the declared main identity. A real registered clone
// holding the computed slug would collide; we assert none exists before any
// side effect. `runDevTunnel` still deliberately bypasses `loadReadyCloneSlot`,
// using only the slug-parameterised PURE path builders.
async function runDevTunnel(argv) {
  const action = String(argv[0] ?? "").trim();
  if (action !== "start" && action !== "stop" && action !== "status") {
    throw new Error(
      `Unknown 'cinatra instance tunnel' sub-command "${argv[0] ?? ""}". ` +
        `Expected: cinatra instance tunnel <start|stop|status>.`,
    );
  }

  // --- shared preamble (all three sub-actions) ----------------------------
  // Intentional divergence from clone-start. clone-start uses
  // `findRepoRootFromWorktree()` (git --git-common-dir) because its template
  // changes only take effect once merged to main. dev-tunnel provisions THIS
  // dev instance (not a clone), so the local checkout's
  // `docker/wayflow/compose.clone.template.yml` IS the correct one — hence
  // `getRepoRoot()` (the cinatra-monorepo root: module-relative when run in
  // repo, or the operator's checkout when run standalone). Not an oversight.
  // (`instance tunnel` is dev-only and hard-refuses below, so the standalone path
  // would only ever apply to a local dev checkout anyway.)
  const repoRoot = getRepoRoot();
  const env = collectEnvironment(repoRoot);

  // Dev-only HARD REFUSAL. Fires BEFORE any Docker / Nango / DB work.
  if (readConfiguredRuntimeMode(env) !== "development") {
    throw new Error(
      "cinatra instance tunnel is development-only. Set CINATRA_RUNTIME_MODE=development " +
        "(this provisions a Tailscale sidecar for the local dev main; production " +
        "main must use the operator-supplied public URL at " +
        "/configuration/development?tab=tunnel).",
    );
  }

  // This instance's identity inputs from the checkout's `.env.local`.
  // `mainDatabase` is the OPTIONAL explicit declaration that this checkout IS
  // the dev main (cinatra#2172): it must name this instance's own database
  // ENDPOINT (`host:port/database`, or a full connection string). The reserved
  // main identity is DECLARED, never inferred — an undeclared, unisolated
  // instance has no identity and is refused below.
  const mainDbUrl =
    env.SUPABASE_DB_URL ?? process.env.SUPABASE_DB_URL ?? null;
  const mainSchema =
    env.SUPABASE_SCHEMA || process.env.SUPABASE_SCHEMA || "cinatra";
  const declaredMainDatabase =
    env.CINATRA_DEV_MAIN_DATABASE ?? process.env.CINATRA_DEV_MAIN_DATABASE ?? null;

  // --- identity gate (ALL THREE sub-actions, before ANY side effect) -------
  //
  // The identity now keys the runtime directory, so `stop` and `status` need it
  // too: `stop` runs `docker compose down` on the derived project, which under
  // the retired hardcoded slug let an unregistered instance tear down the dev
  // main's live sidecar.
  //
  // Cold-checkout posture (cinatra#1919) is preserved WITHOUT reopening that
  // hole. When NO extension declares the helper the identity is unknowable, so
  // this verb touches NOTHING — it never falls back to the reserved slug:
  //   - `status` reports an indeterminate identity (it never throws);
  //   - `stop` is a clean no-op that exits 0. Nothing can be running: `start`
  //     requires the helper, so this checkout never provisioned a tunnel
  //     through this verb;
  //   - `start` refuses.
  let helperModule = null;
  try {
    helperModule = await loadTailscaleHostnameModule();
  } catch (err) {
    if (err?.cinatraDevCliDeclarerMissing !== true) throw err;
    if (action === "status") {
      console.log("cinatra instance tunnel — tunnel status");
      console.log("  tunnel identity: (indeterminate — identity helper not installed)");
      console.log(
        "  Run `cinatra instance setup dev` to populate the extensions tree, then retry.",
      );
      return;
    }
    if (action === "stop") {
      console.log(
        "cinatra instance tunnel stopped: no tunnel identity is resolvable " +
          "(the identity helper is not installed), so nothing was torn down. " +
          "This verb never guesses an identity — run `cinatra instance setup dev` " +
          "if a tunnel really is running for this instance.",
      );
      return;
    }
    throw new Error(
      `cinatra instance tunnel ${action} cannot resolve this instance's tunnel ` +
        `identity: no installed extension provides the identity helper. Refusing ` +
        `to act on shared tunnel state without knowing which instance owns it. ` +
        `Run \`cinatra instance setup dev\` first.`,
    );
  }

  const identity = classifyDevTunnelIdentityFromModule(helperModule, {
    dbUrl: mainDbUrl,
    schema: mainSchema,
    mainDatabase: declaredMainDatabase,
  });
  if (!identity.ok) {
    const refusal =
      typeof helperModule.describeDevTailscaleIdentityRefusal === "function"
        ? helperModule.describeDevTailscaleIdentityRefusal(identity, mainDbUrl)
        : (identity.reason ?? "This dev instance has no sanctioned tunnel identity.");
    if (action === "status") {
      // `status` never throws — it reports, and touches nothing.
      console.log("cinatra instance tunnel — tunnel status");
      console.log(`  tunnel identity: NONE (${identity.code})`);
      console.log(refusal);
      return;
    }
    throw new Error(refusal);
  }

  const tailscaleHostname = identity.hostname;
  // Runtime state is keyed by the DERIVED identity. The reserved `dev-main`
  // slug is produced only for the declared main identity, so its existing
  // state keeps working and no other identity can reach it.
  const tunnelSlug = devTunnelRuntimeSlug(identity);
  const DEV_MAIN_INDEX = 0;

  // A real registered clone holding this slug would collide on the compose
  // project + runtime dir. `readRegistry` is a safe non-throwing reader; a
  // missing/empty registry just means "no clones", which is fine.
  let registeredClone = null;
  try {
    registeredClone = getClone(readRegistry(defaultRegistryPath()), tunnelSlug);
  } catch {
    registeredClone = null;
  }
  if (registeredClone) {
    throw new Error(
      `A registered clone named "${tunnelSlug}" exists — that name is ` +
        `reserved by 'cinatra instance tunnel' for this instance. Prune or ` +
        `rename the clone (it would collide on the compose project + runtime ` +
        `dir).`,
    );
  }

  // Per-identity runtime paths. These clone-runtime helpers are
  // slug-parameterised PURE path builders — passing the derived slug is the
  // lowest-risk reuse (no parallel path scheme invented).
  const runtimeDir = cloneRuntimeDir(tunnelSlug);
  const composePath = cloneComposePath(tunnelSlug);
  const servePath = cloneTailscaleServePath(tunnelSlug);
  const projectName = cloneComposeProjectName(tunnelSlug, DEV_MAIN_INDEX);
  // The local dev instance's Next.js port is the bare `pnpm dev` default
  // (3000) — NOT the 3100+ clone band.
  const nextjsPort = Number(env.PORT) || 3000;

  // Defence in depth behind the slug: no 30-char slug mapping can be
  // collision-free over 63-char hostnames, so the directory itself records its
  // FULL canonical owner and a mismatch refuses rather than sharing state.
  assertDevTunnelRuntimeDirOwnership({ runtimeDir, identity });

  if (action === "status") {
    // Never throws on "not running". Predicted hostname is already
    // computed; attempt a SHORT (3s) non-fatal probe for the registered
    // value and read whether publicBaseUrl is currently set in the main
    // DB (same metadata read helper `writeClonePublicBaseUrl` uses).
    // Short-circuit on `isComposeProjectUp` (one cheap call) so a down
    // project skips the ~3s / 3-spawn
    // `waitForTailscaleFunnelUrl` loop entirely — behaviour is identical
    // (registeredDnsName stays null when not running), just faster.
    let registeredDnsName = null;
    if (
      existsSync(composePath) &&
      isComposeAvailable() &&
      isComposeProjectUp(projectName)
    ) {
      try {
        const tailscaleFunnel = await waitForTailscaleFunnelUrl({
          projectName,
          composePath,
          composeEnv: process.env,
          timeoutMs: 3_000,
        });
        registeredDnsName = tailscaleFunnel?.registeredDnsName ?? null;
      } catch {
        registeredDnsName = null;
      }
    }
    const hostnameCheck = await verifyRegisteredHostnameMatchesPrediction({
      registered: registeredDnsName,
      dbUrl: mainDbUrl,
      schema: mainSchema,
      // cinatra#2172 — the reserved main identity is declared, never inferred.
      mainDatabase: declaredMainDatabase,
      // cinatra#1919 — discover the tailscale-hostname declarer from THIS
      // checkout (getRepoRoot()), not the loader's monorepo-relative default.
      repoRoot,
    });
    let publicBaseUrl = null;
    if (mainDbUrl) {
      const client = await createClient(mainDbUrl);
      try {
        await client.connect();
        const current = await readMetadataValue(
          client,
          mainSchema,
          MCP_SETTINGS_KEY,
          {},
        );
        publicBaseUrl =
          current && typeof current === "object"
            ? current.publicBaseUrl ?? null
            : null;
      } catch {
        publicBaseUrl = null;
      } finally {
        await client.end().catch(() => null);
      }
    }
    console.log("cinatra instance tunnel — Tailscale Funnel status");
    console.log(`  tunnel identity:     ${identity.kind} (${identity.key})`);
    console.log(`  runtime slug:        ${tunnelSlug}`);
    console.log(`  predicted hostname:  ${hostnameCheck.predicted}`);
    console.log(
      `  registered hostname: ${registeredDnsName ? hostnameCheck.registered : "(not running)"}`,
    );
    console.log(
      `  predicted == registered: ${
        registeredDnsName ? (hostnameCheck.ok ? "yes" : "NO (collision/unresolved)") : "n/a (not running)"
      }`,
    );
    console.log(
      `  publicBaseUrl in main DB: ${publicBaseUrl ? publicBaseUrl : "(not set)"}`,
    );
    return;
  }

  if (action === "stop") {
    // Best-effort teardown. NOTE the asymmetry vs `stopCloneRuntime`: that
    // clears a CLONE's isolated DB where the only publicBaseUrl source is
    // the clone Funnel, so an unconditional clear is safe there. This
    // writes the MAIN app DB's connector_config:mcp_server row — the SAME
    // row the operator-supplied URL surface at
    // /configuration/development?tab=tunnel reads/writes (source
    // "manual"). Only clear when dev-tunnel/clone owns the value (source
    // tailscale-auto / tailscale-funnel); an
    // operator-pasted manual URL (e.g. a named Cloudflare/ngrok tunnel)
    // must NOT be silently destroyed by `instance tunnel stop`.
    tearDownDevTunnelSidecar({ projectName, composePath });
    if (mainDbUrl) {
      const client = await createClient(mainDbUrl);
      let src = null;
      try {
        await client.connect();
        const current = await readMetadataValue(
          client,
          mainSchema,
          MCP_SETTINGS_KEY,
          {},
        );
        src =
          current && typeof current === "object"
            ? current.publicBaseUrlSource ?? null
            : null;
      } catch {
        src = null;
      } finally {
        await client.end().catch(() => null);
      }
      if (src === "tailscale-auto" || src === "tailscale-funnel") {
        try {
          await writeClonePublicBaseUrl(mainDbUrl, null, { schemaName: mainSchema });
          console.log(
            `cinatra instance tunnel stopped for ${tunnelSlug}; publicBaseUrl cleared.`,
          );
        } catch (err) {
          console.warn(
            `  Failed to clear publicBaseUrl in main DB: ${err?.message ?? err}`,
          );
        }
      } else {
        console.log(
          `cinatra instance tunnel stopped for ${tunnelSlug}; left operator-set ` +
            `publicBaseUrl (source: ${src ?? "unknown"}) untouched.`,
        );
      }
      return;
    }
    console.log(
      `cinatra instance tunnel stopped for ${tunnelSlug}; publicBaseUrl cleared.`,
    );
    return;
  }

  // --- action === "start" -------------------------------------------------

  // `tailscaleHostname` came from the identity gate above — the SINGLE source
  // of truth (`classifyDevTailscaleIdentity`). Never re-derived by hand, and
  // never a fallthrough to the reserved literal.

  // 1. Idempotency: skip if this identity's compose project is already up.
  if (isComposeProjectUp(projectName)) {
    console.log(`cinatra instance tunnel already running for ${tunnelSlug}.`);
    return;
  }

  // 2. Compose availability + image.
  if (!isComposeAvailable()) {
    throw new Error("`docker compose` is not available on PATH.");
  }
  ensureWayflowImage({ repoRoot });

  // 3. Mint the auth-key. TS_AUTHKEY env wins; else mint from Nango.
  //    Wrap the Nango mint in try/catch surfacing TailscaleApiError.code
  //    without leaking secrets — exactly as runCloneStart does.
  let tsAuthkey = process.env.TS_AUTHKEY ?? "";
  /** @type {"env" | "nango"} */
  let tailscaleAuthkeySource = "env";
  if (tsAuthkey.length > 0) {
    validateTailscaleAuthkey(tsAuthkey);
    tailscaleAuthkeySource = "env";
  } else {
    // Lazy-load the connector's typed error so the `instanceof` check in the
    // catch resolves at runtime (the extension is present on this post-config
    // provisioning path).
    const { TailscaleApiError } = await loadTailscaleApiModule();
    let mintedFromNango = null;
    try {
      mintedFromNango = await autoMintTailscaleAuthKeyFromNango(mainDbUrl);
    } catch (err) {
      // Both the connector's `TailscaleApiError` (API-key mint) and the OAuth
      // proxy-mint's `TailscaleProxyMintError` (marked `err.tailscale`) carry a
      // sanitised `.code`/`.message` (never a secret/token/key/body).
      if ((err instanceof TailscaleApiError) || err?.tailscale === true) {
        throw new Error(
          `No Tailscale auth-key: Nango mint failed (${err.code} — ${err.message}). ` +
            `Set TS_AUTHKEY or connect Tailscale at /connectors/tailscale.`,
        );
      }
      throw new Error(
        `No Tailscale auth-key: Nango mint failed (${err?.name ?? "unknown error"}). ` +
          `Set TS_AUTHKEY or connect Tailscale at /connectors/tailscale.`,
      );
    }
    if (!mintedFromNango) {
      throw new Error(
        "No Tailscale auth-key: set TS_AUTHKEY or connect Tailscale at /connectors/tailscale.",
      );
    }
    validateTailscaleAuthkey(mintedFromNango);
    tsAuthkey = mintedFromNango;
    tailscaleAuthkeySource = "nango";
    console.log(
      "Tailscale auth-key minted from Nango `cinatra-tailscale` (dev-tunnel).",
    );
  }

  // 4. CLAIM the runtime directory for this identity BEFORE the first write
  //    into it (an exclusive-create of the ownership manifest — two concurrent
  //    runs on one slug cannot both win), so a crash mid-provision still leaves
  //    the directory provably owned.
  const { adoptedPreManifestState } = claimDevTunnelRuntimeDir({ runtimeDir, identity });
  if (adoptedPreManifestState) {
    console.warn(
      `  NOTE: adopted pre-existing tunnel state in ${runtimeDir} that predates ` +
        `ownership tracking; recording this instance as its owner. If that state ` +
        `was provisioned by a DIFFERENT instance, stop this tunnel and remove ` +
        `the directory.`,
    );
  }

  //    Tailscale serve config — bridge networking (host-network is the
  //    Linux-only clone affordance; dev-tunnel uses bridge, so the
  //    sidecar proxies to host.docker.internal:<nextjsPort>, which
  //    writeTailscaleServeConfig already produces for hostNetwork:false).
  //    cinatra-cli#177 — no hostname goes in: the serve keys are the
  //    `${TS_CERT_DOMAIN}` placeholder the sidecar resolves to its own FQDN.
  writeTailscaleServeConfig({
    servePath,
    nextjsPort,
    hostNetwork: false,
  });

  // 5. Render this identity's compose.yml from the SAME clone template, then
  //    bring up ONLY the `tailscale` service: the dev instance already runs
  //    its own Next.js + WayFlow via `pnpm dev`, so starting wayflow/next
  //    here would clash on ports. WAYFLOW_PORT is set
  //    to an intentionally-unused high port (the wayflow service is never
  //    started, so the value is inert — it only satisfies the template
  //    substitution).
  const DEV_MAIN_UNUSED_WAYFLOW_PORT = 39999;
  const templatePath = path.join(
    repoRoot,
    "docker",
    "wayflow",
    "compose.clone.template.yml",
  );
  if (!existsSync(templatePath)) {
    throw new Error(
      `Per-clone compose template missing at ${templatePath}. Is the clone runtime template present?`,
    );
  }
  renderCloneComposeTemplate({
    templatePath,
    outPath: composePath,
    vars: {
      NEXTJS_PORT: nextjsPort,
      // Deliberately-unused: only the `tailscale` service is brought up.
      WAYFLOW_PORT: DEV_MAIN_UNUSED_WAYFLOW_PORT,
      WORKTREE_PATH: repoRoot,
      TS_HOSTNAME: tailscaleHostname,
      CLONE_STATE_DIR: runtimeDir,
      TAILSCALE_NETWORK_MODE: "bridge",
    },
  });

  const composeEnv = { ...process.env, TS_AUTHKEY: tsAuthkey };
  // Start ONLY the tailscale service (mirror how clone-start scopes
  // services.push("tailscale") — but here that is the ONLY service).
  composeEnv.TS_AUTHKEY = tsAuthkey;

  // Then: derive funnelUrl → guard on the RAW registered Self.DNSName →
  // optimistic immediate write into the MAIN app DB's connector_config:mcp_server
  // row → one honest informational log line (NO background poll in a one-shot
  // CLI) → on a guard mismatch a typed TailscaleProvisionError, NO write. The
  // same shared path as runCloneStart.
  //
  // cinatra-cli#176 — everything from `compose up` on runs under a teardown guard.
  // A THROWN failure before the publicBaseUrl write is durable (a `compose up`
  // that fails or TIMES OUT after the container already started, a dev-CLI
  // module that will not resolve, a dead `compose exec`, a failed DB write)
  // tears the sidecar down and rethrows the ORIGINAL error, instead of leaving
  // a registered Tailscale node that the next `start` short-circuits on and
  // reports as "already running". The window opens BEFORE the up spawn on
  // purpose: `compose up` can leave a container behind on the error/timeout
  // path, and a `compose down` for a project that never came up is a no-op.
  // `markProvisioned()` closes the guard the instant the write lands, so a
  // later throw can never undo a good tunnel.
  // Scope: only THROWS. A typed non-ok hostname check and a Funnel URL that
  // never surfaces are RETURNED decisions — their policy is untouched here.
  await runPostSidecarProvisioning(
    async (markProvisioned) => {
      const upArgs = [
        "compose",
        "-p",
        projectName,
        "-f",
        composePath,
        "up",
        "-d",
        "tailscale",
      ];
      const upResult = spawnSync("docker", upArgs, {
        env: composeEnv,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        // Finite safety bound (cinatra#260 Step 3): the auto-bring-up from `cinatra
        // setup dev` calls this — a hung `compose up` must not block setup forever.
        // On timeout spawnSync kills the child; the throw below surfaces it (soft-
        // failed by the setup caller).
        timeout: COMPOSE_UP_TIMEOUT_MS,
      });
      const upStdout = scrubTailscaleAuthkey(upResult.stdout ?? "", tsAuthkey);
      const upStderr = scrubTailscaleAuthkey(upResult.stderr ?? "", tsAuthkey);
      if (upStdout) process.stdout.write(upStdout);
      if (upStderr) process.stderr.write(upStderr);
      if (upResult.error || upResult.status !== 0) {
        throw new Error(
          `docker compose up failed${
            upResult.error?.code === "ETIMEDOUT" ? " (timed out)" : ` (exit ${upResult.status})`
          }.`,
        );
      }

      const tailscaleFunnel = await waitForTailscaleFunnelUrl({
        projectName,
        composePath,
        composeEnv,
        timeoutMs: 60_000,
      });
      const funnelUrl = tailscaleFunnel?.url ?? null;
      // Guard the RAW registered Self.DNSName, never a prediction-reconstructed
      // value, because that would be circular.
      const registeredDnsName = tailscaleFunnel?.registeredDnsName ?? null;
      if (funnelUrl) {
        console.log(`Tailscale Funnel URL: ${funnelUrl}`);
        const hostnameCheck = await verifyRegisteredHostnameMatchesPrediction({
          registered: registeredDnsName,
          dbUrl: mainDbUrl,
          schema: mainSchema,
          // cinatra#2172 — the reserved main identity is declared, never inferred.
          mainDatabase: declaredMainDatabase,
          // cinatra#1919 — discover the tailscale-hostname declarer from THIS
          // checkout (getRepoRoot()), not the loader's monorepo-relative default.
          repoRoot,
        });
        // Tag the source so the dev tab can distinguish auto-provisioned
        // (Nango OAuth client) from operator-pasted URLs.
        const urlSource =
          tailscaleAuthkeySource === "nango" ? "tailscale-auto" : "tailscale-funnel";
        if (shouldWritePublicBaseUrl({ funnelUrl, hostnameCheck })) {
          // Honor the resolved SUPABASE_SCHEMA (cinatra#260 Step 3 codex must-fix):
          // a non-default-schema dev main must NOT have its publicBaseUrl written
          // into a hardcoded "cinatra" schema as a side effect.
          await writeClonePublicBaseUrl(mainDbUrl, funnelUrl, { source: urlSource, schemaName: mainSchema });
          // The durable outcome has landed: the sidecar is in service and must
          // survive any later failure in this function.
          markProvisioned();
          // A detached reachability poll is architecturally incoherent in a
          // one-shot non-daemon CLI: the process exits on event-loop drain and the
          // unref'd inter-iteration timer makes the loop unreachable after the
          // first failed probe. The optimistic write above is the fix; the URL is
          // deterministic and proven byte-identical to `Self.DNSName`.
          // Reachability is propagation timing outside this CLI's lifecycle, so it
          // is stated honestly in one line and the command exits promptly. No
          // probe, no timers.
          console.log(
            `  publicBaseUrl written (source: ${urlSource}). Tailscale Funnel ` +
              `cert/DNS for a fresh node typically takes a few minutes to ` +
              `propagate — the URL is deterministic and correct; it becomes ` +
              `reachable once propagation completes. (One-shot CLI does not ` +
              `probe.)`,
          );
        } else {
          const err = hostnameCheck.error;
          console.warn(
            `  Tailscale hostname check failed: ${
              err instanceof TailscaleProvisionError
                ? `${err.code} — ${err.message}`
                : err?.message ?? "unknown"
            }. publicBaseUrl NOT written.`,
          );
        }
      } else {
        console.warn(
          "Tailscale sidecar started but did not surface a Funnel URL within 60s.",
        );
      }
    },
    (cause) => {
      // SECRET BOUNDARY: name the failure class, never re-echo a payload — the
      // original error propagates to the CLI entrypoint, which prints it.
      console.warn(
        `  Provisioning failed after the Tailscale sidecar came up (${
          cause?.code ?? cause?.name ?? "error"
        }) — tearing the sidecar down so nothing is left half-up.`,
      );
      // A cleanup that could NOT complete must be named: the operator is the
      // only one who can finish it, and silence here would recreate exactly the
      // half-up state this guard exists to prevent.
      if (!tearDownDevTunnelSidecar({ projectName, composePath })) {
        console.warn(
          "  Sidecar teardown did not complete — a Tailscale node may still be " +
            "running for this instance. Run `cinatra instance tunnel stop`.",
        );
      }
    },
  );

  console.log("");
  console.log(`cinatra instance tunnel started for ${tunnelSlug}.`);
  console.log(`  Funnel:  https://${tailscaleHostname}.<tailnet>.ts.net`);
  console.log(
    "  The dev tab at /configuration/development?tab=tunnel now reflects this URL.",
  );
}

function readPidFromFile(pidPath) {
  try {
    const raw = readFileSync(pidPath, "utf8");
    const first = raw.split("\n", 1)[0]?.trim();
    if (!first) return null;
    const pid = Number.parseInt(first, 10);
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function readEnvVarFromWorktree(worktreePath, key) {
  const envPath = path.join(worktreePath, ".env.local");
  if (!existsSync(envPath)) return null;
  const { values } = readEnvFileOrdered(envPath);
  return values[key] ?? null;
}

function readEnvFileSnapshot(envPath) {
  if (!existsSync(envPath)) return {};
  const { values } = readEnvFileOrdered(envPath);
  return values;
}

// cinatra-cli#177 — the serve/funnel keys MUST be the node's tailnet-qualified
// FQDN (`<host>.<tailnet>.ts.net:443`): tailscaled matches incoming Funnel
// conns against these keys and REJECTS anything else (daemon log:
// `handleIngress: got ingress conn for unconfigured <fqdn>:443; rejecting`,
// seen from outside as connect-then-TLS-EOF). Keying on the bare device
// hostname produced exactly that rejection. The FQDN is only knowable AFTER
// the node registers, so the generated file carries containerboot's LITERAL
// `${TS_CERT_DOMAIN}` placeholder: the tailscale/tailscale sidecar replaces
// it with the daemon-reported cert domain — the tailnet-qualified name,
// MagicDNS collision suffix included — and (re-)applies TS_SERVE_CONFIG when
// that domain surfaces (verified in containerboot `readServeConfig` /
// `watchServeConfigChanges` at the v1.78.3 tag the compose template pins).
// A hostname-derived prediction could carry neither the tailnet name nor a
// collision suffix, so the serve config is deliberately identity-INDEPENDENT:
// the device identity stays on the compose side (TS_HOSTNAME) and is guarded
// post-registration by `verifyRegisteredHostnameMatchesPrediction`.
//
// NB: a plain double-quoted string, NEVER a template literal — JS
// interpolation would swallow the placeholder the daemon needs byte-for-byte.
const TAILSCALE_SERVE_FQDN_KEY = "${TS_CERT_DOMAIN}:443";

function buildTailscaleServeConfig({ nextjsPort, hostNetwork }) {
  const backend = hostNetwork
    ? `http://127.0.0.1:${nextjsPort}`
    : `http://host.docker.internal:${nextjsPort}`;
  return {
    TCP: { 443: { HTTPS: true } },
    Web: {
      [TAILSCALE_SERVE_FQDN_KEY]: {
        Handlers: { "/": { Proxy: backend } },
      },
    },
    AllowFunnel: { [TAILSCALE_SERVE_FQDN_KEY]: true },
  };
}

function writeTailscaleServeConfig({ servePath, nextjsPort, hostNetwork }) {
  ensureDirOf(servePath);
  writeFileSync(
    servePath,
    JSON.stringify(buildTailscaleServeConfig({ nextjsPort, hostNetwork }), null, 2),
    { mode: 0o600 },
  );
}

/**
 * Poll `tailscale status --json` until `Self.DNSName` is registered.
 *
 * Returns BOTH the massaged Funnel URL AND the RAW `Self.DNSName` exactly
 * as Tailscale reported it (trailing dot and
 * any MagicDNS `-1` collision suffix preserved). The hostname guard
 * (`verifyRegisteredHostnameMatchesPrediction`) MUST see the raw
 * registered value — never a URL reconstructed from the prediction —
 * otherwise it would validate the prediction against itself (circular,
 * defeating collision detection).
 *
 * @returns {Promise<{ url: string, registeredDnsName: string } | null>}
 *   `null` if no `.ts.net` `Self.DNSName` surfaced within `timeoutMs`.
 */
async function waitForTailscaleFunnelUrl({ projectName, composePath, composeEnv, timeoutMs = 60_000 }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = spawnSync(
      "docker",
      ["compose", "-p", projectName, "-f", composePath, "exec", "-T", "tailscale", "tailscale", "status", "--json"],
      // Per-spawn timeout (cinatra#260 Step 3 codex must-fix): a HUNG
      // `docker compose exec` would otherwise never let the `timeoutMs` loop
      // deadline be reached, so `cinatra instance setup dev` auto-bring-up could hang.
      // A single status read is fast; cap it well under the loop interval so a
      // stuck exec is killed and the loop's deadline check stays authoritative.
      {
        env: composeEnv,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: TAILSCALE_STATUS_SPAWN_TIMEOUT_MS,
      },
    );
    if (result.status === 0 && result.stdout) {
      try {
        const json = JSON.parse(result.stdout);
        const dnsName = json?.Self?.DNSName;
        if (typeof dnsName === "string" && dnsName.endsWith(".ts.net.")) {
          // Tailscale DNS names include a trailing dot; strip it for the
          // URL only — `registeredDnsName` keeps the raw value for validation.
          return { url: `https://${dnsName.replace(/\.$/, "")}`, registeredDnsName: dnsName };
        }
        if (typeof dnsName === "string" && dnsName.endsWith(".ts.net")) {
          return { url: `https://${dnsName}`, registeredDnsName: dnsName };
        }
      } catch {
        // continue polling
      }
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
  return null;
}

/**
 * Read the Tailscale API access token stored on the Nango `cinatra-tailscale`
 * connection via HTTP. No
 * `@nangohq/node` dep — matches the CLI's minimal-dep doctrine.
 *
 * Uses Nango's built-in `tailscale-api-key` provider (`auth_mode: API_KEY`).
 * The token lives at the **connection** level (API_KEY can't go at
 * integration level per Nango's public schema). We GET the connection
 * and read `credentials.apiKey` + `connection_config.organizationName`.
 *
 * Uses `discoverBootstrapNangoSettings(...)` so the same multi-source URL
 * + secret discovery the rest of the CLI uses also feeds this helper —
 * `/tmp/nango/.env`, default server URL, local Nango DB read for the
 * secret. Bare `process.env.NANGO_*` is not sufficient on a typical local
 * setup where Nango is brought up via `pnpm services` and the operator
 * never exports the secret.
 *
 * Returns `null` when:
 *   - Nango is not configured (neither env nor local discovery resolves)
 *   - HTTP GET fails (404, network error, etc.)
 *   - response body lacks a non-empty `credentials.apiKey`
 *
 * Never throws — the caller falls through to local-only mode.
 *
 * @returns {Promise<{ apiKey: string, tailnet: string } | null>}
 */
async function readTailscaleCredentialFromNango() {
  const runtimeMode = String(process.env.CINATRA_RUNTIME_MODE ?? "").trim() || "development";
  let nangoSettings;
  try {
    nangoSettings = await discoverBootstrapNangoSettings(process.env, runtimeMode);
  } catch {
    return null;
  }
  const serverUrl = nangoSettings?.serverUrl;
  const secretKey = nangoSettings?.secretKey;
  if (!serverUrl || !secretKey) {
    return null;
  }
  // Nango's public GET /connection endpoint requires `provider_config_key`
  // in the query. API_KEY credentials don't expire — no force_refresh
  // needed.
  const base = String(serverUrl).replace(/\/+$/, "");
  const url = `${base}/connection/cinatra-tailscale?provider_config_key=cinatra-tailscale`;
  let response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${secretKey}` },
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  /**
   * @type {{
   *   credentials?: { apiKey?: unknown };
   *   connection_config?: { organizationName?: unknown };
   * } | null}
   */
  let payload;
  try {
    payload = await response.json();
  } catch {
    return null;
  }
  const apiKey =
    typeof payload?.credentials?.apiKey === "string"
      ? payload.credentials.apiKey.trim()
      : "";
  if (!apiKey) return null;
  const orgName =
    typeof payload?.connection_config?.organizationName === "string"
      ? payload.connection_config.organizationName.trim()
      : "";
  // Fall back to `-` (token's home tailnet) for blank organizationName.
  return { apiKey, tailnet: orgName || "-" };
}

/**
 * Read the operator-configured Tailscale auth config from the local
 * `connector_config:tailscale` row.
 *
 * Returns the clone-tag (both auth modes) plus the OAuth-mode wiring the
 * connector persists when the operator connects via the OAuth-client mode:
 *   - `authMode`: `"oauth"` selects the Design-C proxy-mint path; anything else
 *     (or a fresh/absent row) keeps the legacy `"api_key"` path.
 *   - `oauthConnectionId`: the Nango-generated connection id (NOT a secret) the
 *     proxy needs as its `Connection-Id`. The worker uses an
 *     `environment:proxy`-scoped Nango key and so cannot list connections — the
 *     connector persists this id here for the worker to read.
 *   - `oauthProviderConfigKey` / `tailnet`: defaults `cinatra-tailscale-oauth`
 *     and `-`.
 *
 * Every field independently falls back, so a partially-written or legacy row
 * degrades safely to API-key mode. Never throws past this boundary, but it
 * distinguishes a clean read (`readOk: true`, row present or absent) from a DB
 * read FAILURE (`readOk: false`) so the caller can refuse to silently pick
 * API-key mode on an OAuth-provisioned worker when the mode is unknowable.
 *
 * @param {string} cloneConnString
 * @returns {Promise<{ readOk: boolean, cloneTag: string, authMode: "oauth" | "api_key", oauthConnectionId: string | null, oauthProviderConfigKey: string, tailnet: string }>}
 */
async function readTailscaleAuthConfigFromClone(cloneConnString) {
  const fallback = {
    readOk: false,
    cloneTag: "tag:cinatra-clone",
    authMode: /** @type {"api_key"} */ ("api_key"),
    oauthConnectionId: null,
    oauthProviderConfigKey: TAILSCALE_OAUTH_PROVIDER_CONFIG_KEY,
    tailnet: "-",
  };
  const client = await createClient(cloneConnString);
  try {
    await client.connect();
    const raw = await readMetadataValue(client, "cinatra", "connector_config:tailscale", null);
    // A clean read with no row (or a non-object row) is a LEGITIMATE api_key /
    // unconfigured state — readOk stays true (not a failure).
    if (!raw || typeof raw !== "object") return { ...fallback, readOk: true };
    const r = /** @type {Record<string, unknown>} */ (raw);
    const cloneTag =
      typeof r.cloneTag === "string" && r.cloneTag.startsWith("tag:")
        ? r.cloneTag
        : "tag:cinatra-clone";
    const authMode = r.authMode === "oauth" ? "oauth" : "api_key";
    const oauthConnectionId =
      typeof r.oauthConnectionId === "string" && r.oauthConnectionId.trim()
        ? r.oauthConnectionId.trim()
        : null;
    const oauthProviderConfigKey =
      typeof r.oauthProviderConfigKey === "string" && r.oauthProviderConfigKey.trim()
        ? r.oauthProviderConfigKey.trim()
        : TAILSCALE_OAUTH_PROVIDER_CONFIG_KEY;
    const tailnet =
      typeof r.tailnet === "string" && r.tailnet.trim() ? r.tailnet.trim() : "-";
    return { readOk: true, cloneTag, authMode, oauthConnectionId, oauthProviderConfigKey, tailnet };
  } catch {
    // DB read FAILED — mode is unknowable. readOk:false (fallback default).
    return fallback;
  } finally {
    try {
      await client.end();
    } catch {
      // ignore
    }
  }
}

/**
 * Resolve the dedicated Tailscale device hostname for THIS clone so the
 * dev-tab flyout's predicted URL equals the URL the sidecar actually
 * registers.
 *
 * The hostname is a pure deterministic derivation from the clone's
 * immutable isolation inputs (its `SUPABASE_DB_URL` database name +
 * `SUPABASE_SCHEMA`) — the SAME `deriveDevTailscaleHostname` the app's
 * flyout preview uses. No DB persistence (the persisted-value approach
 * is a stale-cache bug vector). The ONE exception is the backfill cohort: a
 * clone already provisioned with persistent Tailscale state already has a live
 * MagicDNS node under the legacy `cinatra-<slug>-<index>` name (its
 * persistent `tailscale-state` dir is non-empty). For those, keep the
 * legacy name so the live URL doesn't churn.
 *
 * Never throws past this boundary — any failure falls back to the
 * deterministic derivation (and finally the legacy name).
 *
 * @param {object} args
 * @param {string} args.cloneConnString  clone's SUPABASE_DB_URL
 * @param {string} args.schemaName  the clone's SUPABASE_SCHEMA
 * @param {string} args.legacyHostname  `cinatra-<slug>-<index>`
 * @param {string} args.stateDir  cloneTailscaleStateDir(slug)
 * @returns {Promise<string>}
 */
async function resolveCloneTailscaleHostname({
  cloneConnString,
  schemaName,
  legacyHostname,
  stateDir,
}) {
  // Backfill cohort: already-provisioned clone keeps its legacy
  // MagicDNS name so the live Funnel URL doesn't churn on the first
  // post-upgrade restart.
  try {
    if (existsSync(stateDir) && readdirSync(stateDir).length > 0) {
      return legacyHostname;
    }
  } catch {
    // fall through to fresh derivation
  }
  // Fresh: pure deterministic classification, identical to the app preview. The
  // connector identity helper is loaded lazily (present on this post-config
  // path); an absent extension falls through to the legacy name, honoring this
  // function's "never throws past this boundary" contract.
  //
  // cinatra#2172 — the fallback is NARROW and deliberately safe: `legacyHostname`
  // is `cinatra-<slug>-<index>`, which is UNIQUE PER CLONE SLOT and can never be
  // the reserved main identity, so falling back cannot bypass the fail-closed
  // classification into a squat. A clone that classifies as unregistered is
  // announced rather than silently downgraded.
  let helperModule = null;
  try {
    helperModule = await loadTailscaleHostnameModule();
  } catch {
    return legacyHostname;
  }
  try {
    const identity = classifyDevTunnelIdentityFromModule(helperModule, {
      dbUrl: cloneConnString,
      schema: schemaName,
    });
    if (identity.ok) return identity.hostname;
    console.warn(
      `  Clone has no classified tunnel identity (${identity.code}); using the ` +
        `per-slot name "${legacyHostname}". ${identity.reason ?? ""}`.trim(),
    );
    return legacyHostname;
  } catch (err) {
    console.warn(
      `  Could not classify the clone's tunnel identity (${err?.message ?? err}); ` +
        `using the per-slot name "${legacyHostname}".`,
    );
    return legacyHostname;
  }
}

/**
 * Auto-mint a Tailscale auth-key for THIS clone from Nango. Called from
 * `runCloneStart` / `runDevTunnel` when `TS_AUTHKEY` env is unset.
 *
 * Two auth modes, selected by the local `connector_config:tailscale` row:
 *
 *   - **OAuth-client mode (Design C)** — when `authMode === "oauth"` and an
 *     `oauthConnectionId` is present: mint via the **Nango Proxy**
 *     (`mintTailscaleAuthKeyViaNangoProxy`). The worker receives ONLY the
 *     auth-key — never the OAuth client secret, never the 1h access token —
 *     and reads NO credentials (its Nango key is `environment:proxy`-scoped).
 *     A `null` return means the OAuth connection is confirmed-absent → we fall
 *     through to the API-key path. A typed `TailscaleProxyMintError`
 *     (401/403/429/5xx/network) PROPAGATES — we never silently downgrade a
 *     real OAuth failure to the API-key path.
 *
 *   - **API-key mode (legacy, unchanged)** — the stored `tskey-api-…` token is
 *     used directly as the Bearer for the Tailscale auth-key endpoint (no OAuth
 *     exchange).
 *
 * Tag is whatever the operator configured (default `tag:cinatra-clone`).
 * Returns `null` when neither mode yields a credential (caller falls through to
 * local-only mode). Throws on mint errors (caller surfaces the typed code).
 *
 * @param {string} cloneConnString — clone DB conn string; reads the auth config.
 * @returns {Promise<string | null>} the minted `tskey-auth-…` value, or null
 */
async function autoMintTailscaleAuthKeyFromNango(cloneConnString) {
  const cfg = await readTailscaleAuthConfigFromClone(cloneConnString);

  // Fail-closed guard for OAuth-PROVISIONED workers: if the clone-DB read of the
  // auth config FAILED (mode unknowable) AND this worker carries an
  // environment:proxy key (i.e. it was provisioned for OAuth), refuse to
  // silently treat the worker as API-key mode — surface the error instead.
  // API-key-only workers (no proxy key) keep their legacy resilience: an
  // unreadable config degrades to the API-key path as before.
  if (!cfg.readOk && String(process.env.NANGO_PROXY_SECRET_KEY ?? "").trim()) {
    throw new TailscaleProxyMintError(
      "tailscale.oauth_misconfigured",
      "Could not read the local Tailscale auth config on an OAuth-provisioned worker " +
        "(NANGO_PROXY_SECRET_KEY is set); refusing to fall back to API-key mode.",
    );
  }

  // OAuth-client mode (Design C): mint via the Nango Proxy, and FAIL CLOSED.
  // Once the operator has selected OAuth (`authMode === "oauth"`), there is NO
  // runtime downgrade to the API-key path — every failure (no environment:proxy
  // key, no persisted connection id, any non-2xx, network/timeout) THROWS.
  // Nango's proxy exposes no reliable "connection absent" signal (probe: a
  // missing connection is a bare 400 `server_error`), so there is nothing safe
  // to treat as fall-back-eligible; mode selection lives upstream in the
  // connector-persisted `authMode`, never in a proxy error. A broken OAuth
  // setup must surface, not silently mint via a stale/over-scoped API key.
  // cinatra-ai/tailscale-connector#23 (Codex-converged).
  if (cfg.authMode === "oauth") {
    const proxy = discoverProxyNangoSettings(process.env);
    if (!proxy.serverUrl || !proxy.secretKey) {
      throw new TailscaleProxyMintError(
        "tailscale.oauth_misconfigured",
        "Tailscale OAuth mode is selected but no environment:proxy Nango key is configured " +
          "(set NANGO_PROXY_SECRET_KEY — scoped to environment:proxy — on the clone worker).",
      );
    }
    if (!cfg.oauthConnectionId) {
      throw new TailscaleProxyMintError(
        "tailscale.oauth_misconfigured",
        "Tailscale OAuth mode is selected but no OAuth connection id is persisted. " +
          "Reconnect Tailscale (OAuth client) from the connector.",
      );
    }
    const { authKey } = await mintTailscaleAuthKeyViaNangoProxy({
      serverUrl: proxy.serverUrl,
      secretKey: proxy.secretKey,
      connectionId: cfg.oauthConnectionId,
      providerConfigKey: cfg.oauthProviderConfigKey,
      tailnet: cfg.tailnet,
      tags: [cfg.cloneTag],
    });
    return authKey;
  }

  // API-key mode (legacy): the API token IS the Bearer — no OAuth exchange.
  const cred = await readTailscaleCredentialFromNango();
  if (!cred) return null;
  // Lazy-load the connector mint helper (present on this post-config path; the
  // early `return null` above avoids loading it when Nango has no credential).
  const { mintTailscaleAuthKey } = await loadTailscaleApiModule();
  const { authKey } = await mintTailscaleAuthKey({
    accessToken: cred.apiKey,
    tailnet: cred.tailnet,
    // Operator-chosen tag for least-privilege scoping. The API token must
    // have been authorised for this tag in the operator's Tailscale ACL.
    tags: [cfg.cloneTag],
    ephemeral: true,
    preauthorized: true,
    reusable: false,
  });
  return authKey;
}

/**
 * Write `publicBaseUrl` into a clone's `connector_config:mcp_server` row.
 *
 * `options.source` lets callers tag the write with a non-default
 * `publicBaseUrlSource`. The default (`"manual"`) is preserved for existing
 * setup/teardown callers; the auto-tunnel path in `runCloneStart` passes
 * `{ source: "tailscale-auto" }` so the dev tab can distinguish
 * operator-pasted from auto-provisioned URLs.
 *
 * `options.schemaName` selects the workspace schema the metadata row lives in.
 * It DEFAULTS to `"cinatra"` so every pre-existing caller (clone start/stop,
 * dev-tunnel) is byte-unchanged. The `cinatra#260` Step-3 setup helper
 * (`ensureDevPublicMcpUrl`) passes the runtime-resolved `SUPABASE_SCHEMA` so a
 * non-default-schema dev instance writes the URL into its OWN schema, never a
 * hardcoded `"cinatra"` (codex must-fix).
 *
 * @param {string} cloneConnString
 * @param {string | null} url
 * @param {{ source?: "manual" | "tailscale-auto" | "tailscale-funnel", schemaName?: string }} [options]
 */
async function writeClonePublicBaseUrl(cloneConnString, url, options) {
  const schemaName = options?.schemaName?.trim() || "cinatra";
  const client = await createClient(cloneConnString);
  await client.connect();
  try {
    const current = await readMetadataValue(client, schemaName, MCP_SETTINGS_KEY, {});
    const next = buildMcpPublicBaseUrlRow(current, url, options);
    await writeMetadataValue(client, schemaName, MCP_SETTINGS_KEY, next);
  } finally {
    await client.end().catch(() => null);
  }
}

// Lock-free stop teardown. The CALLER must already hold the per-clone
// runtime lock (runCloneStop acquires it; runClonePrune holds it across the
// whole destructive sequence). Extracted so prune can stop a running clone
// WITHOUT re-acquiring the lock (which would EEXIST-throw against its own
// held lock. This also prevents a concurrent `clone start` from grabbing the
// lock between stop releasing it and prune's DROP DATABASE.
async function stopCloneRuntime(slug, slot) {
  const projectName = cloneComposeProjectName(slug, slot.index);
  const composePath = cloneComposePath(slug);
  const pidPath = clonePidPath(slug);
  // Always use the registry's worktree path, never the caller cwd. The
  // ExitWorktree teardown hook `cd`s to the main repo before calling stop;
  // reading the caller-cwd `.env.local` there would clear publicBaseUrl in
  // the MAIN app DB instead of the clone DB.
  const worktreePath = slot.worktreePath;

  // Clear publicBaseUrl in the clone DB BEFORE bringing anything down, so a
  // stale Funnel URL doesn't linger across a stop.
  const cloneUrl = readEnvVarFromWorktree(worktreePath, "SUPABASE_DB_URL");
  if (cloneUrl) {
    try {
      await writeClonePublicBaseUrl(cloneUrl, null);
    } catch (err) {
      console.warn(`  Failed to clear publicBaseUrl in clone DB: ${err?.message ?? err}`);
    }
  }

  // Stop docker compose stack (best-effort).
  if (existsSync(composePath) && isComposeAvailable()) {
    const downResult = spawnSync(
      "docker",
      ["compose", "-p", projectName, "-f", composePath, "down"],
      { stdio: ["ignore", "inherit", "inherit"] },
    );
    if (downResult.status !== 0) {
      console.warn(`docker compose down exited ${downResult.status}.`);
    }
  }

  // SIGTERM the Next.js process group; SIGKILL after 10s. Verify cwd-match
  // before signalling so a stale pid that was reused by an unrelated process
  // is NEVER killed.
  //
  // Returns { stopped, reason? }. `stopped:true` means the recorded clone
  // process is PROVABLY gone (or the pid was a positively-unrelated
  // stale/reused pid, i.e. not our clone). `stopped:false` means we could
  // NOT prove it is gone — a destructive caller (prune --force-stop) must
  // refuse the DROP. The pid file is preserved on `stopped:false` so the
  // operator / a re-run can still find it.
  if (!existsSync(pidPath)) {
    return { stopped: true };
  }
  const recordedPid = readPidFromFile(pidPath);
  if (recordedPid == null || !isPidAlive(recordedPid)) {
    try { rmSync(pidPath, { force: true }); } catch { /* best-effort */ }
    return { stopped: true };
  }
  const match = processCommandLineMatches(recordedPid, {
    cwdMustEqual: slot.worktreePath,
  });
  if (!match.alive) {
    // Raced: died between isPidAlive and the match check.
    try { rmSync(pidPath, { force: true }); } catch { /* best-effort */ }
    return { stopped: true };
  }
  if (match.indeterminate) {
    // Alive but UNVERIFIABLE — refuse to signal a possibly-unrelated pid,
    // and report not-stopped so prune fails closed. Keep the pid file.
    console.warn(
      `Clone "${slug}" stop: pid ${recordedPid} alive but unverifiable (${match.why}). NOT signalling.`,
    );
    return { stopped: false, reason: `pid ${recordedPid} alive but unverifiable (${match.why})` };
  }
  if (!match.ours) {
    // Positively a DIFFERENT process (command/cwd mismatch) — the recorded
    // pid was reused; our clone is not running. Safe: clear the stale pid.
    console.warn(
      `Clone "${slug}" stop: pid ${recordedPid} is a different process (${match.why}); treating clone as not running.`,
    );
    try { rmSync(pidPath, { force: true }); } catch { /* best-effort */ }
    return { stopped: true };
  }
  // It's our clone — SIGTERM the group, grace, then SIGKILL.
  try {
    process.kill(-recordedPid, "SIGTERM");
  } catch {
    try { process.kill(recordedPid, "SIGTERM"); } catch { /* gone */ }
  }
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && isPidAlive(recordedPid)) {
    await new Promise((r) => setTimeout(r, 250));
  }
  if (isPidAlive(recordedPid)) {
    try { process.kill(-recordedPid, "SIGKILL"); } catch { /* gone */ }
    try { process.kill(recordedPid, "SIGKILL"); } catch { /* gone */ }
    // Brief settle, then VERIFY death before claiming stopped; a swallowed
    // kill error must not let prune DROP under a live clone.
    await new Promise((r) => setTimeout(r, 500));
    if (isPidAlive(recordedPid)) {
      return {
        stopped: false,
        reason: `pid ${recordedPid} still alive after SIGTERM+SIGKILL`,
      };
    }
  }
  try { rmSync(pidPath, { force: true }); } catch { /* best-effort */ }
  return { stopped: true };
}

async function runCloneStop(argv) {
  const worktreeFlag = readOptionValue(argv,"--worktree-path");
  const callerWorktreePath = path.resolve(worktreeFlag ?? process.cwd());
  const slug = resolveCloneSlug(argv, callerWorktreePath);
  if (!slug) {
    throw new Error("Could not resolve clone slug. Pass `--slug <s>` or run from a clone-on-demand worktree.");
  }
  const { slot } = loadReadyCloneSlot(slug);

  // Take the per-clone runtime lock so stop cannot race a concurrent
  // start/prune (prune treats a held lock as "operation in flight").
  acquireRuntimeLock(slug);
  let stopResult;
  try {
    stopResult = await stopCloneRuntime(slug, slot);
  } finally {
    releaseRuntimeLock(slug);
  }

  if (stopResult.stopped) {
    console.log(`Clone "${slug}" stopped.`);
  } else {
    // `clone stop` is best-effort and non-destructive (no DB drop), so this
    // is a loud warning, not a throw — the operator can investigate.
    console.warn(
      `Clone "${slug}": could not confirm the clone stopped (${stopResult.reason}). ` +
        `Investigate with 'cinatra instance clone status --slug ${slug}'.`,
    );
    process.exitCode = 1;
  }
}

async function runCloneStatus(argv) {
  const worktreeFlag = readOptionValue(argv,"--worktree-path");
  const worktreePath = path.resolve(worktreeFlag ?? process.cwd());
  const slug = resolveCloneSlug(argv, worktreePath);
  if (!slug) {
    throw new Error("Could not resolve clone slug. Pass `--slug <s>` or run from a clone-on-demand worktree.");
  }
  const registry = requireUsableRegistry(defaultRegistryPath());
  const slot = getClone(registry, slug);
  if (!slot) {
    throw new Error(`No clone registered for slug "${slug}".`);
  }
  const projectName = cloneComposeProjectName(slug, slot.index);
  const pidPath = clonePidPath(slug);
  const logPath = cloneLogPath(slug);
  const composePath = cloneComposePath(slug);

  console.log(`Clone "${slug}"  [${slot.state}]`);
  console.log(`  index=${slot.index}  next.js=${slot.nextjsPort}  wayflow=${slot.wayflowPort}`);
  console.log(`  database=${slot.dbName}`);
  console.log(`  worktree=${slot.worktreePath}`);
  console.log(`  runtimeDir=${cloneRuntimeDir(slug)}`);
  console.log(`  composePath=${composePath}`);
  console.log(`  composeProject=${projectName}`);
  console.log(`  runtimeLockHeld=${isRuntimeLockHeld(slug) ? "yes" : "no"}`);

  if (existsSync(pidPath)) {
    const pid = readPidFromFile(pidPath);
    const match = pid != null ? processCommandLineMatches(pid, {}) : null;
    console.log(`  nextjs.pid=${pid ?? "?"}  alive=${match?.alive ? "yes" : "no"}  ours=${match?.ours ? "yes" : "no"}`);
  } else {
    console.log("  nextjs.pid=(none)");
  }

  const nextProbe = await probeHttp(`http://localhost:${slot.nextjsPort}/api/health`, {
    timeoutMs: 2_000,
    intervalMs: 500,
  });
  console.log(`  nextjs.health(${slot.nextjsPort})=${nextProbe.ok ? "OK" : `down (${nextProbe.error})`}`);

  const wfProbe = await probeHttp(`http://localhost:${slot.wayflowPort}/.health`, {
    timeoutMs: 2_000,
    intervalMs: 500,
  });
  console.log(`  wayflow.health(${slot.wayflowPort})=${wfProbe.ok ? "OK" : `down (${wfProbe.error})`}`);

  if (existsSync(logPath)) {
    console.log(`  log=${logPath}`);
  }
}

// ---------------------------------------------------------------------------
// Registry lookup for shell hooks.
//
//   cinatra instance clone slug-for-worktree --worktree-path <p>
//
// Prints the slug to stdout (exit 0). Prints nothing + exit 1 if no clone
// is registered for the given path. Used by the ExitWorktree hook so it
// can decide between `clone stop` (clone mode) vs `branch teardown`
// (light branch mode). The lookup falls back to abs-normalised string-eq when
// realpath fails, which is required for the typical ExitWorktree-after-removal
// scenario.
// ---------------------------------------------------------------------------

// Bulk-prune all clones whose worktreePath no longer resolves to a directory.
// The dry-run flag lists targets without executing.
async function runClonePruneStale(argv) {
  const dryRun = argv.includes("--dry-run");
  if (!dryRun && !argv.includes("--yes")) {
    throw new Error(
      "cinatra instance clone prune --stale is destructive. Re-run with --yes to confirm, or pass --dry-run to preview.",
    );
  }
  const registryPath = defaultRegistryPath();
  const result = readRegistry(registryPath);
  if (result.status === "malformed") {
    throw new Error(
      `Clone registry at ${registryPath} is malformed — refusing to prune anything.`,
    );
  }
  if (result.status === "missing") {
    console.log("No clones registered.");
    return;
  }
  const allSlots = listClones(result.registry);
  const staleSlugs = allSlots.filter((slot) => isWorktreePathStale(slot)).map((s) => s.slug);
  if (staleSlugs.length === 0) {
    console.log("No stale clones — all registered worktrees still exist.");
    return;
  }
  console.log(`Stale clones (worktreePath missing):  ${staleSlugs.join(", ")}`);
  if (dryRun) {
    console.log("(dry-run — pass --yes to actually prune.)");
    return;
  }
  let anyFailed = false;
  for (const slug of staleSlugs) {
    try {
      console.log("");
      console.log(`Pruning ${slug}...`);
      // Delegates to runClonePrune, which applies the SAME guarded
      // command-managed worktree removal (pruneCliOwnedWorktree): same
      // parentDir/sibling/path-equality guards, same legacy-path skip,
      // and no behavior change for unmanaged light-branch worktree slots.
      await runClonePrune(["--slug", slug, "--yes"]);
    } catch (err) {
      anyFailed = true;
      console.error(`  Failed: ${err?.message ?? err}`);
    }
  }
  if (anyFailed) {
    process.exitCode = 1;
  }
}

function runCloneSlugForWorktree(argv) {
  const worktreeFlag = readOptionValue(argv, "--worktree-path");
  if (!worktreeFlag) {
    process.stderr.write("--worktree-path <p> is required.\n");
    process.exitCode = 1;
    return;
  }
  const registry = readRegistry(defaultRegistryPath());
  if (registry.status !== "ok") {
    process.exitCode = 1;
    return;
  }
  const match = findCloneByWorktreePath(registry.registry, worktreeFlag);
  if (!match) {
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`${match.slug}\n`);
}

async function runResetDev(argv) {
  if (!argv.includes("--yes")) {
    throw new Error('Development reset is destructive. Re-run with "cinatra instance reset --yes".');
  }

  const repoRoot = getRepoRoot();
  const env = collectEnvironment(repoRoot);
  const runtimeMode = readConfiguredRuntimeMode(env);
  const connectionString = requiredEnv(env, "SUPABASE_DB_URL");
  const schemaName = env.SUPABASE_SCHEMA?.trim() || "cinatra";
  const backupFileArgument = readOptionValue(argv, "--file");
  const isFull = argv.includes("--full");

  if (runtimeMode !== "development") {
    throw new Error('Development reset requires CINATRA_RUNTIME_MODE=development.');
  }

  if (isFull && (argv.includes("--purge-app-data") || argv.includes("--keep-app-data"))) {
    throw new Error("--purge-app-data and --keep-app-data are not applicable with --full (all data is wiped).");
  }

  // Backup must happen before Docker teardown (pg_dump needs running Postgres).
  const shouldBackup = await resolveBackupPreference(argv);

  if (shouldBackup) {
    const backupFilePath = resolveBackupFilePath(repoRoot, backupFileArgument);
    createBackupBundle(repoRoot, env, connectionString, backupFilePath);
    console.log(`Backup created at ${backupFilePath}`);
  }

  const rebuildEnv = argv.includes("--rebuild-env");

  if (rebuildEnv && !isFull) {
    throw new Error("--rebuild-env can only be used with --full.");
  }

  if (isFull) {
    // ── Full reset: tear down everything and rebuild from scratch ──

    // cinatra-cli#207 — BEFORE the first destructive step: prove this host can
    // still reinstall the dependencies a full reset is about to delete. A reset
    // that tears down the volumes and then cannot install is strictly worse than
    // one that refuses to start.
    assertResetInstallPossible({ repoRoot });

    console.log("Stopping Docker containers and removing volumes...");
    runCommandOrThrow("docker", ["compose", "down", "-v"], "Failed to stop Docker containers.", { cwd: repoRoot });

    console.log("Cleaning build artifacts...");
    cleanBuildArtifacts(repoRoot);

    if (rebuildEnv) {
      console.log("Rebuilding .env.local from running infrastructure...");
      rebuildEnvLocal(repoRoot);
    }

    console.log("Starting Docker containers...");
    runCommandOrThrow("docker", ["compose", "-f", "docker-compose.yml", "-f", "docker-compose.dev.yml", "up", "-d"], "Failed to start Docker containers.", { cwd: repoRoot });

    console.log("Waiting for Postgres...");
    waitForPostgres(repoRoot);
    console.log("Postgres is ready.");

    console.log("Waiting for Redis...");
    waitForRedis(repoRoot);
    console.log("Redis is ready.");

    console.log("Waiting for Nango...");
    waitForNango(repoRoot);
    console.log("Nango is ready.");

    // cinatra-cli#211: `--full` destroyed the nango volume, so nango-server has
    // just seeded a BRAND NEW environment key — the value in `.env.local` (and
    // the one `--rebuild-env` omits entirely) is now stale. Adopt the new one
    // here, or every connector save 401s on the rebuilt stack.
    reconcileNangoSecretKey(repoRoot, { adoptDivergent: true });

    console.log("Reinstalling dependencies...");
    reinstallDependencies(repoRoot);

    console.log("Running setup...");
    await runSetup("dev");

    // cinatra-cli#174 (exec-plane S4): a full reset re-acquires the digest-pinned
    // execution-plane L0 sandbox image (successor of the retired
    // `cinatra/skill-shell:latest`) and re-records its digest pin. Non-fatal: a
    // docker build hiccup must not abort an otherwise-complete reset.
    console.log("Acquiring the execution-plane sandbox image (local-dev)...");
    try {
      const acquired = acquireL0Image({ repoRoot, executionMode: "local-dev", log: console.log });
      if (acquired.digest) {
        writeExecutionPinRecord(repoRoot, {
          mode: "local-dev",
          imageRef: acquired.imageRef,
          digest: acquired.digest,
          action: acquired.action,
        });
      }
    } catch (err) {
      console.warn(
        `  ⚠ Could not acquire the sandbox image (continuing; run \`cinatra instance execution image pull\` later): ${err && err.message ? err.message : err}`,
      );
    }

    console.log("\nFull development reset complete. Everything has been rebuilt from scratch.");
    console.log("Start the app with: pnpm dev");
  } else {
    // ── Soft reset: reset database data, flush Redis, rebuild setup ──

    const purgeAppData = await resolveAppDataPurgePreference(argv);

    const client = await createClient(connectionString);
    await client.connect();

    // cinatra-cli#208 — the namespaces live in the schema the purge is about to
    // drop, so they are read FIRST or not at all.
    let ownedRegistryNamespaces = [];
    try {
      if (purgeAppData) {
        ownedRegistryNamespaces = await readAppOwnedRegistryNamespaces(client, schemaName);
      }
      await resetDevelopmentData(client, schemaName, purgeAppData);
    } finally {
      await client.end();
    }

    // cinatra-cli#208 (the un-done half of cinatra#2500) — purging the app DB
    // throws away the registry password the app generated, so the matching
    // Verdaccio user becomes an orphan that answers the next onboarding with a
    // 401. Remove exactly the users this instance owned; package storage and
    // every other user stay. `--keep-app-data` keeps the DB, hence keeps the
    // credential, hence keeps the user.
    if (purgeAppData) {
      console.log("Reconciling the local registry users...");
      await purgeLocalRegistryUsers({
        namespaces: ownedRegistryNamespaces,
        transport: createComposeRegistryTransport(repoRoot),
        log: (line) => console.log(line),
        warn: (line) => console.warn(line),
      });
    }

    console.log("Flushing Redis...");
    flushRedis(repoRoot);

    console.log(
      `Development reset complete.${purgeAppData ? " App-generated workspace data was purged." : " App-generated workspace data was kept."} Rebuilding setup now...`,
    );
    await runSetup("dev");
  }
}

async function runBackupCreate(argv) {
  const repoRoot = getRepoRoot();
  const env = collectEnvironment(repoRoot);
  const connectionString = requiredEnv(env, "SUPABASE_DB_URL");
  const filePath = resolveBackupFilePath(repoRoot, readOptionValue(argv, "--file"));

  createBackupBundle(repoRoot, env, connectionString, filePath);
  console.log(`Cinatra full backup created at ${filePath}`);
}

async function runBackupImport(argv) {
  const repoRoot = getRepoRoot();
  const env = collectEnvironment(repoRoot);
  const connectionString = requiredEnv(env, "SUPABASE_DB_URL");
  const explicitFile = readOptionValue(argv, "--file");
  const positionalFile = argv.find((entry) => !entry.startsWith("--"));

  let filePath;
  if (explicitFile || positionalFile) {
    filePath = resolveBackupFilePath(repoRoot, explicitFile ?? positionalFile);
  } else {
    filePath = findLatestBackupFile(repoRoot);
    if (!filePath) {
      throw new Error(
        `No backup files found in ${path.join(repoRoot, DEFAULT_BACKUP_DIRECTORY)}. ` +
          `Create a backup first with "cinatra instance backup create", or specify a file with --file.`,
      );
    }
    console.log(`No --file specified. Using most recent backup: ${path.basename(filePath)}`);
  }

  if (!argv.includes("--yes")) {
    throw new Error('Backup import is destructive. Re-run with "cinatra instance backup import --yes".');
  }

  if (isLegacySqlBackupPath(filePath)) {
    importBackupFile(repoRoot, env, connectionString, filePath);
  } else if (isArchiveBackupPath(filePath)) {
    importBackupBundle(repoRoot, env, connectionString, filePath);
  } else {
    throw new Error('Unsupported backup format. Use a ".tar.gz", ".tgz", or legacy ".sql" backup file.');
  }

  console.log(`Cinatra full backup imported from ${filePath}`);
}

const API_CONFIG_METADATA_PREFIXES = ["connector_config:"];
const API_CONFIG_METADATA_EXACT_KEYS = ["openai_connection"];

function defaultApiConfigsFilePath(repoRoot) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return path.join(repoRoot, DEFAULT_DATA_DIRECTORY, `cinatra-api-configs-${timestamp}.json`);
}

function resolveApiConfigsFilePath(repoRoot, value) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) {
    return defaultApiConfigsFilePath(repoRoot);
  }
  if (path.isAbsolute(trimmed)) {
    return trimmed;
  }
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    return path.resolve(repoRoot, trimmed);
  }
  return path.join(repoRoot, DEFAULT_DATA_DIRECTORY, trimmed);
}

function findLatestApiConfigsFile(repoRoot) {
  const dir = path.join(repoRoot, DEFAULT_DATA_DIRECTORY);
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir)
    .filter((f) => f.startsWith("cinatra-api-configs-") && f.endsWith(".json"))
    .sort()
    .reverse();
  return files.length > 0 ? path.join(dir, files[0]) : null;
}

async function runBackupExportApiConfigs(argv) {
  const repoRoot = getRepoRoot();
  const env = collectEnvironment(repoRoot);
  const connectionString = requiredEnv(env, "SUPABASE_DB_URL");
  const schemaName = env.SUPABASE_SCHEMA?.trim() || "cinatra";
  const filePath = resolveApiConfigsFilePath(repoRoot, readOptionValue(argv, "--file"));

  const client = await createClient(connectionString);
  await client.connect();

  try {
    const prefixConditions = API_CONFIG_METADATA_PREFIXES.map(
      (_, i) => `key LIKE $${i + 1}`,
    ).join(" OR ");
    const exactConditions = API_CONFIG_METADATA_EXACT_KEYS.map(
      (_, i) => `key = $${API_CONFIG_METADATA_PREFIXES.length + i + 1}`,
    ).join(" OR ");
    const whereClause = [prefixConditions, exactConditions].filter(Boolean).join(" OR ");

    const params = [
      ...API_CONFIG_METADATA_PREFIXES.map((p) => `${p}%`),
      ...API_CONFIG_METADATA_EXACT_KEYS,
    ];

    const result = await client.query(
      `SELECT key, value FROM ${quoteIdentifier(schemaName)}.metadata WHERE ${whereClause} ORDER BY key`,
      params,
    );

    const entries = result.rows.map((row) => ({
      key: row.key,
      value: (() => {
        try { return JSON.parse(row.value); } catch { return row.value; }
      })(),
    }));

    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify({ format: "cinatra-api-configs", version: 1, exportedAt: new Date().toISOString(), entries }, null, 2));

    console.log(`Exported ${entries.length} API config entries to ${filePath}`);
  } finally {
    await client.end();
  }
}

async function runBackupImportApiConfigs(argv) {
  const repoRoot = getRepoRoot();
  const env = collectEnvironment(repoRoot);
  const connectionString = requiredEnv(env, "SUPABASE_DB_URL");
  const schemaName = env.SUPABASE_SCHEMA?.trim() || "cinatra";

  const explicitFile = readOptionValue(argv, "--file");
  const positionalFile = argv.find((entry) => !entry.startsWith("--"));

  let filePath;
  if (explicitFile || positionalFile) {
    filePath = resolveApiConfigsFilePath(repoRoot, explicitFile ?? positionalFile);
  } else {
    filePath = findLatestApiConfigsFile(repoRoot);
    if (!filePath) {
      throw new Error(
        `No API config files found in ${path.join(repoRoot, DEFAULT_DATA_DIRECTORY)}. ` +
          `Export them first with "cinatra instance backup export-api-configs", or specify a file with --file.`,
      );
    }
    console.log(`No --file specified. Using most recent: ${path.basename(filePath)}`);
  }

  if (!argv.includes("--yes")) {
    throw new Error('API config import will overwrite existing configs. Re-run with "cinatra instance backup import-api-configs --yes".');
  }

  if (!existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }

  const raw = JSON.parse(readFileSync(filePath, "utf8"));
  if (raw.format !== "cinatra-api-configs" || !Array.isArray(raw.entries)) {
    throw new Error(`Invalid API config file format. Expected a file created by "cinatra instance backup export-api-configs".`);
  }

  const client = await createClient(connectionString);
  await client.connect();

  try {
    // Apply all upserts atomically: a mid-loop failure must not leave a
    // half-applied config set behind (cinatra-cli#95).
    await client.query("BEGIN");
    try {
      for (const entry of raw.entries) {
        await client.query(
          `INSERT INTO ${quoteIdentifier(schemaName)}.metadata (key, value)
           VALUES ($1, $2)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          [entry.key, typeof entry.value === "string" ? entry.value : JSON.stringify(entry.value)],
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    }
    console.log(`Imported ${raw.entries.length} API config entries from ${filePath}`);
  } finally {
    await client.end();
  }
}

async function runSkillsResetRepo(argv) {
  const yes = argv.includes("--yes");
  if (!yes) {
    throw new Error('Pass --yes to confirm: cinatra skills reset-repo --yes\nThis will replace all content in the connected GitHub skills repo with the local store.');
  }

  // Refuse a remote (non-loopback) target before any network call —
  // `skills reset-repo` is a destructive force-push; remote-destructive stays
  // gated on the operator security gate.
  await assertRemoteDestructiveRefused(readOptionValue(argv, "--app-url"), "skills reset-repo");

  const appUrl = normalizeOptionalUrl(readOptionValue(argv, "--app-url") ?? "http://localhost:3000");
  const endpoint = `${appUrl}/api/skills/reset-repo`;

  console.log(`Pushing local skills store to GitHub repo via ${endpoint} …`);

  const response = await fetch(endpoint, {
    method: "POST",
    headers: { Accept: "application/json" },
  });

  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(payload?.error || `Request failed with status ${response.status}.`);
  }

  console.log(`Skills repo purged and replaced. Commit: ${payload?.commitSha ?? "(unknown)"}`);
}

// Human-origin destructive extension-purge path. The MCP `extensions_purge`
// tool is DRY-RUN ONLY (returns the digest); this CLI is the only way to
// actually execute (loopback POST → /api/extensions/purge).
async function runExtensionsPurge(argv) {
  const packageName = argv.find((a) => a && !a.startsWith("--"));
  if (!packageName) {
    throw new Error(
      "Usage: cinatra extensions purge <packageName> --confirm <packageName> --digest <d> [--reason <r>] --yes",
    );
  }
  const confirm = readOptionValue(argv, "--confirm");
  if (confirm !== packageName) {
    throw new Error(
      `Refusing: --confirm must exactly equal the package name.\n` +
        `  package: ${packageName}\n  --confirm: ${confirm ?? "(missing)"}`,
    );
  }
  if (!argv.includes("--yes")) {
    throw new Error(
      `Pass --yes to confirm: cinatra extensions purge ${packageName} --confirm ${packageName} --yes\n` +
        `This IRREVERSIBLY unpublishes EVERY Verdaccio version and deletes DB + on-disk state.`,
    );
  }
  const digest = readOptionValue(argv, "--digest");
  if (!digest) {
    throw new Error(
      `Refusing: --digest is required. Run the extensions_purge MCP dry-run for ` +
        `${packageName} first, then pass its digest:\n` +
        `  cinatra extensions purge ${packageName} --confirm ${packageName} --digest <digest> --yes`,
    );
  }
  const reason = readOptionValue(argv, "--reason");
  // Refuse a remote (non-loopback) target before any network call —
  // `extensions purge` is irreversible; remote-destructive stays gated on the
  // operator security gate.
  await assertRemoteDestructiveRefused(readOptionValue(argv, "--app-url"), "extensions purge");
  const appUrl = normalizeOptionalUrl(
    readOptionValue(argv, "--app-url") ?? "http://localhost:3000",
  );
  const endpoint = `${appUrl}/api/extensions/purge`;

  console.log(`Purging ${packageName} via ${endpoint} …`);

  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      packageName,
      ...(digest ? { expectedDigest: digest } : {}),
      ...(reason ? { reason } : {}),
    }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      payload?.error || `Request failed with status ${response.status}.`,
    );
  }
  const r = payload?.result ?? {};
  if (r.stopped) {
    console.log(
      `Purge STOPPED (safe, re-runnable): ${r.reason}\n` +
        `Quarantine: ${r.quarantineDir ?? "(none)"}`,
    );
    return;
  }
  console.log(
    `Purged ${packageName}.\n` +
      `  DB/disk deleted: ${r.dbDiskDeleted ? "yes" : "no (connector — PR+redeploy)"}\n` +
      `  Quarantine: ${r.quarantineDir ?? "(none)"}\n` +
      `  Registry: untouched (purge never unpublishes from Verdaccio; version cleanup is a separate ops op).`,
  );
}

// ---------------------------------------------------------------------------
// extensions list — enumerate the on-disk extensions tree (the same
// `extensions/<scope>/<name>/` layout `acquire-prod` materializes and dev
// clones into). IoC: we enumerate what is installed on disk, never a hardcoded
// name list. Read-only — touches no DB, no registry, no network.
// ---------------------------------------------------------------------------

/**
 * Walk `extensions/<scope>/<name>/` under `repoRoot` and return one record per
 * installed extension package (those that carry a `package.json`). `kind` is
 * derived from the declared `cinatra.kind`/`cinatra.type` or the name suffix
 * (best-effort), mirroring `deriveKindFromName`. Returns an alphabetically
 * sorted list; an absent `extensions/` directory yields [].
 *
 * @param {string} repoRoot
 * @returns {{ name: string, version: string, kind: string|null, dir: string }[]}
 */
function listInstalledExtensions(repoRoot) {
  const extRoot = path.join(repoRoot, "extensions");
  // existsSync alone admits a non-directory `extensions` path; statSync-guard so
  // a stray file there degrades to "none installed" instead of an ENOTDIR crash.
  if (!existsSync(extRoot) || !statSync(extRoot).isDirectory()) return [];
  const out = [];
  for (const scope of readdirSync(extRoot, { withFileTypes: true })) {
    if (!scope.isDirectory()) continue;
    const scopeDir = path.join(extRoot, scope.name);
    for (const pkg of readdirSync(scopeDir, { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue;
      const dir = path.join(scopeDir, pkg.name);
      const manifestPath = path.join(dir, "package.json");
      if (!existsSync(manifestPath)) continue;
      let manifest;
      try {
        manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      } catch {
        continue; // a non-package dir or partial clone — skip rather than fail the listing.
      }
      const name = typeof manifest?.name === "string" ? manifest.name : `@${scope.name}/${pkg.name}`;
      out.push({
        name,
        version: typeof manifest?.version === "string" ? manifest.version : "",
        kind: deriveKindFromName(name, manifest?.cinatra?.kind ?? manifest?.cinatra?.type),
        dir,
      });
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

async function runExtensionsList(argv = []) {
  // `--json` is the only accepted token; reject anything else rather than
  // silently ignoring a typo'd flag or stray positional.
  for (const a of argv) {
    if (a !== "--json") {
      throw new Error(`Unexpected argument: ${a}\nUsage: cinatra extensions list [--json]`);
    }
  }

  const repoRoot = getRepoRoot();
  const rows = listInstalledExtensions(repoRoot);

  if (argv.includes("--json")) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }

  if (rows.length === 0) {
    console.log(`No extensions installed under ${path.join(repoRoot, "extensions")}.`);
    return;
  }

  const nameWidth = Math.max(...rows.map((r) => r.name.length), 9);
  const kindWidth = Math.max(...rows.map((r) => (r.kind ?? "-").length), 4);
  console.log(`${"EXTENSION".padEnd(nameWidth)}  ${"KIND".padEnd(kindWidth)}  VERSION`);
  for (const r of rows) {
    console.log(`${r.name.padEnd(nameWidth)}  ${(r.kind ?? "-").padEnd(kindWidth)}  ${r.version || "-"}`);
  }
}

// ---------------------------------------------------------------------------
// extensions verify-prod — READ-ONLY prod required-extension COHERENCE check
// (cinatra#789). Asserts on-disk == baked seed == lock == loader-registered
// (installed_extension) == WayFlow-visible (materialized agent-OAS trees). Fails
// NON-mutatingly with a distinct, actionable diagnostic per mismatch class;
// exits non-zero on any mismatch, zero when fully coherent. Never writes,
// downloads, renames, or removes anything.
// ---------------------------------------------------------------------------

// Resolve the WayFlow agent RUNTIME MOUNT (the `:/agents:ro` volume) the SAME
// way the host runtime does after the unified-store cutover (cinatra#793):
// `<extension-data-root>/.agent-mount`. The extension data root mirrors
// `src/lib/extension-data-root.ts resolveExtensionDataRoot()` — env
// `CINATRA_EXTENSION_DATA_ROOT` (non-empty) wins (deploy determinism, ops#436),
// else the DB metadata key `extension_data_root`, else the default
// `/data/extensions` — and the `.agent-mount` suffix mirrors
// `packages/agents/src/agent-runtime-mount.ts resolveAgentRuntimeMountDir()`.
//
// The deleted host `agent-install-path.ts` single knob (a dedicated agent-install
// env var + a DB metadata key + a `<root>/extensions` default) is GONE: there is
// deliberately NO agent-specific path knob anymore — the extension data root
// alone carries the deploy determinism, and the mount is a boot-projected cache
// of the content-addressed store (never `<root>/extensions`).
//
// A relative extension-data-root value resolves against `process.cwd()` — the
// SAME base `resolveExtensionDataRoot()` uses — so the resolved mount matches
// what the running host + WayFlow actually read (prod pins an ABSOLUTE root, so
// the relative branch is a dev-only convenience). Read-only.
const AGENT_RUNTIME_MOUNT_DIRNAME = ".agent-mount";
const DEFAULT_EXTENSION_DATA_ROOT = "/data/extensions";
async function resolveAgentInstallDirForVerify(env, client, schemaName) {
  const envValue =
    typeof env.CINATRA_EXTENSION_DATA_ROOT === "string" ? env.CINATRA_EXTENSION_DATA_ROOT.trim() : "";
  let dataRoot = envValue;
  // The env override wins and needs no DB. Only when it is unset do we consult
  // the `extension_data_root` metadata key — and a metadata READ failure (e.g. a
  // missing/unmigrated metadata table) must NOT abort the whole verify run
  // before it can emit its findings. Fall back to the default; the DB-level
  // coherence gaps still surface as their own (loader-missing) findings. Env
  // override is honored regardless of DB health.
  if (!dataRoot && client) {
    try {
      const stored = await readMetadataValue(client, schemaName, "extension_data_root", null);
      if (typeof stored === "string" && stored.trim()) dataRoot = stored.trim();
    } catch {
      /* metadata unreadable -> fall through to the default; do not abort */
    }
  }
  if (!dataRoot) dataRoot = DEFAULT_EXTENSION_DATA_ROOT;
  const absRoot = path.isAbsolute(dataRoot) ? dataRoot : path.resolve(process.cwd(), dataRoot);
  return path.join(absRoot, AGENT_RUNTIME_MOUNT_DIRNAME);
}

async function runExtensionsVerifyProd(argv = []) {
  const asJson = argv.includes("--json");
  for (const a of argv) {
    if (a !== "--json") {
      throw new Error(`Unexpected argument: ${a}\nUsage: cinatra extensions verify-prod [--json]`);
    }
  }

  const repoRoot = getRepoRoot();
  const env = collectEnvironment(repoRoot);
  const schemaName = env.SUPABASE_SCHEMA?.trim() || "cinatra";

  // Open a pg client if a connection string is configured. A MISSING/unreachable
  // DB is NOT a hard throw here — verify-prod reports it as a `loader-missing`
  // finding (so the CLI still prints the on-disk/lock findings and exits
  // non-zero) rather than aborting before the coherent-subset checks run.
  let client = null;
  let dbError = null;
  const connectionString = env.SUPABASE_DB_URL?.trim();
  if (!connectionString) {
    dbError = "SUPABASE_DB_URL is not set";
  } else {
    try {
      client = await createClient(connectionString);
      await client.connect();
    } catch (err) {
      client = null;
      dbError = err instanceof Error ? err.message : String(err);
    }
  }

  try {
    const installDir = await resolveAgentInstallDirForVerify(env, client, schemaName);
    const { verifyProdRequiredExtensions } = await import("./prod-extension-verify.mjs");
    const report = await verifyProdRequiredExtensions({
      repoRoot,
      installDir,
      dbClient: client,
      schemaName,
      dbError,
    });

    if (asJson) {
      console.log(JSON.stringify({ ok: report.ok, checked: report.checked, findings: report.findings }, null, 2));
    } else {
      await printVerifyProdReport(report, installDir);
    }
    if (!report.ok) process.exitCode = 1;
  } finally {
    if (client) await client.end();
  }
}

async function printVerifyProdReport(report, installDir) {
  console.log("Cinatra prod required-extension coherence check (READ-ONLY):");
  console.log(`  Verified ${report.checked} locked package(s); agent runtime mount: ${installDir}`);
  if (report.ok) {
    console.log(
      "  ✓ COHERENT — on-disk == baked seed == lock == loader-registered == WayFlow-visible.",
    );
    return;
  }
  const { MISMATCH_CLASSES } = await import("./prod-extension-verify.mjs");
  console.log(`  ✗ INCOHERENT — ${report.findings.length} mismatch(es):`);
  for (const cls of MISMATCH_CLASSES) {
    const inClass = report.findings.filter((f) => f.class === cls);
    if (inClass.length === 0) continue;
    console.log(`\n  [${cls}] (${inClass.length})`);
    for (const f of inClass) {
      const who = f.packageName ? `${f.packageName}: ` : "";
      console.log(`    ✗ ${who}${f.detail}`);
      if (f.remediation) console.log(`        ↳ ${f.remediation}`);
    }
  }
}

async function runStatus(argv = []) {
  // Remote path: when an explicit target is selected (--app-url or --profile),
  // call the instance's authenticated /api/cli/status over HTTP using the
  // cached login token. This is the published-bin path — no DB connection
  // string needed. The LOCAL direct-Postgres path below is preserved unchanged
  // as the fallback for the in-repo dev workflow (no target selected).
  const appUrl = readOptionValue(argv, "--app-url");
  const profile = readOptionValue(argv, "--profile");
  if (appUrl || profile) {
    const { fetchRemoteStatus } = await import("./login.mjs");
    const status = await fetchRemoteStatus({ appUrl, profile });
    console.log(JSON.stringify(status, null, 2));
    return;
  }

  const repoRoot = getRepoRoot();
  const env = collectEnvironment(repoRoot);
  const runtimeMode = readConfiguredRuntimeMode(env);
  const connectionString = requiredEnv(env, "SUPABASE_DB_URL");
  const schemaName = env.SUPABASE_SCHEMA?.trim() || "cinatra";

  // cinatra-cli#93: a down or un-migrated local DB must yield an ACTIONABLE
  // degraded JSON report + exit 1 (mirroring runExtensionsVerifyProd's soft
  // `dbError`), never a bare top-level `connect ECONNREFUSED` crash. Any OTHER
  // error still propagates loudly.
  let client = null;
  try {
    client = await createClient(connectionString);
    await client.connect();
  } catch (err) {
    client = null;
    if (!isDbUnreachableError(err)) throw err;
    console.log(
      JSON.stringify(
        buildDbDownStatusReport({
          runtimeMode,
          kind: "unreachable",
          target: describeDbTarget(connectionString),
          message: err instanceof Error ? err.message : String(err),
        }),
        null,
        2,
      ),
    );
    process.exitCode = 1;
    return;
  }

  try {
    const status = await gatherStatus(client, schemaName);
    console.log(JSON.stringify({
      runtimeMode,
      ...status,
    }, null, 2));
  } catch (err) {
    if (!isDbNotMigratedError(err)) throw err;
    console.log(
      JSON.stringify(
        buildDbDownStatusReport({
          runtimeMode,
          kind: "unmigrated",
          target: describeDbTarget(connectionString),
          message: err instanceof Error ? err.message : String(err),
        }),
        null,
        2,
      ),
    );
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}


// ---------------------------------------------------------------------------
// ZIP helpers — no external dependencies; stores files uncompressed (method 0)
// ---------------------------------------------------------------------------

function buildCrc32TableCli() {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
}

const CRC32_TABLE_CLI = buildCrc32TableCli();

function crc32Cli(buf) {
  let crc = 0xffffffff;
  for (const byte of buf) crc = (crc >>> 8) ^ CRC32_TABLE_CLI[(crc ^ byte) & 0xff];
  return ((crc ^ 0xffffffff) >>> 0);
}

function createZipBufferCli(files) {
  const encoded = files.map((f) => ({ name: Buffer.from(f.name, "utf8"), data: Buffer.from(f.content, "utf8") }));
  const chunks = [];
  const localOffsets = [];
  let offset = 0;
  for (const { name, data } of encoded) {
    localOffsets.push(offset);
    const crc = crc32Cli(data);
    const h = Buffer.alloc(30 + name.length);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0, 6); h.writeUInt16LE(0, 8);
    h.writeUInt16LE(0, 10); h.writeUInt16LE(0, 12); h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    name.copy(h, 30);
    chunks.push(h, data);
    offset += h.length + data.length;
  }
  const centralStart = offset;
  for (let i = 0; i < encoded.length; i++) {
    const { name, data } = encoded[i];
    const crc = crc32Cli(data);
    const e = Buffer.alloc(46 + name.length);
    e.writeUInt32LE(0x02014b50, 0); e.writeUInt16LE(20, 4); e.writeUInt16LE(20, 6); e.writeUInt16LE(0, 8);
    e.writeUInt16LE(0, 10); e.writeUInt16LE(0, 12); e.writeUInt16LE(0, 14); e.writeUInt32LE(crc, 16);
    e.writeUInt32LE(data.length, 20); e.writeUInt32LE(data.length, 24); e.writeUInt16LE(name.length, 28);
    e.writeUInt16LE(0, 30); e.writeUInt16LE(0, 32); e.writeUInt16LE(0, 34); e.writeUInt16LE(0, 36);
    e.writeUInt32LE(0, 38); e.writeUInt32LE(localOffsets[i], 42);
    name.copy(e, 46);
    chunks.push(e);
    offset += e.length;
  }
  const centralSize = offset - centralStart;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(encoded.length, 8); eocd.writeUInt16LE(encoded.length, 10);
  eocd.writeUInt32LE(centralSize, 12); eocd.writeUInt32LE(centralStart, 16); eocd.writeUInt16LE(0, 20);
  chunks.push(eocd);
  return Buffer.concat(chunks);
}

function readZipFilesCli(buf) {
  const result = new Map();
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocdOffset = i; break; }
  }
  if (eocdOffset < 0) return result;
  const numEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16);
  let pos = centralDirOffset;
  for (let i = 0; i < numEntries; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const filenameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const filename = buf.subarray(pos + 46, pos + 46 + filenameLen).toString("utf8");
    const lfhFilenameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lfhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataOffset = localHeaderOffset + 30 + lfhFilenameLen + lfhExtraLen;
    result.set(filename, buf.subarray(dataOffset, dataOffset + compressedSize).toString("utf8"));
    pos += 46 + filenameLen + extraLen + commentLen;
  }
  return result;
}

// ---------------------------------------------------------------------------
// agent export
// ---------------------------------------------------------------------------

async function runAgentExport(argv) {
  const query = argv.find((a) => !a.startsWith("--"));
  if (!query) throw new Error('Usage: cinatra agent export <id-or-name> [--file <output.zip>]');

  // Remote path (the CLI remote-target security model): when a target is selected (--app-url or --profile),
  // fetch the portable ZIP from the instance's authenticated
  // /api/cli/agents/export (no DB connection string needed). The LOCAL
  // direct-Postgres path below is the fallback for the in-repo dev workflow.
  const appUrl = readOptionValue(argv, "--app-url");
  const profile = readOptionValue(argv, "--profile");
  if (appUrl || profile) {
    const { cliApiGetBytes } = await import("./login.mjs");
    const search = new URLSearchParams({ query });
    const zipBytes = await cliApiGetBytes(
      `/api/cli/agents/export?${search.toString()}`,
      { appUrl, profile },
    );
    const outFile = readOptionValue(argv, "--file") ?? (() => {
      const slug = query.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      return path.join(DEFAULT_DOWNLOADS_DIRECTORY, `cinatra-agent-${slug}-${dateStr}.zip`);
    })();
    const outPath = path.isAbsolute(outFile) ? outFile : path.resolve(process.cwd(), outFile);
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, Buffer.from(zipBytes));
    console.log(`Exported agent "${query}" → ${outPath}`);
    return;
  }

  const repoRoot = getRepoRoot();
  const env = collectEnvironment(repoRoot);
  const connectionString = requiredEnv(env, "SUPABASE_DB_URL");
  const schemaName = env.SUPABASE_SCHEMA?.trim() || "cinatra";

  const client = await createClient(connectionString);
  await client.connect();
  try {
    // Try by exact ID, then by name (case-insensitive)
    let row = (await client.query(
      `SELECT * FROM ${quoteIdentifier(schemaName)}.agent_templates WHERE id = $1 LIMIT 1`,
      [query],
    )).rows[0];
    if (!row) {
      row = (await client.query(
        `SELECT * FROM ${quoteIdentifier(schemaName)}.agent_templates WHERE lower(name) = lower($1) LIMIT 1`,
        [query],
      )).rows[0];
    }
    if (!row) throw new Error(`Agent template not found: ${query}`);

    const exportedAt = new Date().toISOString();

    // Normalize compiledPlan: parse the stored JSON string to an actual array so the
    // ZIP always contains a JSON array, never a double-encoded JSON string.
    function parseToArray(raw) {
      if (Array.isArray(raw)) return raw;
      if (typeof raw !== "string") return [];
      try { const p = JSON.parse(raw); return Array.isArray(p) ? p : (typeof p === "string" ? parseToArray(p) : []); } catch { return []; }
    }
    // Similarly normalize object fields
    function parseToObject(raw, fallback) {
      if (raw !== null && typeof raw === "object") return raw;
      if (typeof raw !== "string") return fallback;
      try { const p = JSON.parse(raw); return (p !== null && typeof p === "object") ? p : fallback; } catch { return fallback; }
    }

    const agentJson = JSON.stringify({
      formatVersion: 1,
      id: row.id,
      name: row.name,
      description: row.description ?? null,
      sourceNl: row.source_nl,
      executionMode: row.execution_mode,
      compiledPlan: parseToArray(row.compiled_plan),
      inputSchema: parseToObject(row.input_schema, {}),
      outputSchema: row.output_schema ? parseToObject(row.output_schema, null) : null,
      approvalPolicy: parseToObject(row.approval_policy, { steps: [] }),
      taskSpec: row.task_spec ?? null,
      status: row.status,
      exportedAt,
    }, null, 2);
    const manifestJson = JSON.stringify({ version: 1, exportedAt, cinatra: "agent-builder-v1" }, null, 2);

    const zipBuf = createZipBufferCli([
      { name: "agent.json", content: agentJson },
      { name: "manifest.json", content: manifestJson },
    ]);

    const outFile = readOptionValue(argv, "--file") ?? (() => {
      const slug = row.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const dateStr = exportedAt.slice(0, 10).replace(/-/g, "");
      return path.join(DEFAULT_DOWNLOADS_DIRECTORY, `cinatra-agent-${slug}-${dateStr}.zip`);
    })();
    const outPath = path.isAbsolute(outFile) ? outFile : path.resolve(repoRoot, outFile);
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, zipBuf);
    console.log(`Exported agent "${row.name}" (${row.id}) → ${outPath}`);
  } finally {
    await client.end();
  }
}

// ---------------------------------------------------------------------------
// agent import
// ---------------------------------------------------------------------------

async function runAgentImport(argv) {
  const filePath = argv.find((a) => !a.startsWith("--"));
  if (!filePath) throw new Error('Usage: cinatra agent import <file.zip> [--name <override-name>]');

  const absPath = path.resolve(process.cwd(), filePath);
  if (!existsSync(absPath)) throw new Error(`File not found: ${absPath}`);

  const zipBuf = readFileSync(absPath);

  // Remote path (the CLI remote-target security model): when a target is selected, POST the ZIP body to the
  // instance's authenticated /api/cli/agents/import (insert-only authoring).
  // The LOCAL direct-Postgres path below is the in-repo dev fallback.
  const appUrl = readOptionValue(argv, "--app-url");
  const profile = readOptionValue(argv, "--profile");
  if (appUrl || profile) {
    const { cliApiPostBytes } = await import("./login.mjs");
    const nameOverride = readOptionValue(argv, "--name");
    const search = new URLSearchParams();
    if (nameOverride) search.set("name", nameOverride);
    const qs = search.toString();
    const result = await cliApiPostBytes(
      `/api/cli/agents/import${qs ? `?${qs}` : ""}`,
      zipBuf,
      { appUrl, profile, contentType: "application/zip" },
    );
    console.log(`Imported agent "${result.name}" → ID: ${result.id}`);
    console.log(`View in app: ${result.viewInApp ?? `/agents/builder/${result.id}`}`);
    return;
  }

  const repoRoot = getRepoRoot();
  const env = collectEnvironment(repoRoot);
  const connectionString = requiredEnv(env, "SUPABASE_DB_URL");
  const schemaName = env.SUPABASE_SCHEMA?.trim() || "cinatra";

  const files = readZipFilesCli(zipBuf);

  const agentRaw = files.get("agent.json");
  if (!agentRaw) throw new Error("Invalid archive: agent.json not found.");

  const manifestRaw = files.get("manifest.json");
  if (manifestRaw) {
    const m = JSON.parse(manifestRaw);
    if (m.version !== 1) throw new Error(`Unsupported manifest version: ${m.version}`);
  }

  const agent = JSON.parse(agentRaw);
  if (agent.formatVersion !== 1) throw new Error(`Unsupported agent.json formatVersion: ${agent.formatVersion}`);

  const importedName = readOptionValue(argv, "--name") ?? agent.name ?? "Imported Agent";

  // Local import AUTHORS a brand-new template. Synthesize a package_name that is
  // unique by construction (a full UUID) inside a reserved local scope that can
  // never collide with a real marketplace package — so the shared upsert helper
  // always INSERTs and never clobbers an installed package (insert-only
  // authoring). The shared writer JSON.stringify()s every JSON column, so
  // `compiledPlan` is passed as the raw JS array it already is (cinatra-cli#95).
  const slug =
    importedName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") ||
    "agent";
  const packageName = `@cinatra-local/${slug}-${randomUUID()}`;

  const client = await createClient(connectionString);
  await client.connect();
  try {
    const { upsertAgentTemplate } = await import("./agents-install.mjs");
    const { templateId: newId } = await upsertAgentTemplate(client, schemaName, {
      name: importedName,
      description: agent.description ?? null,
      sourceNl: agent.sourceNl ?? "",
      compiledPlan: agent.compiledPlan ?? [],
      inputSchema: agent.inputSchema ?? {},
      outputSchema: agent.outputSchema ?? null,
      approvalPolicy: agent.approvalPolicy ?? { steps: [] },
      taskSpec: agent.taskSpec ?? null,
      packageName,
      snapshot: {
        compiledPlan: agent.compiledPlan,
        inputSchema: agent.inputSchema,
        taskSpec: agent.taskSpec,
      },
    });

    console.log(`Imported agent "${importedName}" → ID: ${newId}`);
    console.log(`View in app: /agents/builder/${newId}`);
  } finally {
    await client.end();
  }
}

// ---------------------------------------------------------------------------
// Test-only surface (cinatra#260 Steps 1+2). Exported so the package vitest
// suite can exercise the verify-before-reuse predicate, the two-table OAuth
// sync, and the JWKS decrypt-error→delete-once self-heal against a mocked pg
// client + mocked token mint — without booting the app or a live DB.
// ---------------------------------------------------------------------------
export {
  // cinatra-cli#306 — the bounded child waits of this module, exported so a
  // test drives each one against a stand-in child that never exits.
  runCommandOrThrow,
  commandExists,
  waitForService,
  readInstalledCliVersion,
  waitForNango,
  // cinatra-cli#208 — the reset entrypoint, exported so the wiring itself is
  // testable: that the registry namespaces are read BEFORE the schema drop, and
  // that the reconcile runs only for --purge-app-data. Both are invisible at the
  // module seam, and getting either wrong silently restores the original bug.
  runResetDev,
  readAppOwnedRegistryNamespaces,
  // cinatra-cli#174 — execution-plane orchestration seams (injectable
  // docker/http/settings boundaries so the docker-gated E2E can drive each
  // induced failure).
  gatherExecutionDoctor,
  readExecutionSettingsRow,
  writeExecutionSettingsRow,
  applyExecutionEnvUpserts,
  readExecutionPinRecord,
  writeExecutionPinRecord,
  runHandshakeProbe,
  resolveL0Digest,
  acquireL0Image,
  brokerHealthUrl,
  hashClientSecret,
  canReuseClientCredentials,
  ensureSelfMcpClient,
  ensureLlmMcpAccess,
  ensureDecryptableJwks,
  ensureMcpSettings,
  ensureDevPublicMcpUrl,
  ensureDevMainDeclaration,
  probeTokenMint,
  deleteLatestJwksRow,
  resolveLocalOrigin,
  gatherStatus,
  gatherDoctorReport,
  planDoctorFixActions,
  applyDoctorFix,
  runDoctorCore,
  deriveConfiguredPublicMcpUrl,
  doctorAssertLlmMcpAccess,
  doctorAssertDevAppsPresence,
  doctorAssertWayflowReadiness,
  printDoctorReport,
  printDoctorAssertion,
  // `instance wayflow start|stop` seams (pure / injectable): the compose
  // invocation shape, the bridge-token env-generation gate, and the compose
  // project-name resolution the doctor's label-scoped container lookup uses.
  composeWayflowArgs,
  ensureWayflowBridgeEnv,
  effectiveComposeProjectName,
  wayflowComposeContext,
  wayflowHealthUrlFromEnv,
  // cinatra#2654 (round 5) — the fallback-route wayflow-token-route detector +
  // regeneration `instance wayflow start` runs after provisioning. Exported so
  // it can be exercised directly against a real generated isolated compose
  // (the fail-first regression coverage), not only through the live spawn.
  reconcileIsolatedWayflowRoute,
  // cinatra#2654 (round-9 review, NB 2) — the command itself, exported with its
  // `deps` seam so the LAST gate before the `up` is pinned by BEHAVIOUR: the
  // compose file is rewritten inside the window the reconcile opens, and the
  // launch must refuse rather than bind whatever the file now says.
  runDevWayflow,
  // cinatra-cli#260 — the per-instance arm of that verb, exported with its own
  // `deps` seam: the health gate, the idempotent no-op and the refusal that
  // names the callback address are pinned by BEHAVIOUR, hermetically, with no
  // Docker and no network.
  runInstanceWayflow,
  // cinatra-cli#240 — the printed start endpoint, derived from the instance's
  // recorded port map instead of a hardcoded default.
  recordedWayflowHostPort,
  wayflowEndpointForRecordedPorts,
  wayflowEndpointForCheckout,
  DEFAULT_WAYFLOW_HOST_PORT,
  // cinatra-cli#230 — the ONE registry install-dir unwrap. Exported because the
  // bug was invisible at every call seam: the sibling consumers (upgrade
  // preflight/major, refresh's ledger capture) read `.installDir`,
  // `.composeFiles` and `.composeProject` off whatever the finder returned, and
  // on the `{ slug, slot }` envelope all three are `undefined` — a silent
  // degrade to the DEFAULT project with no error anywhere. Tests pin the
  // returned SHAPE directly so that cannot come back.
  findInstanceRowByInstallDir,
  // cinatra-cli#105 — HEAD-stamped `.next` auto-clean (pure seams).
  cleanNextBuildCache,
  readNextBuildStamp,
  stampNextBuildHead,
  readCheckoutHeadSha,
  evaluateNextStaleness,
  parseNextCleanDirective,
  applyNextCleanBeforeStart,
  NEXT_BUILD_HEAD_STAMP,
  SELF_MCP_CLIENT_ID,
  SELF_MCP_CLIENT_SCOPE,
  SELF_MCP_CLIENT_SCOPES,
  LLM_MCP_PROVIDERS,
  LLM_MCP_CLIENT_SCOPES,
  LLM_MCP_SETTINGS_KEY,
  MCP_SETTINGS_KEY,
  NANGO_SETTINGS_KEY,
  seedMetadataScrubKeys,
  scrubSeedMetadata,
  // cinatra-cli#177 — Tailscale serve-config generation seams: the FQDN
  // (`${TS_CERT_DOMAIN}`-placeholder) keying is pinned byte-level in tests.
  TAILSCALE_SERVE_FQDN_KEY,
  buildTailscaleServeConfig,
  writeTailscaleServeConfig,
  // Dependency-install selection shared by every workspace-install site —
  // corepack → bare pnpm → the checkout's pinned pnpm via `npm exec`
  // (cinatra-cli#205, #207) — plus the pin reader and the re-link seam.
  resolvePnpmInstallInvocation,
  readPinnedPnpmSpec,
  installAfterExtensionSync,
  reinstallDependencies,
  assertResetInstallPossible,
  // cinatra#2637 — the manifest-regeneration gate: one decision that names the
  // blocker and the exact, host-resolved recovery commands a blocked run needs.
  decideManifestRegenGate,
  generatedMapsDriftLines,
  parseGeneratedMapDrift,
  regenerateExtensionManifestAfterSync,
  // cinatra-cli#41 — clone link-invariant seams (pure; injectable fs).
  linkedSetMatchesEmittedSet,
  enumerateEmittedExtensionPackages,
  repairWorkspaceConnectorLinks,
  ensureClonedExtensionsLinked,
  // cinatra-cli#70 — reset must drop EVERY auth table (no drift from AUTH_TABLES).
  AUTH_TABLES,
  resetDevelopmentData,
  readAuthTableState,
  // cinatra-cli#68 — Nango restore pre-clean: schemas derived from the dump.
  extractSchemasFromDump,
  createBackupBundle,
  importBackupBundle,
  // cinatra-cli#93 — graceful DB-down/un-migrated handling for status/doctor.
  // `runStatus`/`runDoctor` are exported so the suite can drive the REAL
  // command wiring (not just the helpers) against a mocked pg client.
  runStatus,
  runDoctor,
  describeDbTarget,
  isDbUnreachableError,
  isDbNotMigratedError,
  buildDbDownDoctorReport,
  buildDbDownStatusReport,
};

/** The name the CLI answers to on a command line. */
const CLI_PROGRAM_NAME = "cinatra";

/**
 * This package's own directory: the repository root in a checkout,
 * `<install>/node_modules/@cinatra-ai/cinatra` once installed. index.mjs lives
 * in `src/`, so the package root is one dir up.
 *
 * @returns {string}
 */
function cliPackageDir() {
  return fileURLToPath(new URL("..", import.meta.url));
}

/**
 * The CLI's own manifest. Unreadable is not fatal — `--version` must answer
 * something rather than fail.
 *
 * @returns {Record<string, unknown>}
 */
function readCliManifest() {
  try {
    return JSON.parse(readFileSync(path.join(cliPackageDir(), "package.json"), "utf8"));
  } catch {
    return {};
  }
}

/**
 * What `--version` reports. The SemVer is the CLI's own, decoupled from the
 * app's `cinatra.apiVersion` string and from any `--ref` value (cinatra#255 §6
 * Q5 — never aliased to `--ref`). Beside it comes the commit this build came
 * from, whenever the installed package can prove one (cinatra-cli#271): a
 * published build proves nothing and stays silent, while a build installed
 * from a git ref, or run from a checkout, names its commit.
 *
 * @returns {{ name: string, version: string, commit: string|null, commitSource: string|null }}
 */
function describeCliBuild() {
  const manifest = readCliManifest();
  const { commit, source } = readBuildProvenance(cliPackageDir(), manifest);
  return {
    name: String(manifest.name ?? CLI_PROGRAM_NAME),
    version: String(manifest.version ?? "0.0.0"),
    commit,
    commitSource: source,
  };
}

/**
 * Build the id-keyed handler map for `runCli`. Each handler closes over the
 * local run* implementations.
 *
 * Command-routing dispatch contract: every handler receives `(rest, routedTokens)` where
 * `rest = argv.slice(descriptor.path.length)` (every token AFTER the routed
 * path) and `routedTokens = argv.slice(0, descriptor.path.length)`. A handler
 * that needs a routed mode token reads it from `routedTokens` (e.g.
 * `setup.dev|prod` reads the trailing `dev`/`prod`); no handler re-prepends a
 * `mode` slot or re-slices `rest` anymore.
 *
 * Returning (vs awaiting) is preserved where it was load-bearing:
 * `agents install` returns the `runAgentsInstall(rest)` promise.
 *
 * @returns {Record<string, (rest: string[], routedTokens: string[]) => unknown>}
 */
export function buildHandlers({ runSetupPhase = runSetup } = {}) {
  return {
    install: async (rest) => {
      // Command-routing dispatcher contract: `rest = argv.slice(path.length)` already
      // holds EVERY token after `install` (the old `mode` re-prepend is gone).
      // The heavy bootstrap body is lazy-loaded to keep the dependency-light
      // core lean — install.mjs uses only node builtins + git/docker/corepack
      // subprocesses + the pre-install-safe sync modules, never this graph.
      const { runInstall } = await import("./install.mjs");
      await runInstall(rest);
    },
    update: async (rest) => {
      await runUpdate(rest);
    },
    upgrade: async (rest) => {
      await runUpdate(rest);
    },
    login: async (rest) => {
      const { runLogin } = await import("./login.mjs");
      await runLogin({
        appUrl: readOptionValue(rest, "--app-url"),
        profile: readOptionValue(rest, "--profile"),
        makeDefault: rest.includes("--default"),
      });
    },
    status: async (rest) => {
      await runStatus(rest);
    },
    logs: async (rest) => {
      await runLogs(rest);
    },
    "skills.reset-repo": async (rest) => {
      await runSkillsResetRepo(rest);
    },
    "extensions.purge": async (rest) => {
      await runExtensionsPurge(rest);
    },
    "extensions.acquire-prod": async () => {
      const { acquireProdRequiredExtensions } = await import("./prod-extension-acquisition.mjs");
      const repoRoot = getRepoRoot();
      const outcome = await acquireProdRequiredExtensions({ repoRoot });
      if (outcome.skipped) {
        console.log(`extensions acquire-prod: skipped (${outcome.reason}).`);
        return;
      }
      const relink = resolvePnpmInstallInvocation({ repoRoot });
      console.log(
        `Run \`${relink.label}\` next so the acquired extension packages are linked into the workspace.`,
      );
    },
    "extensions.submit": async (rest) => {
      const { runExtensionsSubmit } = await import("./extensions-submit.mjs");
      const code = await runExtensionsSubmit(rest);
      if (code > 0) process.exitCode = code;
    },
    "extensions.reconcile": async (rest) => {
      const { runExtensionsReconcile } = await import("./extensions-reconcile.mjs");
      const code = await runExtensionsReconcile(rest);
      // A non-zero return is NOT a thrown error (the apply succeeded partially,
      // per-candidate isolated); surface it as the process exit code so an
      // external dispatch lever can gate on "did any candidate fail".
      if (Number.isInteger(code) && code > 0) process.exitCode = code;
    },
    "extensions.list": async (rest) => {
      await runExtensionsList(rest);
    },
    "extensions.verify-prod": async (rest) => {
      await runExtensionsVerifyProd(rest);
    },
    // Class-B authoring: scaffold a new extension package on disk via a
    // shared, zero-dependency authoring core lazy-loaded from ./authoring/.
    // Command-routing dispatcher contract: `rest` already holds the `<kind>`/name/flags.
    "create-extension": async (rest) => {
      const { runCreateExtension } = await import("./authoring/cli.mjs");
      await runCreateExtension(rest);
    },
    "mcp.tunnel": () => {
      throw new Error(
        "`cinatra mcp tunnel` was removed when the Cloudflare quick-tunnel feature was retired. " +
        "Run your own tunnel (Tailscale Funnel, named Cloudflare Tunnel, ngrok, etc.) pointing at " +
        "http://localhost:3000 and paste the public URL into /configuration/development?tab=tunnel.",
      );
    },
    "backup.create": async (rest) => {
      await runBackupCreate(rest);
    },
    "backup.import": async (rest) => {
      await runBackupImport(rest);
    },
    "backup.export-api-configs": async (rest) => {
      await runBackupExportApiConfigs(rest);
    },
    "backup.import-api-configs": async (rest) => {
      await runBackupImportApiConfigs(rest);
    },
    // `setup` with NO mode: env-driven dev|prod dispatch.
    setup: async () => {
      const env = collectEnvironment(getRepoRoot());
      await runSetupPhase(readConfiguredRuntimeMode(env) === "production" ? "prod" : "dev");
    },
    "setup.dev|prod": async (rest, routedTokens) => {
      // The `dev|prod` mode token is the LAST routed token (canonical path
      // `["instance","setup","dev|prod"]`, alias path `["setup","dev|prod"]`).
      // `setupPhaseOptions(rest)` is what turns the child's own
      // `--frozen-lockfile` token into behaviour: without it the token still
      // arrives and is silently ignored, and the child's workspace re-link runs
      // unfrozen. It is the only place that reads it, which is what keeps a
      // flag typed at `instance refresh` from reaching the setup phase.
      await runSetupPhase(routedTokens[routedTokens.length - 1], setupPhaseOptions(rest));
    },
    "setup.nango": async () => {
      await runSetupNango();
    },
    "setup.branch": async (rest) => {
      await runSetupBranch(rest);
    },
    "teardown.branch": async (rest) => {
      await runTeardownBranch(rest);
    },
    "setup.clone": async (rest) => {
      await runSetupClone(rest);
    },
    "clone.refresh-seed": async (rest) => {
      await runRefreshSeed(rest);
    },
    "clone.prune": async (rest) => {
      await runClonePrune(rest);
    },
    "clone.list": () => {
      runCloneList();
    },
    "clone.start": async (rest) => {
      await runCloneStart(rest);
    },
    "clone.stop": async (rest) => {
      await runCloneStop(rest);
    },
    "clone.status": async (rest) => {
      await runCloneStatus(rest);
    },
    "clone.slug-for-worktree": (rest) => {
      runCloneSlugForWorktree(rest);
    },
    // cinatra-cli#149: the `preview` lifecycle. A distinct, non-production,
    // production-runtime IMAGE lane with its own create/refresh verbs and its
    // own registry (previews.json) — lazy-imported like the other heavy engine
    // commands. Anchored on the operator's checkout (getRepoRoot()): it resolves
    // a git ref there to a SHA and uses a SHA-pinned worktree as the build
    // context.
    "preview.create": async (rest) => {
      const { runPreviewCreate } = await import("./preview.mjs");
      await runPreviewCreate(rest, { checkoutDir: getRepoRoot() });
    },
    // cinatra-cli#188: refresh routes through the front door's continuation so a
    // preview created by `install --mode preview` can actually be rebuilt by the
    // command its own handoff names — the boot key it minted lives in the CLI's
    // secrets store, and its endpoints must stay container-reachable. Purely
    // additive for every other preview: the composed values are only a BASE that
    // an exported environment overrides, and a checkout with no `.env.local`
    // composes nothing, so an env-driven refresh is byte-unchanged.
    "preview.refresh": async (rest) => {
      const { runInstallPreviewRefresh } = await import("./install-preview.mjs");
      await runInstallPreviewRefresh(rest, { checkoutDir: getRepoRoot() });
    },
    // cinatra-cli#220: the ordinary container operations the lifecycle lacked.
    // `stop` needs no composed environment (it only stops what is already
    // running), so it goes straight to the lifecycle; `start` may RE-MATERIALIZE
    // the container with freshly composed env, so it routes through the same
    // front-door continuation `refresh` uses — that is the whole point of the
    // verb for a preview whose instance was re-banded.
    "preview.stop": async (rest) => {
      const { runPreviewStop } = await import("./preview.mjs");
      await runPreviewStop(rest, { checkoutDir: getRepoRoot() });
    },
    "preview.start": async (rest) => {
      const { runInstallPreviewStart } = await import("./install-preview.mjs");
      await runInstallPreviewStart(rest, { checkoutDir: getRepoRoot() });
    },
    "preview.status": async (rest) => {
      const { runPreviewStatus } = await import("./preview.mjs");
      runPreviewStatus(rest, { checkoutDir: getRepoRoot() });
    },
    "preview.list": async (rest) => {
      const { runPreviewList } = await import("./preview.mjs");
      runPreviewList(rest, { checkoutDir: getRepoRoot() });
    },
    "execution.set-mode": async (rest) => {
      await runExecutionSetMode(rest);
    },
    "execution.doctor": async (rest) => {
      await runExecutionDoctor(rest);
    },
    "execution.status": async (rest) => {
      await runExecutionStatus(rest);
    },
    "execution.pull": async (rest) => {
      await runExecutionImagePull(rest);
    },
    "execution.verify": async (rest) => {
      await runExecutionImageVerify(rest);
    },
    "execution.prune": async (rest) => {
      await runExecutionImagePrune(rest);
    },
    "execution.gc": async (rest) => {
      await runExecutionGc(rest);
    },
    // `instance sandbox …` compatibility aliases for the verbs shipped by #164.
    "execution.alias.build": async (rest) => {
      await runExecutionImagePull(rest);
    },
    "execution.alias.doctor": async (rest) => {
      await runExecutionDoctor(rest);
    },
    "execution.alias.status": async (rest) => {
      await runExecutionStatus(rest);
    },
    "execution.alias.gc": async (rest) => {
      await runExecutionGc(rest);
    },
    "db.migrate": async (rest) => {
      await runDbMigrate(rest);
    },
    "db.upgrade-preflight": async (rest) => {
      await runDbUpgradePreflight(rest);
    },
    "db.upgrade-major": async (rest) => {
      await runDbUpgradeMajor(rest);
    },
    "dev.refresh": async (rest) => {
      await runDevRefresh(rest);
    },
    "dev.tunnel": async (rest) => {
      await runDevTunnel(rest);
    },
    "dev.verify-exposure": async (rest) => {
      await runVerificationExposure(rest);
    },
    "dev.start": async (rest) => {
      await runDevStart(rest);
    },
    "dev.stop": async (rest) => {
      await runDevStop(rest);
    },
    "dev.restart": async (rest) => {
      await runDevRestart(rest);
    },
    "dev.wordpress": async (rest) => {
      await runDevCms("wordpress", rest);
    },
    "dev.drupal": async (rest) => {
      await runDevCms("drupal", rest);
    },
    "dev.wayflow": async (rest) => {
      await runDevWayflow(rest);
    },
    "dev.a2a": async (rest) => {
      // cinatra-cli#113: isolated-aware A2A dev-peer start/stop. Anchored on the
      // checkout root (same as `instance start`) so it resolves THIS checkout's
      // recorded isolated stack. The orchestration lives in install.mjs (it owns
      // the isolated-instance machinery); lazy-imported like the other install-
      // engine commands to keep the thin CLI's startup light.
      const { runIsolatedA2aPeers } = await import("./install.mjs");
      await runIsolatedA2aPeers(rest, { targetDir: getRepoRoot() });
    },
    "reset.dev": async (rest) => {
      await runResetDev(rest);
    },
    "mcp.llm-access.setup": async () => {
      await runLlmMcpAccessSetup();
    },
    "mcp.llm-access.refresh": async () => {
      await runLlmMcpAccessRefresh();
    },
    // cinatra#260 Step 5 — content-editor write-path self-check.
    doctor: async (rest) => {
      await runDoctor(rest);
    },
    // Alias: `cinatra mcp llm-access verify`. Command-routing contract: the `verify` token is now
    // part of the routed path, so `rest` already excludes it (no `.slice(1)`).
    "mcp.llm-access.verify": async (rest) => {
      await runDoctor(rest);
    },
    "agents.install": async (rest) => {
      const { runAgentsInstall } = await import("./agents-install.mjs");
      // The connector catalog the install validator checks against is resolved
      // from the operator's checkout (not bundled in the thin CLI). agents
      // install operates on a cinatra checkout, so anchor on getRepoRoot().
      return runAgentsInstall(rest, { repoRoot: getRepoRoot() });
    },
    "agents.list": async (rest) => {
      // Read-only lockfile listing: no checkout/DB needed (the lockfile lives in
      // cwd by default), so it does not anchor on getRepoRoot().
      const { runAgentsList } = await import("./agents-install.mjs");
      return runAgentsList(rest);
    },
    "agents.uninstall": async (rest) => {
      const { runAgentsUninstall } = await import("./agents-install.mjs");
      return runAgentsUninstall(rest);
    },
    "agent.export": async (rest) => {
      await runAgentExport(rest);
    },
    "agent.import": async (rest) => {
      await runAgentImport(rest);
    },
  };
}

export async function runCli(argv) {
  const [command, mode] = argv;

  // Reserve `--version` / `-v` for THIS CLI's SemVer (cinatra#255 §6 Q5). It is
  // handled at the very top so it never falls through to "Unknown command", and
  // it is deliberately NOT aliased to `--ref` (which selects the app version).
  //
  // The line also names the commit this build came from when it can prove one
  // (cinatra-cli#271), so a caller that pinned the CLI to a commit can verify
  // the pin here instead of asking its package manager. `--json` is this
  // repository's machine-output convention and carries the FULL commit plus
  // which source proved it, so an unattended caller never parses prose.
  if (command === "--version" || command === "-v") {
    const build = describeCliBuild();
    if (argv.includes("--json")) {
      console.log(JSON.stringify(build, null, 2));
      return;
    }
    console.log(
      formatVersionLine({
        program: CLI_PROGRAM_NAME,
        version: build.version,
        commit: build.commit,
      }),
    );
    return;
  }

  if (!command || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  // Central `--help`/`-h` guard (cinatra#255 footgun). A help flag on ANY
  // subcommand (`cinatra install --help`, `cinatra instance setup dev -h`, …) must
  // print usage and exit 0 WITHOUT running the handler — the per-command parsers
  // used to silently ignore the unknown flag, so a destructive handler would
  // EXECUTE on `--help`. This fires BEFORE dispatch, so no side effect can occur.
  //
  // The command-routing contract (renamed cinatra-cli#61): the `instance` GROUP head is special-cased
  // BEFORE the generic command help so `cinatra instance --help` (and a bare
  // `cinatra instance`) print the Class-C sub-banner, not a per-command synopsis
  // or the global banner.
  if (hasHelpFlag(argv)) {
    if (command === "instance") {
      const helpDescriptor = matchDescriptor(COMMAND_DESCRIPTORS, argv);
      if (!helpDescriptor || helpDescriptor.match === "group") {
        printGroupHelp("instance");
        return;
      }
      printCommandHelp(helpDescriptor);
      return;
    }
    const helpDescriptor = matchDescriptor(COMMAND_DESCRIPTORS, argv);
    if (helpDescriptor) {
      printCommandHelp(helpDescriptor);
    } else {
      printHelp();
    }
    return;
  }

  const descriptor = matchDescriptor(COMMAND_DESCRIPTORS, argv);
  if (descriptor) {
    // The `instance` group head has NO handler — a bare `cinatra instance` prints
    // the group banner and exits non-zero (mirrors the old `agents`-no-mode
    // fallback).
    if (descriptor.match === "group") {
      printGroupHelp("instance");
      process.exit(1);
    }

    // Command-routing dispatcher arg-slice contract: `rest` is everything AFTER the
    // routed path tokens; `routedTokens` is the matched path slice (so a handler
    // can read a routed mode token like `dev|prod`).
    const routedTokens = argv.slice(0, descriptor.path.length);
    const rest = argv.slice(descriptor.path.length);

    const handlers = buildHandlers();
    const handler = handlers[descriptor.id];
    return handler(rest, routedTokens);
  }

  // `agents` with no `install` mode is a fallback (NOT a real command): print
  // help and exit non-zero, exactly as before. Kept outside descriptor matching.
  if (command === "agents") {
    printHelp();
    process.exit(1);
  }

  throw new Error(`Unknown command: ${[command, mode].filter(Boolean).join(" ")}. Run "cinatra --help" for usage.`);
}
