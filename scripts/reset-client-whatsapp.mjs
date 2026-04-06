#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [, , clientId, accountId = "default"] = process.argv;

if (!clientId) {
  console.error("Usage: node scripts/reset-client-whatsapp.mjs <client-id> [account-id]");
  process.exit(1);
}

async function exists(target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, "..");
const clientDir = path.join(rootDir, "clients", clientId);
const dataDir = path.join(clientDir, "data");
const credsDir = path.join(dataDir, "credentials", "whatsapp", accountId);
const sessionDir = path.join(dataDir, "whatsapp-session");
const backupDir = path.join(
  dataDir,
  "backups",
  `whatsapp-reset-${new Date().toISOString().replace(/:/g, "-").replace(/\..+$/, "")}`,
);

if (!(await exists(clientDir))) {
  console.error(`Client not found: ${clientId}`);
  process.exit(1);
}

await fs.mkdir(backupDir, { recursive: true });

if (await exists(credsDir)) {
  const credsBackup = path.join(backupDir, "credentials", "whatsapp", accountId);
  await fs.mkdir(path.dirname(credsBackup), { recursive: true });
  await fs.cp(credsDir, credsBackup, { recursive: true });
  await fs.rm(credsDir, { recursive: true, force: true });
  console.log(`Cleared WhatsApp credentials: ${credsDir}`);
} else {
  console.log(`No WhatsApp credentials found at: ${credsDir}`);
}

if (await exists(sessionDir)) {
  const sessionBackup = path.join(backupDir, "whatsapp-session");
  await fs.cp(sessionDir, sessionBackup, { recursive: true });
  await fs.rm(sessionDir, { recursive: true, force: true });
  console.log(`Cleared WhatsApp session cache: ${sessionDir}`);
} else {
  console.log(`No WhatsApp session cache found at: ${sessionDir}`);
}

console.log(`Backup saved to: ${backupDir}`);
console.log("Next step: restart the client runtime, then relink WhatsApp from Channels.");
