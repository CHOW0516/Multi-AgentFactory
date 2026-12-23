import { afterEach, describe, expect, it } from "vitest";
import { serverText } from "../../src/components/server-text";
import { nameText } from "../../src/i18n/names";
import { useLocale } from "../../src/i18n/locale";
import messages from "../../src/i18n/messages.tsv?raw";
import source from "../../src/components/server-text.ts?raw";

const useLanguage = (language: "en" | "zh-Hans" | "ms") => useLocale.getState().select(language);
afterEach(() => useLanguage("en"));

const explanation = "The full order can ship by 03 January 2027. This plan meets the date by adding overtime. "
  + "Overtime is 1.50 hours, costing 45.00 MYR. Other options were skipped because split: a split requires a due date and a "
  + "remaining quantity that cannot ship together; move other order: no lower-priority order needed to move.";

describe("sentences the agents write", () => {
  it("has a translation row for every known sentence", () => {
    const keys = new Set(messages.split("\n").map((line) => line.split("\t")[0]));
    const list = source.slice(source.indexOf("const SENTENCES"), source.indexOf("\n];"));
    const sentences = [...list.matchAll(/^ {2}(".*"),$/gm)].map((match) => JSON.parse(match[1]) as string);
    expect(sentences.length).toBeGreaterThan(100);
    expect(sentences.filter((sentence) => !keys.has(sentence))).toEqual([]);
  });

  it("translates every sentence of a plan explanation and keeps the numbers", () => {
    useLanguage("zh-Hans");
    const chinese = serverText(explanation);
    expect(chinese).toContain("加班 1.50 小时，费用 45.00 MYR。");
    expect(chinese).toContain("2027");
    expect(chinese).not.toMatch(/[a-z]{3}/);
    useLanguage("ms");
    expect(serverText(explanation)).toMatch(/^Seluruh pesanan boleh dihantar .*2027\. Pelan ini memenuhi tarikh dengan menambah kerja lebih masa\. /);
  });

  it("leaves English as the server wrote it", () => {
    expect(serverText(explanation)).toBe(explanation);
  });

  it("translates several notes on one PO field", () => {
    useLanguage("zh-Hans");
    expect(serverText("Email body and attachment disagree; review both source quotes; Low extraction confidence"))
      .toBe("邮件正文与附件不一致；请核对两处原文；读取把握较低");
    expect(serverText("New customer CORALELECT added from this email. Check the details in Master data; Low extraction confidence"))
      .toBe("已根据此邮件新增客户 CORALELECT。请在主数据中检查资料；读取把握较低");
    expect(serverText("Order is linked to CORAL (Coral Sdn. Bhd.) but the PO names no customer"))
      .toBe("订单已关联到 CORAL（Coral Sdn. Bhd.），但 PO 上写的是 没有客户");
    expect(serverText("Revision of SO-2026-0012, which is already IN_PRODUCTION; change that order by hand"))
      .toContain("SO-2026-0012");
  });

  it("translates Ping's fix with the field, the problem and the hint", () => {
    useLanguage("ms");
    const text = serverText("Line 2 quantity: A positive quantity is required. Due date: An ISO delivery date is required. "
      + "Fix: type the date as YYYY-MM-DD. Then press Confirm fields.");
    expect(text).toBe("Baris 2 Kuantiti: Kuantiti mesti lebih daripada sifar. Tarikh akhir: Tarikh penghantaran dalam format "
      + "YYYY-MM-DD diperlukan. Cara betulkan: taip tarikh sebagai YYYY-MM-DD. Kemudian tekan Sahkan medan.");
  });

  it("translates the cause of a missing plan and a stock warning in front of a fix", () => {
    useLanguage("zh-Hans");
    expect(serverText("Part CORAL-1084, ABC.2 has no machine steps, so the planner does not know how to make it. "
      + "Ask your admin to add the machine steps for this part, then press Re-plan.")).not.toMatch(/planner|admin/);
    expect(serverText("AL-6061: short 1.5 m. A draft purchase request was made. Order it from your supplier, then record the arrival under Materials."))
      .toMatch(/^AL-6061.*1\.5 m.*已创建采购申请草稿/);
    expect(serverText("Checking and reserving material failed after 3 attempts. Reason: the app lost track of the running step."))
      .toBe("检查并预留物料：尝试 3 次后失败。原因：应用丢失了正在运行的步骤。");
    expect(serverText("Step 1: 20 / 50; Step 2: 0 / 50")).toBe("工序 1：20 / 50；工序 2：0 / 50");
    expect(serverText("LATHE-01 is unavailable: breakdown")).toBe("LATHE-01 不可用：故障");
  });

  it("keeps an unknown sentence as written and still translates the next one", () => {
    useLanguage("zh-Hans");
    expect(serverText("Something nobody listed. Press Confirm fields.")).toBe("Something nobody listed. 按“确认字段”。");
    expect(serverText("Written as 12/05/26; could be 12 May")).toBe("Written as 12/05/26; could be 12 May");
    expect(serverText("")).toBe("");
    expect(serverText("e.g. a user note with no end")).toBe("e.g. a user note with no end");
  });
});

describe("machine and material names", () => {
  it("shows the factory words in the chosen language and keeps codes, sizes and unknown words", () => {
    expect(nameText("CNC Lathe 1", "zh-Hans")).toBe("数控车床 1");
    expect(nameText("Aluminium 6061 round bar 20mm", "zh-Hans")).toBe("铝 6061 圆棒 20mm");
    expect(nameText("Mild steel sheet SPCC 1.2mm", "ms")).toBe("Kepingan keluli lembut SPCC 1.2mm");
    expect(nameText("Haas VF-2", "zh-Hans")).toBe("Haas VF-2");
    expect(nameText("Barcode Millennium", "zh-Hans")).toBe("Barcode Millennium");
    expect(nameText("CNC Lathe 1", "en")).toBe("CNC Lathe 1");
  });
});
