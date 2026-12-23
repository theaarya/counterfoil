import { handleFetch } from "./auth/oauth";
import { istDate } from "./lib/dates";

export { CollectorWorkflow } from "./collector/workflow";

export default {
  fetch: handleFetch,
  // The mail reader is large and no page needs it, so it loads with the first mail.
  async email(message, env) {
    await (await import("./email")).handleEmail(message, env.DB);
  },
  async scheduled(controller, env) {
    const asOf = istDate(new Date(controller.scheduledTime));
    const instance = await env.COLLECTOR.create({ id: `collect-${asOf}-${controller.scheduledTime}`, params: { asOf } });
    console.log(JSON.stringify({ event: "collector_started", instanceId: instance.id, asOf }));
  },
} satisfies ExportedHandler<Env>;
