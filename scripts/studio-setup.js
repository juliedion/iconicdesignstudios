"use strict";

// Interactive setup for the private Studio dashboard.
// - Prompts (hidden) for a Studio password and, optionally, Yoycol API keys.
// - Writes them to the local .env file (gitignored, owner-only permissions).
// - Prints the two login values to add to Vercel. Nothing is sent anywhere.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { hashPassword } = require("../studio/auth");

const ENV_PATH = path.join(__dirname, "..", ".env");

function askHidden(question) {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    if (!stdin.isTTY) {
      reject(new Error("Run this in a terminal so input can be hidden."));
      return;
    }
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener("data", onData);
          stdout.write("\n");
          resolve(value);
          return;
        }
        if (char === "\u0003") {
          stdout.write("\n");
          process.exit(1);
        }
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else value += char;
      }
    };
    stdin.on("data", onData);
  });
}

function upsertEnv(values) {
  const existing = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, "utf8").split(/\r?\n/) : [];
  const keys = new Set(Object.keys(values));
  const kept = existing.filter((line) => !keys.has(line.split("=")[0].trim()));
  while (kept.length && kept[kept.length - 1] === "") kept.pop();
  const lines = [...kept, ...Object.entries(values).map(([key, value]) => `${key}=${value}`), ""];
  fs.writeFileSync(ENV_PATH, lines.join("\n"), { mode: 0o600 });
  fs.chmodSync(ENV_PATH, 0o600);
}

async function main() {
  console.log("\nIconic Design Studios — Studio setup\n");
  let password = "";
  for (;;) {
    password = await askHidden("Choose a Studio password (12+ characters): ");
    if (password.length < 12) {
      console.log("  That's too short. Use at least 12 characters.\n");
      continue;
    }
    const confirm = await askHidden("Type it again to confirm: ");
    if (confirm === password) break;
    console.log("  Those didn't match. Try again.\n");
  }

  const values = {
    STUDIO_PASSWORD_HASH: hashPassword(password),
    STUDIO_SESSION_SECRET: crypto.randomBytes(32).toString("base64url")
  };

  console.log("\nOptional: Yoycol keys for testing on this computer (press Enter to skip).");
  const accessKey = (await askHidden("Yoycol Access Key: ")).trim();
  if (accessKey) {
    const secretKey = (await askHidden("Yoycol Secret Key: ")).trim();
    if (secretKey) Object.assign(values, { YOYCOL_ACCESS_KEY: accessKey, YOYCOL_SECRET_KEY: secretKey });
  }

  upsertEnv(values);
  console.log(`\nSaved to ${ENV_PATH} (private to your user account, never committed to GitHub).`);
  console.log("\nAdd these two values in Vercel → your project → Settings → Environment Variables (Production):\n");
  console.log(`STUDIO_PASSWORD_HASH=${values.STUDIO_PASSWORD_HASH}`);
  console.log(`STUDIO_SESSION_SECRET=${values.STUDIO_SESSION_SECRET}`);
  console.log("\nKeep the session secret private. Then redeploy and sign in at /studio.\n");
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
