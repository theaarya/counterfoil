// Seeds synthetic sample data into the LOCAL D1 of the dev environment (.wrangler/state).
// Never touches a remote database. Runs once: an already-seeded database is left alone.
//
//   npm run sample

import { getPlatformProxy } from "wrangler";
import { istDate } from "../src/lib/dates";
import { SAMPLE_YEAR_DAYS, seedSampleData, seedSampleNights, seedSampleViews, seedSampleYear } from "./sample-data";

const SAMPLE_ENV = "dev";

const { env, dispose } = await getPlatformProxy<Env>({ environment: SAMPLE_ENV, persist: true, remoteBindings: false });
try {
  const accounts = (await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts").first<number>("n")) ?? 0;
  if (accounts > 0) {
    console.log(`Local D1 (${SAMPLE_ENV} env) already has ${accounts} accounts; nothing seeded. Delete .wrangler/state to start over.`);
  } else {
    const result = await seedSampleData(env.DB, istDate(new Date()), SAMPLE_YEAR_DAYS);
    await seedSampleViews(env.DB, istDate(new Date()));
    await seedSampleYear(env.DB, istDate(new Date()));
    await seedSampleNights(env.DB, istDate(new Date()));
    console.log(`Seeded local D1 (${SAMPLE_ENV} env): bank rows ${result.bankRows}, trades ${result.trades}, daily valuations ${SAMPLE_YEAR_DAYS + 1}`);
  }
} finally {
  await dispose();
}
