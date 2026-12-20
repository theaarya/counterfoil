import { describe, expect, it } from "vitest";
import { app } from "../src/app";

describe("app", () => {
  it("answers the health check", async () => {
    const res = await app.request("/healthz", {}, { ENVIRONMENT: "dev" });
    expect(await res.json()).toEqual({ ok: true, environment: "dev" });
  });
});
