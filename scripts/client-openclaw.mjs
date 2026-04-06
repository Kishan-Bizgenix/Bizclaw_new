#!/usr/bin/env node

import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

function printUsage() {
  console.error("Usage: node scripts/client-openclaw.mjs <client-id> <openclaw args...>");
  console.error("");
  console.error("Examples:");
  console.error("  node scripts/client-openclaw.mjs kishan-dairy channels status --deep");
  console.error("  node scripts/client-openclaw.mjs kishan-dairy channels login --channel whatsapp");
}

function stripWrappingQuotes(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function parseEnv(raw) {
  const env = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const value = stripWrappingQuotes(trimmed.slice(idx + 1).trim());
    env[key] = value;
  }
  return env;
}

async function readJson(filePath, fallback) {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJson(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function resolveDefaultAgentId(config) {
  const agents = Array.isArray(config?.agents?.list) ? config.agents.list : [];
  return agents.find((agent) => agent?.default)?.id || agents[0]?.id || "main";
}

async function seedAuthProfiles(clientDir, env, config) {
  const defaultAgentId = resolveDefaultAgentId(config);
  const profiles = {};
  const openai = (env.OPENAI_API_KEY || "").trim();
  const google = (env.GEMINI_API_KEY || env.GOOGLE_API_KEY || "").trim();
  const anthropic = (env.ANTHROPIC_API_KEY || "").trim();

  if (openai) {
    profiles["openai:default"] = { type: "api_key", provider: "openai", key: openai };
  }
  if (google) {
    profiles["google:default"] = { type: "api_key", provider: "google", key: google };
  }
  if (anthropic) {
    profiles["anthropic:default"] = { type: "api_key", provider: "anthropic", key: anthropic };
  }
  if (Object.keys(profiles).length === 0) {
    return;
  }

  const targets = [
    path.join(clientDir, "data", "agents", defaultAgentId, "agent", "auth-profiles.json"),
    path.join(clientDir, "data", "agents", "main", "agent", "auth-profiles.json"),
  ];

  for (const target of targets) {
    const existing = await readJson(target, { version: 1, profiles: {} });
    const store = {
      ...existing,
      version: Number(existing?.version) || 1,
      profiles: {
        ...(existing?.profiles && typeof existing.profiles === "object" ? existing.profiles : {}),
        ...profiles,
      },
    };
    await writeJson(target, store);
  }
}

async function prepareClientRuntime(clientDir, env) {
  const dataDir = path.join(clientDir, "data");
  const workspaceDir = path.join(dataDir, "workspace");
  const sourceConfigPath = path.join(clientDir, "openclaw.json");
  const runtimeConfigPath = path.join(dataDir, "openclaw.json");
  await fs.mkdir(path.join(dataDir, "credentials"), { recursive: true });
  await fs.mkdir(workspaceDir, { recursive: true });

  const runtimeConfig = await readJson(runtimeConfigPath, null);
  if (!runtimeConfig || typeof runtimeConfig !== "object") {
    await fs.copyFile(sourceConfigPath, runtimeConfigPath);
  }
  await fs.copyFile(path.join(clientDir, "soul.md"), path.join(workspaceDir, "SOUL.md"));
  await fs.copyFile(path.join(clientDir, "AGENTS.md"), path.join(workspaceDir, "AGENTS.md"));

  const configPath = runtimeConfigPath;
  const config = await readJson(configPath, {});
  const port = Number(env.BIZCLAW_PORT || "18789") || 18789;
  config.gateway = config.gateway || {};
  config.gateway.port = port;
  await writeJson(configPath, config);
  await seedAuthProfiles(clientDir, env, config);

  return {
    configPath,
    dataDir,
    workspaceDir,
    port,
    token: env.GATEWAY_TOKEN || "",
  };
}

const [, , clientId, ...openclawArgs] = process.argv;

if (!clientId || openclawArgs.length === 0) {
  printUsage();
  process.exit(1);
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, "..");
const clientDir = path.join(rootDir, "clients", clientId);
const envPath = path.join(clientDir, ".env");
const buildEntry = path.join(rootDir, "build", "openclaw.mjs");

try {
  await fs.access(clientDir);
} catch {
  console.error(`Client not found: ${clientId}`);
  process.exit(1);
}

try {
  await fs.access(envPath);
} catch {
  console.error(`Missing client env: ${envPath}`);
  process.exit(1);
}

try {
  await fs.access(buildEntry);
} catch {
  console.error(`Missing BizClaw build: ${buildEntry}`);
  console.error("Run ./scripts/build.sh first.");
  process.exit(1);
}

const env = parseEnv(await fs.readFile(envPath, "utf8"));
const runtime = await prepareClientRuntime(clientDir, env);
const childEnv = {
  ...process.env,
  ...env,
  OPENCLAW_CONFIG_PATH: runtime.configPath,
  OPENCLAW_STATE_DIR: runtime.dataDir,
  OPENCLAW_WORKSPACE_DIR: runtime.workspaceDir,
  OPENCLAW_GATEWAY_TOKEN: runtime.token,
  OPENCLAW_GATEWAY_PORT: String(runtime.port),
};

const child = spawn(process.execPath, [buildEntry, ...openclawArgs], {
  cwd: path.join(rootDir, "build"),
  stdio: "inherit",
  env: childEnv,
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
