import assert from "node:assert/strict";
import { chromium } from "@playwright/test";

const frontend = "http://127.0.0.1:8080";
const backend = "http://[::1]:8080";
const liveness = "/actuator/health/liveness";

async function requireUp(status, readBody, description) {
  assert.equal(status, 200, `${description} did not return HTTP 200`);
  const body = await readBody();
  assert(
    body && Object.keys(body).length === 1 && body.status === "UP",
    `${description} did not return the expected liveness response`,
  );
}

async function smoke() {
  assert(
    process.env.APEX_LIVE_DISPOSABLE === "1",
    "Set APEX_LIVE_DISPOSABLE=1 after confirming these loopback listeners serve your disposable environment.",
  );
  const health = await fetch(backend + liveness, {
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  }).catch(() => {
    throw new Error(`The pinned backend did not respond on ${backend}.`);
  });
  await requireUp(health.status, () => health.json(), "Direct backend");

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const [probe, document] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url() === frontend + liveness &&
          response.request().method() === "GET",
        { timeout: 10_000 },
      ),
      page.goto(frontend, { timeout: 10_000 }),
    ]);
    assert(
      document?.ok() && page.url() === `${frontend}/`,
      "Open the app with npm run dev on the documented loopback address.",
    );
    assert.equal(
      probe.status(),
      200,
      "The startup probe did not return HTTP 200",
    );
    assert(
      !(await probe.headerValue("set-cookie")) &&
        !probe.request().redirectedFrom(),
      "The liveness probe must be direct and must not create a session.",
    );
    await page
      .getByRole("link", { name: "Explore accounts" })
      .waitFor({ timeout: 5_000 });
    const live = await page.evaluate(async (path) => {
      const response = await fetch(path, {
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(5_000),
      });
      return { status: response.status, body: await response.json() };
    }, liveness);
    await requireUp(live.status, () => live.body, "Vite-proxied backend");
    const denied = await page.evaluate(async () => {
      const response = await fetch("/api/v1/actuator/health", {
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(5_000),
      });
      return (
        response.status === 401 &&
        (await response.json()).code === "AUTHENTICATION_REQUIRED"
      );
    });
    assert(denied, "The API proxy did not return the bank's anonymous denial.");
    console.log("Live public smoke passed through the Vite proxy in Chromium.");
  } finally {
    await browser.close();
  }
}

smoke().catch((error) => {
  console.error(`Live public smoke failed. ${error.message}`);
  process.exitCode = 1;
});
