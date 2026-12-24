"""The order confirmation PDF that goes out with the email that accepts a customer's order.

It is made from the saved order each time it is needed. No AI calls.
"""

import asyncio
import io
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import ROUND_HALF_UP, Decimal
from html import escape
from zoneinfo import ZoneInfo

from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from sqlalchemy import select

from app.core.config import settings
from app.models import AppSetting, Customer, Order, OrderLine, Part, PlanOption

COMPANY_KEYS = ("company_name", "company_address", "company_phone", "company_email", "payment_terms")

BLUE, GREY, LINE = colors.HexColor("#1d4ed8"), colors.HexColor("#5b6472"), colors.HexColor("#d5dae3")
WIDTH = A4[0] - 40 * mm
CHINESE_FONT = "STSong-Light"  # built into PDF viewers, so no font file is needed
BODY = ParagraphStyle("body", fontName="Helvetica", fontSize=9.5, leading=13.5)
SMALL = ParagraphStyle("small", parent=BODY, fontSize=8.5, leading=12, textColor=GREY)
RIGHT = ParagraphStyle("right", parent=BODY, alignment=TA_RIGHT)
TITLE = ParagraphStyle("title", parent=BODY, fontName="Helvetica-Bold", fontSize=19, leading=23,
                       alignment=TA_RIGHT, textColor=BLUE)
COMPANY = ParagraphStyle("company", parent=BODY, fontName="Helvetica-Bold", fontSize=14, leading=19)


@dataclass
class ConfirmedLine:
    number: int
    part_number: str
    revision: str
    description: str
    quantity: Decimal
    unit_price: Decimal | None


@dataclass
class Confirmation:
    company: dict[str, str]
    order_number: str
    po_number: str
    customer_name: str
    customer_address: str
    delivery_address: str
    confirmed_on: date
    delivery: list[str]
    currency: str
    lines: list[ConfirmedLine]


async def company_details(session) -> dict[str, str]:
    rows = await session.scalars(select(AppSetting).where(AppSetting.key.in_(COMPANY_KEYS)))
    return dict.fromkeys(COMPANY_KEYS, "") | {row.key: row.value for row in rows}


def file_name(order: Order) -> str:
    return f"Order confirmation {order.order_number}.pdf"


async def confirmation_state(session, message) -> str | None:
    """"ready", "needs_company" (no company name saved yet), or None: this reply does not confirm the order."""
    if message.confirmed_date is None:
        return None
    return "ready" if (await company_details(session))["company_name"] else "needs_company"


async def confirmation_pdf(session, order, message) -> bytes | None:
    """The PDF for this reply, or None when the reply goes out without one."""
    if await confirmation_state(session, message) != "ready":
        return None
    customer = await session.get(Customer, order.customer_id) if order.customer_id else None
    rows = (await session.execute(
        select(OrderLine, Part).outerjoin(Part, OrderLine.part_id == Part.id)
        .where(OrderLine.order_id == order.id).order_by(OrderLine.line_number)
    )).all()
    lines = [
        ConfirmedLine(
            number=line.line_number,
            part_number=(part.part_number if part else line.part_number_text) or "",
            revision=(part.revision if part else line.revision_text) or "",
            description=(part.description if part else "") or "",
            quantity=line.quantity,
            unit_price=line.unit_price,
        )
        for line, part in rows
    ]
    option = await session.get(PlanOption, message.plan_option_id) if message.plan_option_id else None
    delivery = [f"{message.confirmed_date:%d %B %Y}"]
    if option and option.option_type == "split" and option.split_quantity_first and option.split_finish_date_first:
        first = Decimal(option.split_quantity_first)
        rest = sum((line.quantity for line in lines), Decimal(0)) - first
        delivery = [f"{number(first)} pcs by {option.split_finish_date_first:%d %B %Y}",
                    f"{number(rest)} pcs by {message.confirmed_date:%d %B %Y}"]
    confirmation = Confirmation(
        company=await company_details(session),
        order_number=order.order_number,
        po_number=order.po_number or "",
        customer_name=customer.name if customer else "",
        customer_address=(customer.address if customer else "") or "",
        delivery_address=order.delivery_address or "",
        confirmed_on=datetime.now(UTC).astimezone(ZoneInfo(settings.app_timezone)).date(),
        delivery=delivery,
        currency=settings.currency,
        lines=lines,
    )
    return await asyncio.to_thread(draw, confirmation)


def number(value: Decimal) -> str:
    return f"{value.normalize():,f}"


def styled(text: str, style: ParagraphStyle, bold: bool = False) -> Paragraph:
    """Text from the order, as plain text: a "<" in a name is not markup. Chinese gets a font that has it."""
    safe = escape(text).replace("\n", "<br/>")
    try:
        text.encode("cp1252")
    except UnicodeEncodeError:
        if CHINESE_FONT not in pdfmetrics.getRegisteredFontNames():
            pdfmetrics.registerFont(UnicodeCIDFont(CHINESE_FONT))
        return Paragraph(safe, ParagraphStyle(style.name + "-chinese", parent=style, fontName=CHINESE_FONT, wordWrap="CJK"))
    return Paragraph(f"<b>{safe}</b>" if bold else safe, style)


def details(rows: list[tuple[str, str, bool]], label_width: float, width: float) -> Table:
    shown = [[styled(label, SMALL), styled(value, BODY, bold)] for label, value, bold in rows if value]
    return Table(shown or [["", ""]], colWidths=[label_width, width - label_width], style=PLAIN)


PLAIN = TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                    ("VALIGN", (0, 0), (-1, -1), "TOP")])


def items_table(confirmation: Confirmation) -> Table:
    def heading(text, style=BODY):
        return Paragraph(f'<font color="white"><b>{escape(text)}</b></font>', style)

    currency = confirmation.currency
    table = [[heading("#"), heading("Part number"), heading("Rev"), heading("Description"), heading("Quantity", RIGHT),
              heading(f"Unit price ({currency})", RIGHT), heading(f"Amount ({currency})", RIGHT)]]
    total = Decimal(0)
    for line in confirmation.lines:
        price = amount = "-"
        if line.unit_price is not None:
            value = (line.unit_price * line.quantity).quantize(Decimal("0.01"), ROUND_HALF_UP)
            total += value
            price, amount = f"{line.unit_price:,.2f}", f"{value:,.2f}"
        table.append([styled(str(line.number), BODY), styled(line.part_number, BODY), styled(line.revision, BODY),
                      styled(line.description, BODY), styled(number(line.quantity), RIGHT), styled(price, RIGHT),
                      styled(amount, RIGHT)])
    style = [("BACKGROUND", (0, 0), (-1, 0), BLUE), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
             ("LINEBELOW", (0, 1), (-1, -1), 0.6, LINE), ("TOPPADDING", (0, 0), (-1, -1), 6),
             ("BOTTOMPADDING", (0, 0), (-1, -1), 6), ("LEFTPADDING", (0, 0), (-1, -1), 5),
             ("RIGHTPADDING", (0, 0), (-1, -1), 5)]
    # A total that leaves out a line without a price would be wrong, so then there is none.
    if confirmation.lines and all(line.unit_price is not None for line in confirmation.lines):
        table.append(["", "", "", "", styled("Total", RIGHT, bold=True), "",
                      styled(f"{currency} {total:,.2f}", RIGHT, bold=True)])
        style.append(("LINEBELOW", (0, -1), (-1, -1), 1, BLUE))
    widths = [8 * mm, 32 * mm, 12 * mm, WIDTH - 133 * mm, 20 * mm, 28 * mm, 33 * mm]
    return Table(table, colWidths=widths, repeatRows=1, style=TableStyle(style))


def draw(confirmation: Confirmation) -> bytes:
    company = confirmation.company
    contact = " | ".join(filter(None, (company["company_phone"], company["company_email"])))
    # Text outside the tables starts at the same left edge as the tables.
    text, small = (ParagraphStyle(f"{style.name}-text", parent=style, leftIndent=-6) for style in (BODY, SMALL))
    seller = [styled(company["company_name"], COMPANY)]
    seller += [styled(line, SMALL) for line in (company["company_address"], contact) if line]
    header = Table([[seller, Paragraph("Order confirmation", TITLE)]], colWidths=[WIDTH * 0.55, WIDTH * 0.45],
                   style=TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                                     ("VALIGN", (0, 0), (-1, -1), "TOP"), ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
                                     ("LINEBELOW", (0, 0), (-1, -1), 1.5, BLUE)]))
    customer = details([("Customer", confirmation.customer_name, True), ("Address", confirmation.customer_address, False),
                        ("Deliver to", confirmation.delivery_address, False)], 20 * mm, WIDTH * 0.53)
    references = details([("Your PO number", confirmation.po_number, True), ("Our order number", confirmation.order_number, False),
                          ("Confirmation date", f"{confirmation.confirmed_on:%d %B %Y}", False)], 31 * mm, WIDTH * 0.47)
    parties = Table([[customer, references]], colWidths=[WIDTH * 0.53, WIDTH * 0.47],
                    style=TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                                      ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    terms = details([("Delivery", "\n".join(confirmation.delivery), True),
                     ("Payment terms", company["payment_terms"], False)], 31 * mm, WIDTH)
    check = Table([[Paragraph("<b>Please check this confirmation.</b> If anything is wrong, reply to our email within "
                              "2 working days.", BODY)]], colWidths=[WIDTH],
                  style=TableStyle([("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#eaf0fe")),
                                    ("LEFTPADDING", (0, 0), (-1, -1), 10), ("TOPPADDING", (0, 0), (-1, -1), 9),
                                    ("BOTTOMPADDING", (0, 0), (-1, -1), 9)]))

    def footer(page, document):
        page.setFont("Helvetica", 8)
        page.setFillColor(GREY)
        page.drawString(20 * mm, 13 * mm, f"Order confirmation {confirmation.order_number}")
        page.drawRightString(A4[0] - 20 * mm, 13 * mm, f"Page {document.page}")

    output = io.BytesIO()
    SimpleDocTemplate(output, pagesize=A4, leftMargin=20 * mm, rightMargin=20 * mm, topMargin=18 * mm,
                      bottomMargin=22 * mm, title=f"Order confirmation {confirmation.order_number}",
                      author=company["company_name"]).build([
        header, Spacer(1, 8 * mm), parties, Spacer(1, 8 * mm),
        Paragraph("Thank you for your purchase order. We confirm the items below.", text), Spacer(1, 4 * mm),
        items_table(confirmation), Spacer(1, 7 * mm), terms, Spacer(1, 7 * mm), check, Spacer(1, 5 * mm),
        Paragraph("This document was made by computer and needs no signature. It is not an invoice or a receipt.", small),
    ], onFirstPage=footer, onLaterPages=footer)
    return output.getvalue()
