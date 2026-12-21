import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/app.ts";

test("health endpoint answers", async () => {
  const server = createApp().listen(0);
  const { port } = server.address() as AddressInfo;
  try {
    const res = await fetch(`http://localhost:${port}/health`);
    const body = (await res.json()) as { service: string };
    assert.equal(body.service, "twiggy-api");
  } finally {
    server.close();
  }
});
