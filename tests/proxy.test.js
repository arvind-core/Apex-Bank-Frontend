// @vitest-environment node
import { createServer as createHttpServer } from "node:http";
import { once } from "node:events";
import { createServer as createViteServer } from "vite";
import { expect, it } from "vitest";
import dev from "../vite.dev.config";

it("preserves the HTTP origin and cookie contract through Vite’s API proxy", async () => {
  const proxied = [];
  const stub = createHttpServer((request, response) => {
    proxied.push({ url: request.url, headers: request.headers });
    response.writeHead(503, {
      "content-type": "application/json",
      "set-cookie":
        "synthetic=value; Secure; HttpOnly; SameSite=Lax; Path=/api/v1/auth",
    });
    response.end('{"code":"SESSION_UNAVAILABLE"}');
  });
  stub.listen(0, "::1");
  await once(stub, "listening");
  const target = `http://[::1]:${stub.address().port}`;
  const proxy = Object.fromEntries(
    Object.entries(dev.server.proxy).map(([path, config]) => [
      path,
      { ...config, target },
    ]),
  );
  let vite;
  try {
    vite = await createViteServer({
      configFile: false,
      server: { ...dev.server, port: 0, hmr: false, proxy },
    });
    await vite.listen();
    const { port } = vite.httpServer.address();
    const origin = `http://127.0.0.1:${port}`;
    const response = await fetch(`${origin}/api/v1/auth/refresh?check=1`, {
      method: "POST",
      headers: {
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "X-ApexBank-Session": "1",
        Accept: "text/html",
      },
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "SESSION_UNAVAILABLE" });
    expect(response.headers.getSetCookie()).toEqual([
      "synthetic=value; Secure; HttpOnly; SameSite=Lax; Path=/api/v1/auth",
    ]);
    expect(proxied[0]).toMatchObject({
      url: "/api/v1/auth/refresh?check=1",
      headers: {
        host: `127.0.0.1:${port}`,
        origin,
        "sec-fetch-site": "same-origin",
        "x-apexbank-session": "1",
      },
    });
    expect(proxied[0].headers["x-forwarded-for"]).toBeUndefined();
    expect(proxied[0].headers["x-forwarded-host"]).toBeUndefined();
    const liveness = await fetch(`${origin}/actuator/health/liveness`);
    await liveness.text();
    expect(proxied[1].url).toBe("/actuator/health/liveness");
    const nearMiss = await fetch(`${origin}/api/v10`, {
      headers: { Accept: "text/html" },
    });
    expect(await nearMiss.text()).toContain("<html");
    expect(proxied).toHaveLength(2);
  } finally {
    await vite?.close();
    await new Promise((resolve, reject) =>
      stub.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
