/**
 * Set a new password for one portal account (Root admin included).
 *
 *   cd backend && bun src/scripts/set-admin-password.ts root@deltainstitutions.com
 *
 * Run it on the server, where backend/.env points at the portal's database.
 * The password is typed at a hidden prompt, twice, so it never sits in shell
 * history, a process list or a log. It is hashed by the AdminUser model's own
 * save hook (bcrypt, 12 rounds), exactly as a login would expect.
 *
 * Tokens here are stateless: a session already open keeps working until its
 * access token (8h) and refresh token (7d) run out. Rotating JWT_SECRET and
 * JWT_REFRESH_SECRET and restarting ends every session at once.
 */
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { AdminUser } from "../models/AdminUser.js";
import { AuditLog } from "../models/AuditLog.js";

const MIN_LENGTH = 12;

function askHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) {
      reject(new Error("Run this in an interactive terminal; the password is not read from a pipe."));
      return;
    }
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          resolve(value);
          return;
        }
        if (c === "\u0003") { // Ctrl-C
          stdin.setRawMode(false);
          process.stdout.write("\n");
          process.exit(130);
        }
        if (c === "\u007f" || c === "\b") value = value.slice(0, -1);
        else value += c;
      }
    };
    stdin.on("data", onData);
  });
}

async function main() {
  const email = (process.argv[2] ?? "").trim().toLowerCase();
  if (!email) {
    console.error("Usage: bun src/scripts/set-admin-password.ts <email>");
    process.exit(1);
  }

  await mongoose.connect(env.MONGODB_URI);
  try {
    const user = await AdminUser.findOne({ email }).select("+password name email role status");
    if (!user) {
      console.error(`No portal account for ${email} in database "${mongoose.connection.name}".`);
      process.exit(1);
    }
    console.log(`Account: ${user.name} <${user.email}>, ${user.role}, ${user.status}, database "${mongoose.connection.name}"`);

    const first = await askHidden(`New password (at least ${MIN_LENGTH} characters): `);
    if (first.length < MIN_LENGTH) {
      console.error(`Too short: it needs at least ${MIN_LENGTH} characters. Nothing changed.`);
      process.exit(1);
    }
    if (await user.comparePassword(first)) {
      console.error("That is the current password. Nothing changed.");
      process.exit(1);
    }
    const second = await askHidden("Type it again: ");
    if (first !== second) {
      console.error("The two did not match. Nothing changed.");
      process.exit(1);
    }

    user.password = first;
    await user.save();

    await AuditLog.create({
      admin: user._id,
      adminEmail: user.email,
      action: "password_changed",
      detail: "Password set from the server with scripts/set-admin-password.ts",
    });

    console.log(`Password changed for ${user.email}.`);
    console.log("Sessions already open stay valid until their tokens expire (8h / 7d). Rotate JWT_SECRET and JWT_REFRESH_SECRET and restart to end them now.");
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
