import { test, expect, type Page } from "@playwright/test";

const ROUTES = ["/", "/docs", "/docs/start", "/docs/cli", "/playground", "/install", "/benchmarks", "/roadmap"];

async function noHorizontalOverflow(page: Page): Promise<{ scrollWidth: number; innerWidth: number }> {
  return page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
}

test("home page loads with working links", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Plain code first");
  await expect(page.getByRole("link", { name: "Open the playground" })).toBeVisible();
  const links = await page.locator("a[href^='/']").evaluateAll((els) => els.map((e) => e.getAttribute("href")!));
  expect(links.length).toBeGreaterThan(4);
  for (const href of new Set(links)) {
    const res = await page.request.get(href);
    expect(res.status(), `status for ${href}`).toBeLessThan(400);
  }
});

test("docs have their own URLs and back/forward works at 390 and 1280 px", async ({ page }) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 860 });
    await page.goto("/docs");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Docs");

    await page.getByRole("link", { name: "Start", exact: true }).click();
    await expect(page).toHaveURL(/\/docs\/start$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Start");

    await page.getByRole("link", { name: "Command line", exact: true }).click();
    await expect(page).toHaveURL(/\/docs\/cli$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Command line");

    await page.goBack();
    await expect(page).toHaveURL(/\/docs\/start$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Start");

    await page.goForward();
    await expect(page).toHaveURL(/\/docs\/cli$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Command line");

    const box = await noHorizontalOverflow(page);
    expect(box.scrollWidth, `overflow at ${width}px on /docs/cli`).toBeLessThanOrEqual(box.innerWidth + 1);
  }
});

test("playground runs examples and user edits in the browser", async ({ page }) => {
  await page.goto("/playground");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Playground");
  // The first example runs automatically: hi Night.
  await expect(page.locator("body")).toContainText("hi Night", { timeout: 15_000 });
  await expect(page.locator("body")).toContainText("Done in");

  await page.getByRole("button", { name: "GCD and floats" }).click();
  await expect(page.locator("body")).toContainText("gcd(84, 36) = 12", { timeout: 15_000 });
  await expect(page.locator("body")).toContainText("average = 5");

  const editor = page.getByLabel("Program");
  await editor.fill('main {\n    print("answer", 6 * 7)\n}\n');
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator("body")).toContainText("answer 42", { timeout: 15_000 });

  // A compile error is shown with the line and a help text.
  await editor.fill('main {\n    print(missing_name)\n}\n');
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator("body")).toContainText("E036 at line 2", { timeout: 15_000 });

  // Features outside the browser subset report E090 with guidance.
  await editor.fill('class Dog {\n    name: str\n    fn new(name: str) { self.name = name }\n}\nmain {\n    print("x")\n}\n');
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator("body")).toContainText("E090 at line 1", { timeout: 15_000 });
});

test("benchmarks page shows the measured numbers", async ({ page }) => {
  await page.goto("/benchmarks");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Benchmarks");
  const body = page.locator("body");
  await expect(body).toContainText("fib");
  await expect(body).toContainText("sieve");
  await expect(body).toContainText("not run (no rustc)");
  await expect(body).toContainText("832040");
  await expect(body).toContainText("78498");
  await expect(body).toContainText("Measured, not estimated");
});

test("no horizontal overflow and no failed internal links at 390 and 1280 px", async ({ page }) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const route of ROUTES) {
      await page.goto(route);
      await page.waitForLoadState("networkidle");
      const box = await noHorizontalOverflow(page);
      expect(box.scrollWidth, `overflow at ${width}px on ${route}`).toBeLessThanOrEqual(box.innerWidth + 1);
      const links = await page.locator("a[href]").evaluateAll((els) => els.map((e) => e.getAttribute("href")!).filter((h) => h.startsWith("/")));
      for (const href of new Set(links)) {
        const res = await page.request.get(href);
        expect(res.status(), `link ${href} on ${route} at ${width}px`).toBeLessThan(400);
      }
    }
  }
});

test("basic pages render their headings", async ({ page }) => {
  await page.goto("/install");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Install");
  await page.goto("/roadmap");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Roadmap");
  await page.goto("/no-such-page");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
});
