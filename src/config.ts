import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import {
  atomicWritePrivate,
  readFileTextBounded,
} from "./utils/safe-file.js";
import { normalizeDomainEntry } from "./shared/url-policy.js";
import type { ToolSurface } from "./mcp/catalog.js";

const MAX_CONFIG_BYTES = 1024 * 1024;

export interface ZenMcpConfig {
  /** Absolute path to the Zen executable. Auto-detected when omitted. */
  zenPath?: string;
  /** Optional profile directory to launch Zen with. */
  profilePath?: string;
  /**
   * Use Zen's normal profile instead of the dedicated agent profile. The agent
   * can then see pages where the user is signed in.
   */
  useDefaultProfile: boolean;
  /** Show an approval card in Zen before the agent may control the browser. */
  requireConsent: boolean;
  /** How long a tool waits for the approval card before reporting pending. */
  consentTimeoutSeconds: number;
  /** Launch Zen when a tool needs it and it is not running. */
  autoLaunch: boolean;
  /** How long to wait for Marionette after launching Zen. */
  launchTimeoutMs: number;
  /** Default wait for a question answered in the browser. */
  askTimeoutSeconds: number;
  /** Marionette port. Zen currently always listens on 2828. */
  marionettePort: number;
  /** Reject every tool that would change browser state. */
  readOnly: boolean;
  /** When non-empty, only URLs on these domains may be opened or previewed. */
  allowedDomains: string[];
  /** Append tool calls and their outcome to audit.jsonl in the data directory. */
  auditLog: boolean;
  /** Directory for sessions, templates and logs. Defaults next to the config. */
  dataDir?: string;
  /** Attach the agent bridge to new Zen windows automatically. */
  autoAttachWindows: boolean;
  /** Never poll a watched tab more often than this. */
  watchMinIntervalSeconds: number;
  /** Extra command-line arguments passed when Zen MCP starts Zen. */
  launchArgs: string[];
  /** Tool surface exposed in tools/list. Research is the default. */
  toolSurface: ToolSurface;
}

export const DEFAULT_CONFIG: ZenMcpConfig = {
  useDefaultProfile: false,
  requireConsent: true,
  consentTimeoutSeconds: 90,
  autoLaunch: true,
  launchTimeoutMs: 45_000,
  askTimeoutSeconds: 120,
  marionettePort: 2828,
  readOnly: false,
  allowedDomains: [],
  auditLog: true,
  autoAttachWindows: true,
  watchMinIntervalSeconds: 15,
  launchArgs: [],
  toolSurface: "research",
};

export function configFilePath(
  platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir()
): string {
  if (env.ZEN_MCP_CONFIG) return env.ZEN_MCP_CONFIG;
  const pathJoin = platform === "win32" ? win32.join : posix.join;
  const appData = platform === "win32"
    ? env.APPDATA ?? pathJoin(home, "AppData", "Roaming")
    : env.XDG_CONFIG_HOME ?? pathJoin(home, ".config");
  return pathJoin(appData, "zen-mcp", "config.json");
}

export function dataDirPath(): string {
  if (process.env.ZEN_MCP_DATA_DIR) {
    return process.env.ZEN_MCP_DATA_DIR;
  }
  return join(dirname(configFilePath()), "data");
}

export function loadConfig(): ZenMcpConfig {
  const fileConfig = readConfigFile();

  const envPort = process.env.ZEN_MCP_MARIONETTE_PORT;
  const envReadOnly = process.env.ZEN_MCP_READ_ONLY;
  const envAuditLog = process.env.ZEN_MCP_AUDIT_LOG;
  const envDomains = process.env.ZEN_MCP_ALLOWED_DOMAINS;
  const envWatchMin = process.env.ZEN_MCP_WATCH_MIN_INTERVAL_SECONDS;
  const envUseDefault = process.env.ZEN_MCP_USE_DEFAULT_PROFILE;
  const envConsent = process.env.ZEN_MCP_REQUIRE_CONSENT;
  const envConsentTimeout = process.env.ZEN_MCP_CONSENT_TIMEOUT_SECONDS;
  const envLaunchArgs = process.env.ZEN_MCP_LAUNCH_ARGS;
  const envToolSurface = process.env.ZEN_MCP_TOOL_SURFACE;

  const fileReadOnly = fileSafetyBoolean(
    fileConfig.readOnly,
    "readOnly",
    DEFAULT_CONFIG.readOnly
  );
  const fileAuditLog = fileSafetyBoolean(
    fileConfig.auditLog,
    "auditLog",
    DEFAULT_CONFIG.auditLog
  );
  const fileDomains = fileStringArray(
    fileConfig.allowedDomains,
    "allowedDomains",
    DEFAULT_CONFIG.allowedDomains
  );
  const domains =
    envDomains !== undefined
      ? envDomains
          .split(",")
          .map((entry) => entry.trim().toLowerCase())
          .filter(Boolean)
      : fileDomains;
  const launchArgs = Array.isArray(fileConfig.launchArgs)
    ? fileConfig.launchArgs.map(String).filter(Boolean)
    : DEFAULT_CONFIG.launchArgs;
  return {
    ...DEFAULT_CONFIG,
    ...fileConfig,
    zenPath:
      process.env.ZEN_MCP_ZEN_PATH ||
      (typeof fileConfig.zenPath === "string" ? fileConfig.zenPath : undefined),
    profilePath:
      process.env.ZEN_MCP_PROFILE ||
      (typeof fileConfig.profilePath === "string"
        ? fileConfig.profilePath
        : undefined),
    useDefaultProfile:
      envUseDefault !== undefined
        ? envBoolean("ZEN_MCP_USE_DEFAULT_PROFILE", envUseDefault)
        : fileSafetyBoolean(
            fileConfig.useDefaultProfile,
            "useDefaultProfile",
            DEFAULT_CONFIG.useDefaultProfile
          ),
    requireConsent:
      envConsent !== undefined
        ? envBoolean("ZEN_MCP_REQUIRE_CONSENT", envConsent)
        : fileSafetyBoolean(
            fileConfig.requireConsent,
            "requireConsent",
            DEFAULT_CONFIG.requireConsent
          ),
    consentTimeoutSeconds:
      envConsentTimeout !== undefined && envConsentTimeout.trim()
        ? boundedInt(
            envConsentTimeout,
            1,
            600,
            DEFAULT_CONFIG.consentTimeoutSeconds
          )
        : boundedInt(
            fileConfig.consentTimeoutSeconds,
            1,
            600,
            DEFAULT_CONFIG.consentTimeoutSeconds
          ),
    launchArgs: envLaunchArgs
      ? envLaunchArgs.split(/\s+/).filter(Boolean)
      : launchArgs,
    marionettePort:
      envPort !== undefined && envPort.trim()
        ? boundedInt(envPort, 1, 65535, DEFAULT_CONFIG.marionettePort)
        : boundedInt(
            fileConfig.marionettePort,
            1,
            65535,
            DEFAULT_CONFIG.marionettePort
          ),
    readOnly:
      envReadOnly !== undefined
        ? envBoolean("ZEN_MCP_READ_ONLY", envReadOnly)
        : fileReadOnly,
    allowedDomains: domains.map((domain) => normalizeDomainEntry(domain)),
    auditLog:
      envAuditLog !== undefined
        ? envBoolean("ZEN_MCP_AUDIT_LOG", envAuditLog)
        : fileAuditLog,
    watchMinIntervalSeconds:
      envWatchMin !== undefined && envWatchMin.trim()
        ? boundedInt(
            envWatchMin,
            1,
            3600,
            DEFAULT_CONFIG.watchMinIntervalSeconds
          )
        : boundedInt(
            fileConfig.watchMinIntervalSeconds,
            1,
            3600,
            DEFAULT_CONFIG.watchMinIntervalSeconds
          ),
    launchTimeoutMs: boundedInt(
      fileConfig.launchTimeoutMs,
      1_000,
      300_000,
      DEFAULT_CONFIG.launchTimeoutMs
    ),
    askTimeoutSeconds: boundedInt(
      fileConfig.askTimeoutSeconds,
      1,
      3_600,
      DEFAULT_CONFIG.askTimeoutSeconds
    ),
    autoLaunch: fileSafetyBoolean(
      fileConfig.autoLaunch,
      "autoLaunch",
      DEFAULT_CONFIG.autoLaunch
    ),
    autoAttachWindows: fileSafetyBoolean(
      fileConfig.autoAttachWindows,
      "autoAttachWindows",
      DEFAULT_CONFIG.autoAttachWindows
    ),
    toolSurface: parseToolSurface(
      envToolSurface ?? fileConfig.toolSurface,
      DEFAULT_CONFIG.toolSurface
    ),
  };
}

function readConfigFile(): Partial<ZenMcpConfig> {
  const path = configFilePath();
  if (!existsSync(path)) return {};
  try {
    const parsed: unknown = JSON.parse(
      readFileTextBounded(path, MAX_CONFIG_BYTES)
    );
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("expected a JSON object");
    }
    return parsed as Partial<ZenMcpConfig>;
  } catch (error) {
    throw new Error(
      `Could not parse ${path}: ${(error as Error).message}. Fix or delete the file.`
    );
  }
}

function envBoolean(name: string, value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (/^(1|true|yes|on)$/.test(normalized)) return true;
  if (/^(0|false|no|off)$/.test(normalized)) return false;
  throw new Error(
    `Invalid ${name} value "${value}": use 1/0, true/false, yes/no, or on/off.`
  );
}

function fileSafetyBoolean(
  value: unknown,
  field: string,
  fallback: boolean
): boolean {
  if (value === undefined) return fallback;
  if (typeof value === "boolean") return value;
  throw new Error(
    `Invalid config at ${configFilePath()}: "${field}" must be true or false. ` +
      "Fix or delete the file."
  );
}

function fileStringArray(
  value: unknown,
  field: string,
  fallback: string[]
): string[] {
  if (value === undefined) return fallback;
  if (
    !Array.isArray(value) ||
    value.some((entry) => typeof entry !== "string")
  ) {
    throw new Error(
      `Invalid config at ${configFilePath()}: "${field}" must be an array of ` +
        "strings. Fix or delete the file."
    );
  }
  return value;
}

function boundedInt(
  value: unknown,
  min: number,
  max: number,
  fallback: number
): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

/**
 * Tool surfaces choose what `tools/list` exposes; they never remove tools from
 * the gateway. An unknown value fails closed instead of silently widening or
 * narrowing the surface.
 */
function parseToolSurface(value: unknown, fallback: ToolSurface): ToolSurface {
  if (value === undefined) return fallback;
  if (typeof value !== "string") {
    throw new Error(
      `Invalid toolSurface at ${configFilePath()}: use "research", "core" or "full".`
    );
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "research" || normalized === "core" || normalized === "full") {
    return normalized;
  }
  throw new Error(
    `Invalid toolSurface "${value}": use "research", "core" or "full".`
  );
}

export function saveConfig(updates: Partial<ZenMcpConfig>): string {
  const path = configFilePath();
  // Read the file directly so environment overrides are never baked into it.
  const next = { ...DEFAULT_CONFIG, ...readConfigFile(), ...updates };
  atomicWritePrivate(path, `${JSON.stringify(next, null, 2)}\n`);
  return path;
}
