import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("admin operations endpoint access", () => {
  let server: Server;
  let baseUrl = "";

  beforeAll(async () => {
    process.env["DATABASE_URL"] ??=
      "postgres://test:test@127.0.0.1:1/operations_test";
    const [{ default: express }, { default: adminRouter }] = await Promise.all([
      import("express"),
      import("../routes/admin"),
    ]);
    const app = express();
    app.use(adminRouter);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Test server did not bind to a TCP port.");
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (!server) return;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  it("rejects unauthenticated requests before reading private telemetry", async () => {
    const response = await fetch(`${baseUrl}/admin/operations`);
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toContain("private");
    expect(await response.json()).toEqual({
      error: "Admin wallet authentication required",
    });
  });
});
