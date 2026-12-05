// The V1 test repo: chai-commerce, a small storefront + API + worker with one
// planted hallucination for the fixture brain. Copied into a fresh git repo per test run.
import { execFileSync } from "node:child_process";
import { cpSync } from "node:fs";
import path from "node:path";

export const V1_FIXTURES = __dirname;

export function makeChaiCommerce(dir: string): string {
  cpSync(path.join(__dirname, "chai-commerce"), dir, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("-c", "user.name=Chai Dev", "-c", "user.email=dev@chai.test", "add", "-A");
  git("-c", "user.name=Chai Dev", "-c", "user.email=dev@chai.test", "commit", "-q", "-m", "chai-commerce: storefront, API, worker");
  return dir;
}
