import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

function run(file) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(here, file)], { stdio: "inherit" });
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${file} exited ${code}`))));
  });
}

const t0 = Date.now();
await run("fetch-core.mjs");
try {
  await run("fetch-yahoo.mjs");
} catch (err) {
  console.error("yahoo step failed; keeping last good Yahoo series if present:", err.message);
}
await run("fetch-policy.mjs");
try {
  await run("fetch-curves.mjs");
} catch (err) {
  console.error("g7 curves step failed; keeping last good curves:", err.message);
}
try {
  await run("fetch-liquidity.mjs");
} catch (err) {
  console.error("liquidity step failed; keeping last good data:", err.message);
}
try {
  await run("fetch-policy-bonds.mjs");
} catch (err) {
  console.error("policy-bonds step failed; keeping last good data:", err.message);
}
try {
  await run("fetch-cot.mjs");
} catch (err) {
  console.error("cot step failed; keeping last good data:", err.message);
}
try {
  await run("scrape-calendars.mjs");
} catch (err) {
  console.error("calendar check failed; keeping last good meetings.json:", err.message);
}
console.log(`macro fetch finished in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
