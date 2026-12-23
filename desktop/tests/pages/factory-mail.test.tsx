import { readFileSync } from "node:fs";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import * as api from "../../src/api/client";
import { orders } from "../../src/components/mock-data";
import { displayName, MailboxPage, threadChip, type ThreadSummary } from "../../src/pages/mailbox/MailboxPage";
import "../../src/pages/mailbox/mocks";
import messages from "../../src/i18n/messages.tsv?raw";
import { useLocale } from "../../src/i18n/locale";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

beforeEach(() => { localStorage.clear(); logInAs("sales"); });

it("lists emails like Gmail with what each one became", async () => {
  renderPage(<MailboxPage />, { path: "/mailbox", route: "/mailbox" });
  const rows = await screen.findAllByTestId("mail-row");
  expect(rows).toHaveLength(6);
  expect(rows[0]).toHaveTextContent(`${orders[0].customer_name}, me 2`);
  expect(screen.getByText("Couldn't read")).toBeInTheDocument();
  expect(screen.getByText("Reply · accepts")).toBeInTheDocument();
});

it("filters by folder and by search", async () => {
  renderPage(<MailboxPage />, { path: "/mailbox", route: "/mailbox" });
  await screen.findAllByTestId("mail-row");
  const folders = within(screen.getByRole("navigation", { name: "Mail folders" }));
  await userEvent.click(folders.getByRole("button", { name: /Not a PO/ }));
  expect(screen.getAllByTestId("mail-row")).toHaveLength(1);
  expect(screen.getByText("December price list")).toBeInTheDocument();
  await userEvent.click(folders.getByRole("button", { name: /Failed/ }));
  expect(screen.getAllByTestId("mail-row")).toHaveLength(1);
  await userEvent.click(folders.getByRole("button", { name: /Inbox/ }));
  await userEvent.type(screen.getByPlaceholderText(/Search mail/), orders[2].order_number);
  expect(screen.getAllByTestId("mail-row")).toHaveLength(1);
});

it("opens a conversation: the email, what the agent read, and our Gmail reply", async () => {
  renderPage(<MailboxPage />, { path: "/mailbox", route: "/mailbox" });
  await userEvent.click((await screen.findAllByTestId("mail-row"))[0]);
  const box = await screen.findByTestId("mail-read-box");
  expect(within(box).getByText(orders[0].lines[0].part_number_text!)).toBeInTheDocument();
  expect(within(box).getByRole("button", { name: `Open ${orders[0].order_number}` })).toBeInTheDocument();
  expect(screen.getByTestId("mail-sent")).toHaveTextContent("Sent by Gmail, on the same thread");
  // Opened once, so it no longer counts as unread.
  await userEvent.click(screen.getByRole("button", { name: "Back to inbox" }));
  expect((await screen.findAllByTestId("mail-row"))[0]).not.toHaveClass("unread");
});

it("opens the right conversation from an order page link", async () => {
  renderPage(<MailboxPage />, { path: `/mailbox?order=${orders[2].id}`, route: "/mailbox" });
  expect(await screen.findByRole("heading", { name: new RegExp(`PO ${orders[2].po_number}`) })).toBeInTheDocument();
});

it("lets sales send a not-a-PO email back for reading", async () => {
  const treat = vi.fn(() => ({}));
  registerMock("POST", "/orders/:id/treat-as-po", () => treat());
  renderPage(<MailboxPage />, { path: "/mailbox?thread=mail-not-po", route: "/mailbox" });
  await userEvent.click(await screen.findByRole("button", { name: "This is a PO, read it" }));
  expect(treat).toHaveBeenCalledTimes(1);
});

it("keeps filtered emails in their own folder, with the reason and a way back", async () => {
  renderPage(<MailboxPage />, { path: "/mailbox", route: "/mailbox" });
  await screen.findAllByTestId("mail-row");
  expect(screen.queryByText("Test PO")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Filtered out" }));
  await userEvent.click(await screen.findByText("Test PO"));
  const box = await screen.findByTestId("mail-screening");
  expect(box).toHaveTextContent("Empty or test message with no order, question or file");
  await userEvent.click(within(box).getByRole("button", { name: "Not junk, move to inbox" }));
  await userEvent.click(await screen.findByRole("button", { name: /^Inbox/ }));
  expect(await screen.findByText("Test PO")).toBeInTheDocument();
});

it("has a translation for every reason the server can give", () => {
  const source = readFileSync("../backend/app/mail/screening.py", "utf8");
  const reasons = [...source.matchAll(/^[A-Z_]+ = '(.+)'\r?$/gm)].map((match) => match[1]);
  const known = new Set(messages.split("\n").map((line) => line.split("\t")[0]));
  expect(reasons.length).toBeGreaterThan(10);
  expect(reasons.filter((reason) => !known.has(reason))).toEqual([]);
});

it("names senders and picks one tag per thread", () => {
  expect(displayName('"Coral Buyer" <buyer@coral.example>')).toBe("Coral Buyer");
  expect(displayName("buyer@coral.example")).toBe("buyer@coral.example");
  const base = { intake_error: false, send_failed: true, order: null, reply: null } as unknown as ThreadSummary;
  expect(threadChip(base)).toEqual({ text: "Reply not sent", tone: "red" });
  expect(threadChip({ ...base, send_failed: false })).toBeNull();
});

it("shows older server matches even if the latest snippet does not contain the search", async () => {
  const fetch = vi.spyOn(api, "apiFetch");
  try {
    const base = await api.apiFetch<{ threads: ThreadSummary[] }>("/mailbox/threads");
    fetch.mockImplementation(async (path) => {
      if (!path.includes("search=historic")) return base;
      const second = path.includes("page=2");
      return { page: second ? 2 : 1, has_more: !second, threads: [base.threads[second ? 1 : 0]] };
    });
    renderPage(<MailboxPage />, { path: "/mailbox", route: "/mailbox" });
    await screen.findAllByTestId("mail-row");
    await userEvent.type(screen.getByPlaceholderText(/Search mail/), "historic");
    expect(await screen.findAllByTestId("mail-row", {}, { timeout: 3000 })).toHaveLength(2);
  } finally {
    fetch.mockRestore();
  }
});

it("translates one email only when the button is pressed, and keeps the original", async () => {
  const real = api.apiFetch;
  const translation = vi.fn(async () => ({ text: "请查收附件", shortened: false, numbers_match: false }));
  const fetch = vi.spyOn(api, "apiFetch").mockImplementation((path, options) =>
    path.includes("/translation?language=zh-Hans") ? translation() : real(path, options));
  useLocale.getState().select("zh-Hans");
  try {
    renderPage(<MailboxPage />, { path: "/mailbox?thread=mail-2", route: "/mailbox" });
    const button = await screen.findByRole("button", { name: "翻译成简体中文" });
    expect(translation).not.toHaveBeenCalled();
    await userEvent.click(button);
    const translated = await screen.findByTestId("mail-translation");
    expect(translated).toHaveTextContent("请查收附件");
    expect(within(translated).getByRole("alert")).toHaveTextContent("译文中有些数字与原文不同");
    expect(screen.getByTestId("mail-received")).toHaveTextContent("Please find attached our PO");
    await userEvent.click(screen.getByRole("button", { name: "隐藏译文" }));
    expect(screen.queryByTestId("mail-translation")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "翻译成简体中文" }));
    expect(screen.getByTestId("mail-translation")).toBeInTheDocument();
    expect(translation).toHaveBeenCalledTimes(1); // shown again without a second AI call
  } finally {
    fetch.mockRestore();
    useLocale.getState().select("en");
  }
});

it("has no translate button in English", async () => {
  renderPage(<MailboxPage />, { path: "/mailbox?thread=mail-2", route: "/mailbox" });
  await screen.findByTestId("mail-received");
  expect(screen.queryByRole("button", { name: /Translate to/ })).not.toBeInTheDocument();
});
