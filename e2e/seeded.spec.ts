import { expect, test } from "@playwright/test";
import {
  API_BASE_URL, api, launchDesktop, logInAsSales, managerToken, openRoute, salesToken, waitingApproval,
  type ApprovalSummary, type OrderSummary,
} from "./helpers";

// Opt in only for a throwaway local demo seeded with "seed --scenarios".
test.skip(process.env.E2E_DISPOSABLE !== "yes" || !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(API_BASE_URL),
  "Requires a disposable loopback API and matching desktop build");

test("manager reads the seeded approval queue", async () => {
  const manager = await managerToken();
  const rows = await api<ApprovalSummary[]>(manager, "GET", "/approvals?status=waiting");
  expect(rows.length).toBeGreaterThan(0);
  const row = await waitingApproval(manager, rows[0].order_id, rows[0].approval_type);
  expect(row.status).toBe("waiting");
  const pack = await api<ApprovalSummary>(manager, "GET", "/approvals/" + row.id);
  expect(pack.order_id).toBe(row.order_id);
});

test("sales can delete a new private chat and save a draft across reload without sending", async ({}, info) => {
  const sales = await salesToken();
  const orders = await api<{ items: OrderSummary[] }>(sales, "GET", "/orders?status=REPLY_DRAFTED");
  const order = orders.items[0];
  expect(order).toBeDefined();
  const path = `/orders/${order.id}/customer-message`;
  const read = () => api<{ id: string; draft_text: string; status: string }>(sales, "GET", path);
  const before = await read();
  const { app, page } = await launchDesktop(info.outputPath("profile"));
  try {
    const sends: string[] = [];
    const credentialUrls: string[] = [];
    const unexpected: number[] = [];
    page.on("response", response => {
      const url = new URL(response.url());
      if (url.origin === API_BASE_URL && response.status() >= 400 &&
        (url.pathname === "/api/attention" || url.pathname.endsWith("/messages"))) unexpected.push(response.status());
    });
    page.on("websocket", ws => {
      if (new URL(ws.url()).searchParams.has("token")) credentialUrls.push("websocket");
    });
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.searchParams.has("token")) credentialUrls.push(url.pathname);
      if (/\/customer-message\/(send|sent)$/.test(url.pathname)) sends.push(url.pathname);
    });
    await page.locator("#login-email").waitFor({ timeout: 90000 });
    const [login] = await Promise.all([
      page.waitForResponse(r => r.url() === API_BASE_URL + "/api/auth/login" && r.request().method() === "POST", { timeout: 60000 }),
      logInAsSales(page),
    ]);
    expect(login.ok()).toBe(true);
    await openRoute(page, "/agent-chat");
    const create = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/chat/threads"));
    await page.getByRole("button", { name: "New chat", exact: true }).click();
    const thread = await (await create).json();
    expect(thread.kind).toBe("private");
    await expect(page).toHaveURL(new RegExp(thread.id));
    const remove = page.getByRole("button", { name: "Delete chat", exact: true });
    await remove.click();
    await page.getByRole("dialog").getByText("Cancel", { exact: true }).click();
    await remove.click();
    const deleted = page.waitForResponse(r => r.request().method() === "DELETE" && r.url().endsWith("/threads/" + thread.id));
    await page.getByRole("dialog").getByText("Delete", { exact: true }).click();
    expect((await deleted).status()).toBe(204);
    const threads = await api<{ id: string }[]>(sales, "GET", "/chat/threads");
    expect(threads.some(t => t.id === thread.id)).toBe(false);
    await expect(page).not.toHaveURL(new RegExp(thread.id));
    await openRoute(page, "/orders/" + order.id);
    await expect(page.locator("iframe.pdf-viewer")).toHaveAttribute("src", /^blob:/);
    const card = page.getByRole("region", { name: "Customer reply" });
    await card.getByText("Edit reply", { exact: true }).click();
    const opening = "Test review " + Date.now();
    await card.getByLabel("Opening").fill(opening);
    await card.getByText("Save draft", { exact: true }).click();
    await expect(card.getByTestId("customer-reply-draft")).toContainText(opening);
    await page.reload();
    await expect(page.getByTestId("customer-reply-draft")).toContainText(opening);
    const saved = await read();
    expect(saved.status).toBe("draft");
    expect(saved.id).not.toBe(before.id);
    expect(saved.draft_text.split("\n\n").slice(-2)).toEqual(before.draft_text.split("\n\n").slice(-2));
    expect(sends).toEqual([]);
    expect(credentialUrls).toEqual([]);
    expect(unexpected).toEqual([]);
  } finally {
    await app.close();
  }
});
