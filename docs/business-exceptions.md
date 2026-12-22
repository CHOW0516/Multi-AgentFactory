# Factory exception tests ｜ 工厂异常测试

All ten scenarios were exercised through the backend using synthetic orders, disposable PostgreSQL and simulated AI and broker responses. The 13 focused tests passed. No UI changes, pushes or deployments.

已用模拟订单、临时 PostgreSQL、模拟 AI 和消息服务完成十种后端场景测试。13 项专项测试通过。未修改界面、推送或部署。

## Results ｜ 结果

The broader regression run passed 474 tests with 15 skips (14 live AI checks and one GreenMail check). After the final updates, 60 targeted tests passed, including the 13 focused cases. These runs overlap. Ruff and whitespace checks passed.

较大范围回归测试通过 474 项，跳过 15 项（14 项在线 AI 测试和 1 项 GreenMail 测试）。最后一次修改后通过 60 项针对性测试，包含上述 13 项专项用例。测试范围有重叠，不能直接相加。Ruff 和空白字符检查均通过。

| Scenario / 场景 | Verified behavior / 验证结果 |
| --- | --- |
| 1. Quantity reduction / 客户减量 | A revised PO requesting 10 pieces during a 50-piece run required sales review. The original quantity stayed at 50 and no automatic replacement event was sent. / 生产中从 50 件减至 10 件的修订订单需销售核对。原数量保留，未自动替换。 |
| 2. Drawing change / 修改图纸 | Uploading a new drawing after confirmation returned HTTP 409. Changes require engineering review. / 确认后上传新图纸返回 409，不能直接覆盖已确认的设计。 |
| 3. Supplier mistake / 供应商错料 | A mismatched material ID and a receipt of 100 against 10 ordered were rejected without changing the ledger. The correct receipt succeeded. / 编号不匹配、订 10 件却录入 100 件均被拦截，库存未变。正确收货成功。 |
| 4. Operator error / 错误报工 | Negative, boolean and excessive manual outputs were rejected. An active released job is required. / 拒绝负数、布尔值及超出时段目标的报工，要求有已放行的当前任务。 |
| 5. QC and scrap / 质检与报废 | Ten made with two rejected produced an accepted count of eight. Two replacements brought the accepted count to ten and triggered closure. A separate stock scrap transaction could consume only free stock. / 生产 10 件、不合格 2 件时仅计 8 件。补做两件后触发完工。另测原料报废，不能占用其他订单的预留。 |
| 6. Partial delivery / 分批交货 | The solver and reply draft agreed on 8 plus 2 out of 10. This checks the proposed split and customer wording only. / 排程与客户回复草稿均将 10 件拆成 8 件与 2 件。验证范围为交期方案和邮件内容。 |
| 7. Missing stock / 盘亏 | Counting 4 against a reservation of 10 invalidated the check. Attempting to issue 10 returned 409 without consuming the hold. / 预留 10 件、实盘 4 件时复核失败，发料 10 件返回 409，原预留未被扣减。 |
| 8. Concurrent access / 并发操作 | Two clerks each tried to issue 8 from 10. One succeeded, one was blocked and 2 remained. Sales cancellation raced a store purchase. A purchase committed first requires review. Cancellation committed first blocks the purchase. / 两人同时从 10 件库存各领 8 件，仅一人成功，剩 2 件。销售取消与仓库采购并发时，先买则提醒复核，先取消则阻止采购。 |
| 9. Price increase / 原料涨价 | Raising a BOM material cost from 3 to 100 invalidated the original proposal at recheck and lock. A new proposal showed a margin of −750 for 10 units at 25 each. / 物料单价从 3 升到 100，原排程复核及锁定均被拦截。10 件、单价 25 的订单重新计算利润为 −750。 |
| 10. Cancellation after purchase / 采购后取消 | Sent and received purchase records survived cancellation. Received stock stayed in inventory. The store received an actionable review notification. Further issues and purchases for the closed job were blocked. / 已发采购单与已收货记录均保留，到货库存未消失。仓库收到复核提醒，已关闭订单不得继续领料或新增采购。 |

## Operational limits ｜ 操作边界

- The receiving API accepts an optional scanned `material_id`. The current desktop sends quantity only. Without a scan the backend cannot identify a physically incorrect delivery. Confirm excess deliveries separately. / 收货接口可传入扫码获得的物料编号。现有桌面端只提交数量。没有扫码时系统无法识别实物错料，超额收货需另行核实。
- Manual output uses cumulative `count` and optional cumulative `rejected_count` for one slot. For example, 12 gross and 2 rejected means 10 accepted. Clients omitting rejected counts must submit good units only. The physical QC department remains external. No automatic supplier cancellation, shipment tracking or financial reversal was introduced. / 人工报工在同一时段内使用累计生产数和累计不合格数。例如总产量 12 件、拒收 2 件，合格数为 10 件。未传不合格数时请仅提交合格数量。现场质检仍在系统外完成。未自动撤销供应商订单、跟踪实际运输或冲销账款。
- Price rechecks cover newly calculated proposals with a cost snapshot. Recalculate older proposals before relying on the safeguard. A negative margin is visible for review and is not a universal ban on loss-making orders. / 新排程会记录成本快照，旧方案应重新计算。负利润会显示供审批人判断，系统不会一律禁止亏损订单。

## Repeat ｜ 复测

From `backend`, set `TEST_DATABASE_URL` to a disposable PostgreSQL test database. The test fixtures reset data. / 在 `backend` 目录中设置指向临时 PostgreSQL 测试库的 `TEST_DATABASE_URL`。测试会重置数据。

```sh
python -m pytest -q tests/domain/test_business_exceptions.py
```
