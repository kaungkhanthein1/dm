/**
 * Let the team do what waits, with the free model on this computer.
 * Usage: npm run team -- <workspace> [--list]
 * It never approves and never posts. --list only shows the jobs.
 */
import { jobsOf, runTeam } from "../src/team/crew.js";
import { readTeam } from "../src/team/log.js";
import { listTenants } from "../src/tenants/loader.js";

const args = process.argv.slice(2);
const [ws = ""] = args.filter((a) => a !== "--list");
if (!listTenants().includes(ws)) {
  console.error(`Name a workspace: ${listTenants().join(", ")}`);
  process.exit(1);
}
const { jobs, aside } = jobsOf(ws);
for (const j of jobs) console.log(`waits: ${j.who}, ${j.what}`);
for (const a of aside) console.log(`not now: ${a.what}. ${a.why}`);
if (!jobs.length) console.log("Nothing waits for the team.");
if (jobs.length && !args.includes("--list")) {
  const before = readTeam(ws).length;
  if (!(await runTeam(ws, console.log))) {
    console.error("The team is already at work in another window.");
    process.exit(1);
  }
  if (readTeam(ws).slice(before).some((d) => d.result !== "done")) process.exit(1);
}
