# Test files

72 purchase order files and 59 part drawings for trying Factory Commit.

**All of this is made up.** The companies, people, prices and drawings are not real. Do not make real parts from the drawings.

## Quick start

1. Sign in to Factory Commit as **Sales** and open **Orders**.
2. Upload [01-brisk-coupling.pdf](purchase-orders/1-normal/01-brisk-coupling.pdf). The AI reads it and shows the values.
3. Check the values and confirm the PO.
4. Sign in as **Planner** or **Manager** and open the same order. At **Designing**, upload its drawing, [BRISK-1007-revB.pdf](drawings/1-one-for-each-part/BRISK-1007-revB.pdf). The material should fill in as 6061-T6, Ø20 mm.
5. Continue to materials and the schedule. A **Manager** approves the plan. An **Admin** can do every step with one account.

To download a file on GitHub, open it and press the download button. To get everything, press **Code > Download ZIP** on the main page of the repository.

## Good to know

- The upload screen takes PDF and pictures. Word and Excel POs work by email, so they are in the email folder.
- The files use the customers and parts of the demo data (`python -m app.simulator seed`).
- The empty **PO revision** box is marked for a check on most files. That is normal. Leave it empty and confirm.
- If somebody already uploaded a file, uploading it again gives a **possible duplicate** warning. That is correct. Try another file.
- Material and schedule results depend on the stock and the orders in the app at that moment.
- The delivery dates are for testing around the end of December 2026. Later, more of them will be in the past.
- The answer sheets have a Pass/Fail column: [purchase orders](answer-sheet-purchase-orders.xlsx) and [drawings](answer-sheet-drawings.xlsx).

## Purchase orders

| Folder | Files | What is inside |
|---|---|---|
| [1-normal](purchase-orders/1-normal) | 18 | Clean POs |
| [2-has-a-quotation](purchase-orders/2-has-a-quotation) | 6 | Same price and quantity as the open quotation |
| [3-several-items](purchase-orders/3-several-items) | 5 | 2 to 4 lines on one PO |
| [4-urgent-and-large](purchase-orders/4-urgent-and-large) | 6 | Rush, date already passed, 20,000 pcs, due on a holiday |
| [5-needs-checking](purchase-orders/5-needs-checking) | 11 | Missing date, wrong revision, low price, wrong total |
| [6-new-part-or-customer](purchase-orders/6-new-part-or-customer) | 6 | Not in the system yet |
| [7-repeat-and-changed](purchase-orders/7-repeat-and-changed) | 5 | The same PO sent again, then revision 2 and 3. Upload in number order |
| [8-hard-to-read](purchase-orders/8-hard-to-read) | 8 | Scan, phone photo, fax, Chinese, Malay |
| [9-email-only](purchase-orders/9-email-only) | 7 | Send by email only: 2 POs as email text, 1 Word file, 1 Excel file, and 3 files that are not POs |

<details>
<summary>Every purchase order file and what should happen</summary>

| File | What it tests | What should happen |
|---|---|---|
| [01-brisk-coupling.pdf](purchase-orders/1-normal/01-brisk-coupling.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [02-delta-mounting-plate.pdf](purchase-orders/1-normal/02-delta-mounting-plate.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [03-falcon-bushing.pdf](purchase-orders/1-normal/03-falcon-bushing.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [04-helix-housing.pdf](purchase-orders/1-normal/04-helix-housing.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [05-jade-bracket.pdf](purchase-orders/1-normal/05-jade-bracket.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [06-brisk-housing.pdf](purchase-orders/1-normal/06-brisk-housing.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [07-delta-enclosure.pdf](purchase-orders/1-normal/07-delta-enclosure.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [08-falcon-adapter.pdf](purchase-orders/1-normal/08-falcon-adapter.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [09-helix-housing-2.pdf](purchase-orders/1-normal/09-helix-housing-2.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [10-jade-tray.pdf](purchase-orders/1-normal/10-jade-tray.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [11-brisk-nozzle.pdf](purchase-orders/1-normal/11-brisk-nozzle.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [12-delta-mounting-plate-2.pdf](purchase-orders/1-normal/12-delta-mounting-plate-2.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [13-falcon-manifold.pdf](purchase-orders/1-normal/13-falcon-manifold.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [14-helix-shaft.pdf](purchase-orders/1-normal/14-helix-shaft.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [15-jade-guard.pdf](purchase-orders/1-normal/15-jade-guard.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [16-brisk-manifold.pdf](purchase-orders/1-normal/16-brisk-manifold.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [17-delta-enclosure-2.pdf](purchase-orders/1-normal/17-delta-enclosure-2.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [18-jade-tray-2.pdf](purchase-orders/1-normal/18-jade-tray-2.pdf) | Clean PO. The part has no quotation, so nothing can differ. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [19-acme-pin.pdf](purchase-orders/2-has-a-quotation/19-acme-pin.pdf) | Same price, quantity and revision as the open quotation. | Only the delivery date may be marked, if the quotation has another date. |
| [20-coral-spacer.pdf](purchase-orders/2-has-a-quotation/20-coral-spacer.pdf) | Same price, quantity and revision as the open quotation. | Only the delivery date may be marked, if the quotation has another date. |
| [21-ever-chassis.pdf](purchase-orders/2-has-a-quotation/21-ever-chassis.pdf) | Same price, quantity and revision as the open quotation. | Only the delivery date may be marked, if the quotation has another date. |
| [22-gamma-bracket-block.pdf](purchase-orders/2-has-a-quotation/22-gamma-bracket-block.pdf) | Same price, quantity and revision as the open quotation. | Only the delivery date may be marked, if the quotation has another date. |
| [23-gamma-pin.pdf](purchase-orders/2-has-a-quotation/23-gamma-pin.pdf) | Same price, quantity and revision as the open quotation. | Only the delivery date may be marked, if the quotation has another date. |
| [24-iris-mounting-plate.pdf](purchase-orders/2-has-a-quotation/24-iris-mounting-plate.pdf) | Same price, quantity and revision as the open quotation. | Only the delivery date may be marked, if the quotation has another date. |
| [25-delta-2-items.pdf](purchase-orders/3-several-items/25-delta-2-items.pdf) | 2 parts on one PO. | Both lines are read. All values are read correctly. Confirm it, then it goes on to Designing. |
| [26-falcon-3-items.pdf](purchase-orders/3-several-items/26-falcon-3-items.pdf) | 3 parts on one PO. | All 3 lines are read. All values are read correctly. Confirm it, then it goes on to Designing. |
| [27-jade-4-items.pdf](purchase-orders/3-several-items/27-jade-4-items.pdf) | 4 parts on one PO. | All 4 lines are read. All values are read correctly. Confirm it, then it goes on to Designing. |
| [28-brisk-4-items-2-pages.pdf](purchase-orders/3-several-items/28-brisk-4-items-2-pages.pdf) | 4 parts, and a second page with only terms. | All 4 lines are read and page 2 adds no lines. All values are read correctly. Confirm it, then it goes on to Designing. |
| [29-helix-same-part-twice.pdf](purchase-orders/3-several-items/29-helix-same-part-twice.pdf) | The same part is on two lines (60 and 40). | Part number is marked on both lines, so a person checks that the line is not a double. |
| [30-urgent-few-days.pdf](purchase-orders/4-urgent-and-large/30-urgent-few-days.pdf) | 1,500 pcs needed in about 5 days. | The plan probably cannot meet the date. The app should offer a later date or other options. |
| [31-small-urgent.pdf](purchase-orders/4-urgent-and-large/31-small-urgent.pdf) | Only 20 pcs, needed in about a week. | Small enough that the plan may meet the date, if material is in stock. |
| [32-date-already-passed.pdf](purchase-orders/4-urgent-and-large/32-date-already-passed.pdf) | The delivery date is 6 days ago. | The app should not promise this date. It should propose a new one. |
| [33-very-large-20000.pdf](purchase-orders/4-urgent-and-large/33-very-large-20000.pdf) | 20,000 pcs of one part. | Material shortage and a finish date far later than the PO date. |
| [34-one-piece.pdf](purchase-orders/4-urgent-and-large/34-one-piece.pdf) | Only 1 pc. | Read as quantity 1. All values are read correctly. Confirm it, then it goes on to Designing. |
| [35-due-on-holiday.pdf](purchase-orders/4-urgent-and-large/35-due-on-holiday.pdf) | Due on Chinese New Year, 6 Feb 2027 (factory holiday, a Saturday). | The plan should finish before the holiday. No work on 6 or 7 Feb. |
| [36-no-delivery-date.pdf](purchase-orders/5-needs-checking/36-no-delivery-date.pdf) | Delivery date is empty. | Asks for a delivery date. Confirm is blocked until you type one. |
| [37-date-says-asap.pdf](purchase-orders/5-needs-checking/37-date-says-asap.pdf) | Delivery date says ASAP. | Asks for a real date. Confirm is blocked until you type one. |
| [38-no-po-number.pdf](purchase-orders/5-needs-checking/38-no-po-number.pdf) | PO number is empty. | Asks for a PO number. Confirm is blocked until you type one. |
| [39-no-quantity.pdf](purchase-orders/5-needs-checking/39-no-quantity.pdf) | Quantity is empty. | Asks for a quantity. Confirm is blocked until you type one. |
| [40-wrong-revision.pdf](purchase-orders/5-needs-checking/40-wrong-revision.pdf) | PO says revision D. The factory has revision A. | Revision is marked: it differs from master data. |
| [41-price-below-quotation.pdf](purchase-orders/5-needs-checking/41-price-below-quotation.pdf) | Price is 30.50. The quotation says 35.99. | Unit price is marked: it differs from the quotation. The date may be marked too. |
| [42-quantity-above-quotation.pdf](purchase-orders/5-needs-checking/42-quantity-above-quotation.pdf) | Quantity is 1,500. The quotation says 1,000. | Quantity is marked: it differs from the quotation. The date may be marked too. |
| [43-no-price.pdf](purchase-orders/5-needs-checking/43-no-price.pdf) | Unit price is empty. The quotation says 33.39. | Unit price is marked: it differs from the quotation. The date may be marked too. |
| [44-unclear-date-03-04.pdf](purchase-orders/5-needs-checking/44-unclear-date-03-04.pdf) | Date is 03/04/2027: 3 April or 4 March? | Delivery date is marked as unclear. A person must choose day and month. |
| [45-two-delivery-dates.pdf](purchase-orders/5-needs-checking/45-two-delivery-dates.pdf) | Half is needed on one date and half on another. | Delivery date is empty and marked. Confirm is blocked until you type one date. |
| [46-wrong-line-total.pdf](purchase-orders/5-needs-checking/46-wrong-line-total.pdf) | 300 x 6.96 is 2,088.00, but the PO prints 2,888.00. | Quantity and unit price are marked: they do not match the line total. |
| [47-part-not-in-system.pdf](purchase-orders/6-new-part-or-customer/47-part-not-in-system.pdf) | Part BRISK-9001 is not in the system. | Part is marked and Confirm is blocked. Ping can help add the part. |
| [48-one-known-one-new-part.pdf](purchase-orders/6-new-part-or-customer/48-one-known-one-new-part.pdf) | Line 1 is a known part. Line 2 is new. | Only line 2 is marked. Confirm is blocked until the part is added. |
| [49-part-of-other-customer.pdf](purchase-orders/6-new-part-or-customer/49-part-of-other-customer.pdf) | Helix orders a part that belongs to Delta. | Part is marked: it exists under another customer. Confirm is blocked. |
| [50-new-customer-zenith.pdf](purchase-orders/6-new-part-or-customer/50-new-customer-zenith.pdf) | The customer and the part are both new. | Customer is marked. You can add the new customer, then the part. Confirm is blocked until then. |
| [51-new-customer-nova.pdf](purchase-orders/6-new-part-or-customer/51-new-customer-nova.pdf) | The customer and the part are both new. | Customer is marked. You can add the new customer, then the part. Confirm is blocked until then. |
| [52-customer-name-spelled-short.pdf](purchase-orders/6-new-part-or-customer/52-customer-name-spelled-short.pdf) | Says Falcon Aerospace, not the full name Falcon Aerospace Components. | Customer is marked as not matched. Type the right customer instead of adding a new one. |
| [53-original.pdf](purchase-orders/7-repeat-and-changed/53-original.pdf) | Upload this group in number order. The first PO. | All values are read correctly. Confirm it, then it goes on to Designing. |
| [54-same-po-sent-again.pdf](purchase-orders/7-repeat-and-changed/54-same-po-sent-again.pdf) | Same PO number and same details as the file before, in another layout. | PO number is marked as a possible duplicate of the first order. |
| [55-revision-2-more-pieces.pdf](purchase-orders/7-repeat-and-changed/55-revision-2-more-pieces.pdf) | Revision 2 of the same PO. 200 pcs becomes 350. | Linked to the first order as a revision, and replaces it. |
| [56-revision-3-earlier-date.pdf](purchase-orders/7-repeat-and-changed/56-revision-3-earlier-date.pdf) | Revision 3 of the same PO. The date is 3 weeks earlier. | Linked to the revision 2 order, and replaces it. |
| [57-same-number-other-customer.pdf](purchase-orders/7-repeat-and-changed/57-same-number-other-customer.pdf) | Same PO number as the Delta POs, but from Helix. | Not a duplicate, because it is another customer. All values are read correctly. Confirm it, then it goes on to Designing. |
| [58-tilted-scan.jpg](purchase-orders/8-hard-to-read/58-tilted-scan.jpg) | Tilted, pale scan (JPG). | The values are read correctly. Some may be marked for a check. |
| [59-scanned-pdf.pdf](purchase-orders/8-hard-to-read/59-scanned-pdf.pdf) | PDF that is only a picture, with 2 lines. | The values are read correctly. Some may be marked for a check. |
| [60-phone-photo.jpg](purchase-orders/8-hard-to-read/60-phone-photo.jpg) | Phone photo on a desk, with a shadow. | The values are read correctly. Some may be marked for a check. |
| [61-black-white-fax.tif](purchase-orders/8-hard-to-read/61-black-white-fax.tif) | Black and white fax (TIFF) with dots. | The values are read correctly. Some may be marked for a check. |
| [62-screenshot.png](purchase-orders/8-hard-to-read/62-screenshot.png) | Screenshot (PNG), bottom of the page is cut off. | The values are read correctly. Some may be marked for a check. |
| [63-chinese.pdf](purchase-orders/8-hard-to-read/63-chinese.pdf) | PO in Chinese. | The values are read correctly. Some may be marked for a check. |
| [64-malay.pdf](purchase-orders/8-hard-to-read/64-malay.pdf) | PO in Malay. | The values are read correctly. Some may be marked for a check. |
| [65-casual-message.pdf](purchase-orders/8-hard-to-read/65-casual-message.pdf) | Short casual message with no table, 2 parts. | Both lines are read. The delivery address only says usual place. |
| [66-po-in-email-text.txt](purchase-orders/9-email-only/66-po-in-email-text.txt) | Do not upload. Paste the text into an email to the factory mailbox. The PO is in the email text, with no file. | If the sender is unknown, release the email first. Then the app makes an order from the text. Customer, date and quantity are marked for a person to check. |
| [67-po-in-email-text-2-items.txt](purchase-orders/9-email-only/67-po-in-email-text-2-items.txt) | Do not upload. Paste the text into an email to the factory mailbox. The PO is in the email text, with no file. | If the sender is unknown, release the email first. Then the app makes an order from the text. Customer, date and quantity are marked for a person to check. |
| [68-word-attachment.docx](purchase-orders/9-email-only/68-word-attachment.docx) | Do not upload, because the upload screen takes only PDF and pictures. Send it as an email attachment. Word file with 2 parts. | If the sender is unknown, release the email first. Both lines are read. Customer, date and quantities are marked for a person to check. |
| [69-excel-attachment.xlsx](purchase-orders/9-email-only/69-excel-attachment.xlsx) | Do not upload, because the upload screen takes only PDF and pictures. Send it as an email attachment. Excel file with 2 parts. | If the sender is unknown, release the email first. Both lines are read. Customer, date and quantities are marked for a person to check. |
| [70-not-a-po-invoice.pdf](purchase-orders/9-email-only/70-not-a-po-invoice.pdf) | Send as an email attachment. Do not upload, because an upload is always treated as a PO. This is a supplier invoice. | No new order is made. |
| [71-not-a-po-price-request.pdf](purchase-orders/9-email-only/71-not-a-po-price-request.pdf) | Send as an email attachment. Do not upload, because an upload is always treated as a PO. The customer only asks for a price. | No new order is made. |
| [72-not-a-po-delivery-note.pdf](purchase-orders/9-email-only/72-not-a-po-delivery-note.pdf) | Send as an email attachment. Do not upload, because an upload is always treated as a PO. This is a supplier delivery note. | No new order is made. |

</details>

## Drawings

| Folder | Files | What is inside |
|---|---|---|
| [1-one-for-each-part](drawings/1-one-for-each-part) | 40 | A clean drawing for every demo part |
| [2-new-parts](drawings/2-new-parts) | 4 | For parts that are not in the system yet |
| [3-hard-cases](drawings/3-hard-cases) | 15 | Scan, photocopy, phone photo, other material, old revision, wrong part |

<details>
<summary>Every drawing, its PO files and what should happen</summary>

| Drawing | Use with PO | What it tests | What should happen |
|---|---|---|---|
| [ACME-1000-revA.pdf](drawings/1-one-for-each-part/ACME-1000-revA.pdf) | None | Clean drawing. | Material is filled in from the drawing and matches AL6061-PL-10. |
| [ACME-1070-revA.pdf](drawings/1-one-for-each-part/ACME-1070-revA.pdf) | [19](purchase-orders/2-has-a-quotation/19-acme-pin.pdf) | Clean drawing. | Material is filled in from the drawing and matches S45C-RD-30. |
| [ACME-1140-revB.pdf](drawings/1-one-for-each-part/ACME-1140-revB.pdf) | None | Clean drawing. | Material is filled in from the drawing and matches SS316-RD-20. |
| [ACME-1210-revA.pdf](drawings/1-one-for-each-part/ACME-1210-revA.pdf) | None | Clean drawing. | Material is filled in from the drawing and matches AL7075-PL-15. |
| [BRISK-1007-revB.pdf](drawings/1-one-for-each-part/BRISK-1007-revB.pdf) | [01](purchase-orders/1-normal/01-brisk-coupling.pdf), [28](purchase-orders/3-several-items/28-brisk-4-items-2-pages.pdf), [30](purchase-orders/4-urgent-and-large/30-urgent-few-days.pdf), [45](purchase-orders/5-needs-checking/45-two-delivery-dates.pdf), [65](purchase-orders/8-hard-to-read/65-casual-message.pdf) | Clean drawing. | Material is filled in from the drawing and matches AL6061-RD-20. |
| [BRISK-1077-revA.pdf](drawings/1-one-for-each-part/BRISK-1077-revA.pdf) | [06](purchase-orders/1-normal/06-brisk-housing.pdf), [28](purchase-orders/3-several-items/28-brisk-4-items-2-pages.pdf), [36](purchase-orders/5-needs-checking/36-no-delivery-date.pdf), [65](purchase-orders/8-hard-to-read/65-casual-message.pdf) | Clean drawing. | Material is filled in from the drawing and matches S45C-RD-30. |
| [BRISK-1147-revC.pdf](drawings/1-one-for-each-part/BRISK-1147-revC.pdf) | [16](purchase-orders/1-normal/16-brisk-manifold.pdf), [28](purchase-orders/3-several-items/28-brisk-4-items-2-pages.pdf), [68](purchase-orders/9-email-only/68-word-attachment.docx) | Clean drawing. | Material is filled in from the drawing and matches AL6061-RD-20. |
| [BRISK-1217-revA.pdf](drawings/1-one-for-each-part/BRISK-1217-revA.pdf) | [11](purchase-orders/1-normal/11-brisk-nozzle.pdf), [28](purchase-orders/3-several-items/28-brisk-4-items-2-pages.pdf), [58](purchase-orders/8-hard-to-read/58-tilted-scan.jpg), [68](purchase-orders/9-email-only/68-word-attachment.docx) | Clean drawing. | Material is filled in from the drawing and matches POM-RD-25. |
| [CORAL-1014-revA.pdf](drawings/1-one-for-each-part/CORAL-1014-revA.pdf) | None | Clean drawing. | Material is filled in from the drawing and matches S45C-RD-30. |
| [CORAL-1084-revB.pdf](drawings/1-one-for-each-part/CORAL-1084-revB.pdf) | [20](purchase-orders/2-has-a-quotation/20-coral-spacer.pdf) | Clean drawing. | Material is filled in from the drawing and matches AL6061-RD-20. |
| [CORAL-1154-revC.pdf](drawings/1-one-for-each-part/CORAL-1154-revC.pdf) | None | Clean drawing. | Material is filled in from the drawing and matches POM-RD-25. |
| [CORAL-1224-revB.pdf](drawings/1-one-for-each-part/CORAL-1224-revB.pdf) | [41](purchase-orders/5-needs-checking/41-price-below-quotation.pdf) | Clean drawing. | Material is filled in from the drawing and matches AL6061-PL-10. |
| [DELTA-1021-revA.pdf](drawings/1-one-for-each-part/DELTA-1021-revA.pdf) | [02](purchase-orders/1-normal/02-delta-mounting-plate.pdf), [25](purchase-orders/3-several-items/25-delta-2-items.pdf), [38](purchase-orders/5-needs-checking/38-no-po-number.pdf), [49](purchase-orders/6-new-part-or-customer/49-part-of-other-customer.pdf), [66](purchase-orders/9-email-only/66-po-in-email-text.txt) | Clean drawing. | Material is filled in from the drawing and matches SPCC-SH-2.0. |
| [DELTA-1091-revA.pdf](drawings/1-one-for-each-part/DELTA-1091-revA.pdf) | [07](purchase-orders/1-normal/07-delta-enclosure.pdf), [35](purchase-orders/4-urgent-and-large/35-due-on-holiday.pdf), [53](purchase-orders/7-repeat-and-changed/53-original.pdf), [54](purchase-orders/7-repeat-and-changed/54-same-po-sent-again.pdf), [55](purchase-orders/7-repeat-and-changed/55-revision-2-more-pieces.pdf), [56](purchase-orders/7-repeat-and-changed/56-revision-3-earlier-date.pdf) | Clean drawing. | Material is filled in from the drawing and matches SS304-SH-1.0. |
| [DELTA-1161-revA.pdf](drawings/1-one-for-each-part/DELTA-1161-revA.pdf) | [12](purchase-orders/1-normal/12-delta-mounting-plate-2.pdf), [46](purchase-orders/5-needs-checking/46-wrong-line-total.pdf) | Clean drawing. | Material is filled in from the drawing and matches AL5052-SH-1.5. |
| [DELTA-1231-revC.pdf](drawings/1-one-for-each-part/DELTA-1231-revC.pdf) | [17](purchase-orders/1-normal/17-delta-enclosure-2.pdf), [25](purchase-orders/3-several-items/25-delta-2-items.pdf), [62](purchase-orders/8-hard-to-read/62-screenshot.png) | Clean drawing. | Material is filled in from the drawing and matches SPCC-SH-1.2. |
| [EVER-1028-revA.pdf](drawings/1-one-for-each-part/EVER-1028-revA.pdf) | None | Clean drawing. | Material is filled in from the drawing and matches AL5052-SH-1.5. |
| [EVER-1098-revA.pdf](drawings/1-one-for-each-part/EVER-1098-revA.pdf) | None | Clean drawing. | Material is filled in from the drawing and matches GI-SH-1.0. |
| [EVER-1168-revA.pdf](drawings/1-one-for-each-part/EVER-1168-revA.pdf) | [21](purchase-orders/2-has-a-quotation/21-ever-chassis.pdf) | Clean drawing. | Material is filled in from the drawing and matches SPCC-SH-1.2. |
| [EVER-1238-revC.pdf](drawings/1-one-for-each-part/EVER-1238-revC.pdf) | None | Clean drawing. | Material is filled in from the drawing and matches AL5052-SH-3.0. |
| [FALCON-1035-revC.pdf](drawings/1-one-for-each-part/FALCON-1035-revC.pdf) | [03](purchase-orders/1-normal/03-falcon-bushing.pdf), [26](purchase-orders/3-several-items/26-falcon-3-items.pdf), [33](purchase-orders/4-urgent-and-large/33-very-large-20000.pdf), [59](purchase-orders/8-hard-to-read/59-scanned-pdf.pdf), [67](purchase-orders/9-email-only/67-po-in-email-text-2-items.txt) | Clean drawing. | Material is filled in from the drawing and matches SS304-RD-25. |
| [FALCON-1105-revA.pdf](drawings/1-one-for-each-part/FALCON-1105-revA.pdf) | [08](purchase-orders/1-normal/08-falcon-adapter.pdf), [26](purchase-orders/3-several-items/26-falcon-3-items.pdf), [40](purchase-orders/5-needs-checking/40-wrong-revision.pdf), [67](purchase-orders/9-email-only/67-po-in-email-text-2-items.txt) | Clean drawing. | Material is filled in from the drawing and matches AL7075-PL-15. |
| [FALCON-1175-revC.pdf](drawings/1-one-for-each-part/FALCON-1175-revC.pdf) | [34](purchase-orders/4-urgent-and-large/34-one-piece.pdf), [59](purchase-orders/8-hard-to-read/59-scanned-pdf.pdf) | Clean drawing. | Material is filled in from the drawing and matches AL6061-PL-10. |
| [FALCON-1245-revC.pdf](drawings/1-one-for-each-part/FALCON-1245-revC.pdf) | [13](purchase-orders/1-normal/13-falcon-manifold.pdf), [26](purchase-orders/3-several-items/26-falcon-3-items.pdf), [52](purchase-orders/6-new-part-or-customer/52-customer-name-spelled-short.pdf) | Clean drawing. | Material is filled in from the drawing and matches AL6061-RD-50. |
| [GAMMA-1042-revB.pdf](drawings/1-one-for-each-part/GAMMA-1042-revB.pdf) | [22](purchase-orders/2-has-a-quotation/22-gamma-bracket-block.pdf) | Clean drawing. | Material is filled in from the drawing and matches SS304-RD-25. |
| [GAMMA-1112-revA.pdf](drawings/1-one-for-each-part/GAMMA-1112-revA.pdf) | [23](purchase-orders/2-has-a-quotation/23-gamma-pin.pdf) | Clean drawing. | Material is filled in from the drawing and matches AL7075-PL-15. |
| [GAMMA-1182-revC.pdf](drawings/1-one-for-each-part/GAMMA-1182-revC.pdf) | None | Clean drawing. | Material is filled in from the drawing and matches BR-C360-RD-12. |
| [GAMMA-1252-revC.pdf](drawings/1-one-for-each-part/GAMMA-1252-revC.pdf) | [43](purchase-orders/5-needs-checking/43-no-price.pdf) | Clean drawing. | Material is filled in from the drawing and matches AL7075-PL-15. |
| [HELIX-1049-revC.pdf](drawings/1-one-for-each-part/HELIX-1049-revC.pdf) | [04](purchase-orders/1-normal/04-helix-housing.pdf), [32](purchase-orders/4-urgent-and-large/32-date-already-passed.pdf), [61](purchase-orders/8-hard-to-read/61-black-white-fax.tif) | Clean drawing. | Material is filled in from the drawing and matches S45C-RD-30. |
| [HELIX-1119-revB.pdf](drawings/1-one-for-each-part/HELIX-1119-revB.pdf) | [09](purchase-orders/1-normal/09-helix-housing-2.pdf), [39](purchase-orders/5-needs-checking/39-no-quantity.pdf), [64](purchase-orders/8-hard-to-read/64-malay.pdf) | Clean drawing. | Material is filled in from the drawing and matches SS304-RD-25. |
| [HELIX-1189-revA.pdf](drawings/1-one-for-each-part/HELIX-1189-revA.pdf) | [14](purchase-orders/1-normal/14-helix-shaft.pdf), [57](purchase-orders/7-repeat-and-changed/57-same-number-other-customer.pdf) | Clean drawing. | Material is filled in from the drawing and matches AL6061-PL-10. |
| [HELIX-1259-revA.pdf](drawings/1-one-for-each-part/HELIX-1259-revA.pdf) | [29](purchase-orders/3-several-items/29-helix-same-part-twice.pdf) | Clean drawing. | Material is filled in from the drawing and matches AL7075-PL-15. |
| [IRIS-1056-revA.pdf](drawings/1-one-for-each-part/IRIS-1056-revA.pdf) | None | Clean drawing. | Material is filled in from the drawing and matches SPCC-SH-1.2. |
| [IRIS-1126-revA.pdf](drawings/1-one-for-each-part/IRIS-1126-revA.pdf) | [42](purchase-orders/5-needs-checking/42-quantity-above-quotation.pdf) | Clean drawing. | Material is filled in from the drawing and matches SPCC-SH-2.0. |
| [IRIS-1196-revC.pdf](drawings/1-one-for-each-part/IRIS-1196-revC.pdf) | [24](purchase-orders/2-has-a-quotation/24-iris-mounting-plate.pdf) | Clean drawing. | Material is filled in from the drawing and matches SS304-SH-1.0. |
| [IRIS-1266-revA.pdf](drawings/1-one-for-each-part/IRIS-1266-revA.pdf) | None | Clean drawing. | Material is filled in from the drawing and matches GI-SH-1.0. |
| [JADE-1063-revA.pdf](drawings/1-one-for-each-part/JADE-1063-revA.pdf) | [15](purchase-orders/1-normal/15-jade-guard.pdf), [27](purchase-orders/3-several-items/27-jade-4-items.pdf), [60](purchase-orders/8-hard-to-read/60-phone-photo.jpg) | Clean drawing. | Material is filled in from the drawing and matches AL5052-SH-3.0. |
| [JADE-1133-revA.pdf](drawings/1-one-for-each-part/JADE-1133-revA.pdf) | [18](purchase-orders/1-normal/18-jade-tray-2.pdf), [27](purchase-orders/3-several-items/27-jade-4-items.pdf), [44](purchase-orders/5-needs-checking/44-unclear-date-03-04.pdf), [69](purchase-orders/9-email-only/69-excel-attachment.xlsx) | Clean drawing. | Material is filled in from the drawing and matches AL5052-SH-3.0. |
| [JADE-1203-revA.pdf](drawings/1-one-for-each-part/JADE-1203-revA.pdf) | [05](purchase-orders/1-normal/05-jade-bracket.pdf), [27](purchase-orders/3-several-items/27-jade-4-items.pdf), [37](purchase-orders/5-needs-checking/37-date-says-asap.pdf), [48](purchase-orders/6-new-part-or-customer/48-one-known-one-new-part.pdf) | Clean drawing. | Material is filled in from the drawing and matches SS304-SH-1.0. |
| [JADE-1273-revA.pdf](drawings/1-one-for-each-part/JADE-1273-revA.pdf) | [10](purchase-orders/1-normal/10-jade-tray.pdf), [27](purchase-orders/3-several-items/27-jade-4-items.pdf), [31](purchase-orders/4-urgent-and-large/31-small-urgent.pdf), [63](purchase-orders/8-hard-to-read/63-chinese.pdf), [69](purchase-orders/9-email-only/69-excel-attachment.xlsx) | Clean drawing. | Material is filled in from the drawing and matches SS304-SH-1.5. |
| [BRISK-9001-revA.pdf](drawings/2-new-parts/BRISK-9001-revA.pdf) | [47](purchase-orders/6-new-part-or-customer/47-part-not-in-system.pdf) | The part is not in the system yet. | Add the part first, with material SPCC-SH-1.2. After that the drawing matches. |
| [JADE-9002-revA.pdf](drawings/2-new-parts/JADE-9002-revA.pdf) | [48](purchase-orders/6-new-part-or-customer/48-one-known-one-new-part.pdf) | The part is not in the system yet. | Add the part first, with material SPCC-SH-2.0. After that the drawing matches. |
| [ZM-4410-revA.pdf](drawings/2-new-parts/ZM-4410-revA.pdf) | [50](purchase-orders/6-new-part-or-customer/50-new-customer-zenith.pdf) | The part is not in the system yet. | Add the part first, with material SS316-RD-20. After that the drawing matches. |
| [NA-2205-revA.pdf](drawings/2-new-parts/NA-2205-revA.pdf) | [51](purchase-orders/6-new-part-or-customer/51-new-customer-nova.pdf) | The part is not in the system yet. | Add the part first, with material GI-SH-1.0. After that the drawing matches. |
| [01-tilted-scan-BRISK-1077.pdf](drawings/3-hard-cases/01-tilted-scan-BRISK-1077.pdf) | [06](purchase-orders/1-normal/06-brisk-housing.pdf), [28](purchase-orders/3-several-items/28-brisk-4-items-2-pages.pdf), [36](purchase-orders/5-needs-checking/36-no-delivery-date.pdf), [65](purchase-orders/8-hard-to-read/65-casual-message.pdf) | Tilted scan. The PDF is only a picture. | Material is read as S45C Ø30 and matches. |
| [02-old-photocopy-HELIX-1119.png](drawings/3-hard-cases/02-old-photocopy-HELIX-1119.png) | [09](purchase-orders/1-normal/09-helix-housing-2.pdf), [39](purchase-orders/5-needs-checking/39-no-quantity.pdf), [64](purchase-orders/8-hard-to-read/64-malay.pdf) | Old black and white photocopy (PNG). | Material is read as 304 Ø25 and matches. |
| [03-phone-photo-JADE-1063.jpg](drawings/3-hard-cases/03-phone-photo-JADE-1063.jpg) | [15](purchase-orders/1-normal/15-jade-guard.pdf), [27](purchase-orders/3-several-items/27-jade-4-items.pdf), [60](purchase-orders/8-hard-to-read/60-phone-photo.jpg) | Phone photo with a shadow (JPG). | Material is read as 5052, 3.0 mm and matches. |
| [04-chinese-JADE-1273.pdf](drawings/3-hard-cases/04-chinese-JADE-1273.pdf) | [10](purchase-orders/1-normal/10-jade-tray.pdf), [27](purchase-orders/3-several-items/27-jade-4-items.pdf), [31](purchase-orders/4-urgent-and-large/31-small-urgent.pdf), [63](purchase-orders/8-hard-to-read/63-chinese.pdf), [69](purchase-orders/9-email-only/69-excel-attachment.xlsx) | Title block and notes in Chinese. | Material is read as 304, 1.5 mm and matches. |
| [05-no-material-DELTA-1091.pdf](drawings/3-hard-cases/05-no-material-DELTA-1091.pdf) | [07](purchase-orders/1-normal/07-delta-enclosure.pdf), [35](purchase-orders/4-urgent-and-large/35-due-on-holiday.pdf), [53](purchase-orders/7-repeat-and-changed/53-original.pdf), [54](purchase-orders/7-repeat-and-changed/54-same-po-sent-again.pdf), [55](purchase-orders/7-repeat-and-changed/55-revision-2-more-pieces.pdf), [56](purchase-orders/7-repeat-and-changed/56-revision-3-earlier-date.pdf) | The material box is empty. | No material comes from the drawing. The app uses the material code of the part. |
| [06-other-material-HELIX-1049.pdf](drawings/3-hard-cases/06-other-material-HELIX-1049.pdf) | [04](purchase-orders/1-normal/04-helix-housing.pdf), [32](purchase-orders/4-urgent-and-large/32-date-already-passed.pdf), [61](purchase-orders/8-hard-to-read/61-black-white-fax.tif) | Drawing says SUS304 Ø25. The part is saved with S45C Ø30. | Red warning, with a button to use SS304-RD-25. Nothing changes until you press it. |
| [07-other-size-BRISK-1007.pdf](drawings/3-hard-cases/07-other-size-BRISK-1007.pdf) | [01](purchase-orders/1-normal/01-brisk-coupling.pdf), [28](purchase-orders/3-several-items/28-brisk-4-items-2-pages.pdf), [30](purchase-orders/4-urgent-and-large/30-urgent-few-days.pdf), [45](purchase-orders/5-needs-checking/45-two-delivery-dates.pdf), [65](purchase-orders/8-hard-to-read/65-casual-message.pdf) | Same alloy, but Ø30. The part is saved with Ø20. | Red warning, with a button to use AL6061-RD-30. |
| [08-material-not-in-stock-FALCON-1035.pdf](drawings/3-hard-cases/08-material-not-in-stock-FALCON-1035.pdf) | [03](purchase-orders/1-normal/03-falcon-bushing.pdf), [26](purchase-orders/3-several-items/26-falcon-3-items.pdf), [33](purchase-orders/4-urgent-and-large/33-very-large-20000.pdf), [59](purchase-orders/8-hard-to-read/59-scanned-pdf.pdf), [67](purchase-orders/9-email-only/67-po-in-email-text-2-items.txt) | Drawing says SKD11, which the factory does not stock. | The app shows the words and asks a person to check. No button. |
| [09-size-in-inches-FALCON-1245.pdf](drawings/3-hard-cases/09-size-in-inches-FALCON-1245.pdf) | [13](purchase-orders/1-normal/13-falcon-manifold.pdf), [26](purchase-orders/3-several-items/26-falcon-3-items.pdf), [52](purchase-orders/6-new-part-or-customer/52-customer-name-spelled-short.pdf) | Bar size is 2 inches. | The alloy is recognised. The inch size is not compared, so check the size yourself. |
| [10-grade-only-IRIS-1126.pdf](drawings/3-hard-cases/10-grade-only-IRIS-1126.pdf) | [42](purchase-orders/5-needs-checking/42-quantity-above-quotation.pdf) | Says only SPCC, with no thickness. | Matches the saved SPCC sheet. |
| [11-old-revision-FALCON-1245.pdf](drawings/3-hard-cases/11-old-revision-FALCON-1245.pdf) | [13](purchase-orders/1-normal/13-falcon-manifold.pdf) | The drawing is revision B. The PO says revision C. | If you type B in the Revision box, the app stops you and says the PO confirmed C. |
| [12-newer-revision-FALCON-1105.pdf](drawings/3-hard-cases/12-newer-revision-FALCON-1105.pdf) | [40](purchase-orders/5-needs-checking/40-wrong-revision.pdf) | The drawing is revision D, the same as PO file 40. | Goes with PO file 40, which asks for revision D. |
| [13-no-revision-HELIX-1189.pdf](drawings/3-hard-cases/13-no-revision-HELIX-1189.pdf) | [14](purchase-orders/1-normal/14-helix-shaft.pdf), [57](purchase-orders/7-repeat-and-changed/57-same-number-other-customer.pdf) | The REV box is empty. | The app uses the revision confirmed on the PO. |
| [14-two-parts-2-pages-DELTA-1021-and-1231.pdf](drawings/3-hard-cases/14-two-parts-2-pages-DELTA-1021-and-1231.pdf) | [25](purchase-orders/3-several-items/25-delta-2-items.pdf) | One PDF with a page for each part of a 2-item PO. | Watch what happens. The app reads one material per file, so check the second part yourself. |
| [15-wrong-part-upload-for-DELTA-1231.pdf](drawings/3-hard-cases/15-wrong-part-upload-for-DELTA-1231.pdf) | [17](purchase-orders/1-normal/17-delta-enclosure-2.pdf) | The drawing is for DELTA-1161. Upload it to an order for DELTA-1231. | Red warning about the material only (do not press the button). The app does not say that the part number is wrong, so a person must notice. |

</details>
