// The step-by-step guides on the Tutorials page, in order. Each text has a row in i18n/messages.tsv.
import type { Capability } from "../../api/types";
import type { GuideStep } from "../../global/guide/guide-store";

export type GuidePicture = "order" | "check" | "design" | "plan" | "reply" | "material" | "count" | "machine" | "find" | "ping";

export interface TutorialStep {
  text: string;
  path: string;           // the page Ping opens for this step; "" = stay on the page the person is on
  target: string;         // the data-guide spot Ping points at; "field:" spots do not move on when pressed
  missing?: string;       // said when the spot is not there
  shortcut?: { label: string; path: string }; // the button beside the step
}

export interface TutorialGuide {
  key: string;
  title: string;
  picture: GuidePicture;
  capabilities: Capability[]; // shown to people who have one of these
  steps: TutorialStep[];
}

/** First step of a job on an order: the orders that wait for it now. */
function waitingOrders(text: string, status: string): TutorialStep {
  const path = `/orders?status=${status}`;
  return {
    text, path, target: "order-rows", missing: "No order is waiting for this now. Come back to this guide when there is one.",
    shortcut: { label: "Show these orders", path },
  };
}

export const guides: TutorialGuide[] = [
  {
    key: "add-order", title: "Add an order", picture: "order", capabilities: ["orders.review"],
    steps: [
      { text: "Open Orders and press Upload PO.", path: "/orders", target: "upload-po", shortcut: { label: "Upload PO", path: "/orders?upload=1" } },
      { text: "Drop the customer's PO file in the box, or press the box to choose the file.", path: "/orders?upload=1", target: "field:po-file" },
      { text: "Press Upload. The app reads the PO and opens the new order.", path: "/orders?upload=1", target: "upload-submit" },
    ],
  },
  {
    key: "check-po", title: "Check a new PO", picture: "check", capabilities: ["orders.review"],
    steps: [
      waitingOrders("Open an order that needs a field check.", "NEEDS_FIELD_CHECK"),
      { text: "Compare the yellow rows with the PO, and correct what is wrong.", path: "", target: "field:first-check" },
      { text: "Press Confirm fields. The order goes on to the next step.", path: "", target: "field-check-confirm" },
    ],
  },
  {
    key: "add-drawing", title: "Add the drawing of an order", picture: "design", capabilities: ["approvals.decide", "master_data.manage"],
    steps: [
      waitingOrders("Open an order that is in Design.", "DESIGNING"),
      { text: "Press Upload drawing and choose the file.", path: "", target: "field:upload-drawing",
        missing: "The app found an older design for this part. Press Reuse design, or Start new DFM to add a new drawing." },
      { text: "Tick that you reviewed the drawing, fill in the material and its size, then press Continue to Materials.", path: "", target: "design-complete" },
    ],
  },
  {
    key: "approve-plan", title: "Approve a plan", picture: "plan", capabilities: ["approvals.decide"],
    steps: [
      waitingOrders("Open an order that waits for approval.", "WAITING_APPROVAL"),
      { text: "Press Review plan, and compare the dates and costs.", path: "", target: "action:open_plan_review" },
      { text: "Press Approve. If the plan is not good, press Reject and choose the reason.", path: "", target: "plan-decision" },
    ],
  },
  {
    key: "send-reply", title: "Send the reply to a customer", picture: "reply", capabilities: ["orders.review"],
    steps: [
      waitingOrders("Open an order with a reply that is not sent yet.", "REPLY_DRAFTED"),
      { text: "Read the reply. Press Edit reply to change the words.", path: "", target: "field:customer-reply" },
      { text: "Press Approve and send by Gmail. If you sent it yourself, press Mark as sent.", path: "", target: "reply-send" },
    ],
  },
  {
    key: "order-material", title: "Order more material", picture: "material", capabilities: ["materials.manage"],
    steps: [
      { text: "Open Materials and press the material you need.", path: "/materials", target: "material-rows", shortcut: { label: "Open Materials", path: "/materials" } },
      { text: "Press Order more.", path: "", target: "order-more" },
      { text: "Check the supplier, quantity and date. After you ordered, press Ordered from supplier.", path: "", target: "field:order-more-form" },
      { text: "When it arrives, press Mark received in Purchase history.", path: "", target: "field:purchase-history" },
    ],
  },
  {
    key: "count-stock", title: "Count the stock", picture: "count", capabilities: ["materials.count"],
    steps: [
      { text: "Open Materials, then Cycle count, and choose the material.", path: "/materials?tab=count", target: "field:count-material",
        shortcut: { label: "Open Cycle count", path: "/materials?tab=count" } },
      { text: "Type the quantity you counted.", path: "/materials?tab=count", target: "field:count-quantity" },
      { text: "Press Save count. The stock now shows your number.", path: "/materials?tab=count", target: "count-save" },
    ],
  },
  {
    key: "report-breakdown", title: "Report a broken machine", picture: "machine", capabilities: ["machines.report"],
    steps: [
      { text: "Open Factory floor and press the machine.", path: "/", target: "machine-list", shortcut: { label: "Open Factory floor", path: "/" } },
      { text: "Press Log breakdown.", path: "", target: "log-breakdown" },
      { text: "Write what happened and how long it will take, then press Save. The app then plans the waiting jobs again.", path: "", target: "field:breakdown-form" },
    ],
  },
  {
    key: "find-order", title: "Find an order", picture: "find", capabilities: ["orders.view"],
    steps: [
      { text: "Open Orders and type the order number, the PO number or the customer.", path: "/orders", target: "field:order-search",
        shortcut: { label: "Open Orders", path: "/orders" } },
      { text: "Press the order to open it.", path: "", target: "order-rows" },
      { text: "The line at the top shows which step the order is in. Press a step to see more.", path: "", target: "field:order-steps" },
    ],
  },
  {
    key: "ask-ping", title: "Ask Ping a question", picture: "ping", capabilities: ["assistant.use"],
    steps: [
      { text: "Open Agent Chat and press New chat.", path: "/agent-chat", target: "new-chat",
        shortcut: { label: "Open Agent Chat", path: "/agent-chat" } },
      { text: "Type a question, for example: Which orders are late?", path: "", target: "field:chat-message" },
      { text: "Press Send. Ping answers with what is in the app.", path: "", target: "chat-send" },
    ],
  },
];

/** The same steps for Ping, who walks the person through them on the real pages. */
export function pingSteps(guide: TutorialGuide): GuideStep[] {
  return guide.steps.map(({ path, text, target, missing }) => ({ path, text, target, missing, ping_prompt: null }));
}
