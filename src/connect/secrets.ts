/**
 * Page access, kept in the Mac's own Keychain: encrypted, never in a file, a log or a page.
 * A server has no Keychain, so connecting works only where the operator sits.
 */
import { spawn } from "node:child_process";

export interface SecretStore {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  remove(name: string): Promise<void>;
}

const SERVICE = "dm-pages";
/** The value goes in through stdin: arguments can be read by every program on the Mac. */
function security(args: string[], input = ""): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn("/usr/bin/security", args, { stdio: ["pipe", "pipe", "ignore"], timeout: 60_000 });
    let out = "";
    p.stdout.on("data", (d: Buffer) => (out += d.toString("utf8")));
    p.on("error", reject);
    p.on("close", (code) => resolve({ code, out }));
    p.stdin.end(input);
  });
}

const keychain: SecretStore = {
  async get(name) {
    const { code, out } = await security(["find-generic-password", "-s", SERVICE, "-a", name, "-w"]);
    if (code === 44) return null; // no such item
    if (code !== 0) throw new Error("The Mac's Keychain did not open. Unlock it and try again.");
    return Buffer.from(out.trim(), "base64").toString("utf8");
  },
  async set(name, value) {
    await security(["-i"], `add-generic-password -U -s ${SERVICE} -a ${name} -w ${Buffer.from(value).toString("base64")}\n`);
    // security -i hides a failed line, so look.
    if ((await this.get(name)) !== value) throw new Error("The Mac's Keychain did not keep it. Unlock it and try again.");
  },
  async remove(name) {
    const { code } = await security(["delete-generic-password", "-s", SERVICE, "-a", name]);
    if (code !== 0 && code !== 44) throw new Error("The Mac's Keychain did not remove it. Unlock it and try again.");
  },
};

let store: SecretStore | null = process.platform === "darwin" ? keychain : null;
/** Null = this computer cannot keep page access. */
export const secrets = (): SecretStore | null => store;
/** For tests, so they never touch a real Keychain. */
export const useSecretStore = (s: SecretStore | null): void => void (store = s);
