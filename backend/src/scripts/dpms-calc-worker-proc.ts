/**
 * Task 07 A6: a separate worker process for the isolated checks. It connects to the scratch database it is given and
 * drains the calculation queue with its own owner id, exactly as a production worker would. Refuses anything but a
 * scratch database on 127.0.0.1.
 */
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*(e2e|scratch)/.test(uri)) { console.error("scratch database only"); process.exit(2); }
await mongoose.connect(uri);
const W = await import("../services/dpms/calc/worker.js");
const owner = `proc-${process.pid}`;
const only = process.env.DPMS_CALC_PROC_RUN || undefined;
let n = 0;
try {
  for (;;) {
    const r = await W.processNext({ owner, runId: only });
    if (!r) break;
    n++;
    if (only) break;
  }
  console.log(JSON.stringify({ owner, processed: n }));
} catch (e) {
  console.log(JSON.stringify({ owner, processed: n, error: (e as Error).message }));
}
await mongoose.disconnect();
process.exit(0);
