"""Free check (no AI): does an email belong in the factory's inbox?

This is a separate question from "is it a PO?" (app/agents/order/po_filter.py). Junk is hidden, never deleted: the
saved row gets status 'filtered' with a plain reason, and sales can restore it from Factory Mail. Losing a customer's
email is worse than showing an odd one, so a known sender or a running conversation is never hidden, and a doubt is
shown with a note. The rules look for known signs only. They are not an antivirus or a full spam service."""
import re
from dataclasses import dataclass
from email.utils import getaddresses

from app.agents.order.intake import PUBLIC_MAIL_DOMAINS, EmailMetadata, address_of
from app.agents.order.po_filter import AUTOMATED_SENDER, ENQUIRY, PO_WORD, REPLY_SUBJECT, PoCheck, signals

# Shown to people and translated by the app (messages.tsv), so each reason is one fixed sentence.
SPAM = 'Gmail marked this email as spam'
PROGRAM = 'An unknown sender attached a program'
BOUNCE = 'Automatic delivery failure or away message'
EMPTY = 'Empty or test message with no order, question or file'
SCAM = 'Looks like a scam or phishing email'
MARKETING = 'Newsletter or advertising'
AUTOMATED = 'Automated notice, not written by a customer'
REPEATED = 'The same message was sent many times'
# Notes on emails that are shown.
UNSAFE_FILE = 'An unsafe file in this email was blocked. Ask the sender for a plain PDF.'
UNVERIFIED = 'The sender address is not proven. Check by phone before you act on this email.'
SUSPICIOUS = 'Be careful: check the sender before you open links, pay or change bank details.'
SELF_SENT = 'Sent from this mailbox to itself, so no order was made. If it is a PO, choose “This is a PO, read it”.'
NO_DETAILS = 'This email mentions a PO but has no order details. Ask the customer for the PO file.'

URL = re.compile(r'https?://\S{1,2000}|www\.\S{1,500}', re.IGNORECASE)
TEST_WORDS = frozenset('test testing tested tes ujian cuba percubaan sample trial dummy demo ignore abaikan 测试 測試 试试 测试邮件'.split())
# Words that say nothing on their own. Whatever is left is a real message.
EMPTY_WORDS = TEST_WORDS | frozenset(
    'po p o no number purchase order orders new pesanan belian baru 采购订单 订单 訂單 re fw fwd email mail e message msg please pls '
    'this is a an the my our only just for to from of and with see attached attachment file here hi hello hey dear sir madam hai '
    'thanks thank you regards best sent iphone android click view open link document 你好 谢谢 1 01 001 000 111 123 1234 12345 123456 '
    'abc abcd xyz xxx asdf asdfg asdfgh qwerty aaa blah ok'.split())
UNSUBSCRIBE = re.compile(r'\bunsubscribe\b|\bopt[ -]out\b|退订|退訂|berhenti melanggan', re.IGNORECASE)
GROUP_FOOTER = re.compile(r'^You received this message because you are subscribed to ', re.IGNORECASE | re.MULTILINE)
PRESSURE = re.compile(
    r'\b(?:verify|confirm|update|validate) your (?:account|password|identity|mailbox|email|bank|payment)'
    r'|\b(?:password|mailbox|account)\b.{0,40}\b(?:expir\w{1,4}|suspend\w{0,3}|disabled|locked|deactivat\w{1,4}|full)\b'
    r'|\b(?:overdue|unpaid|outstanding) (?:invoice|payment|balance)|\binvoice\b.{0,40}\b(?:overdue|unpaid|past due)\b'
    r'|\bgift cards?\b|\bwire transfer\b|\bbitcoin\b|密码.{0,10}(?:过期|失效)|验证.{0,6}账[户号]|kata laluan.{0,20}tamat|sahkan akaun',
    re.IGNORECASE)
BANK_CHANGE = re.compile(
    r'\b(?:new|changed?|updated?|different|revised) (?:our |the )?(?:bank|banking|beneficiary|payment) (?:account|details?|info\w{0,8})'
    r'|\bbank (?:account|details?) (?:has|have) (?:been )?(?:changed|updated)|(?:更改|变更|新的?).{0,6}(?:银行|收款)账[户号]'
    r'|(?:akaun|butiran) bank (?:baru|baharu|telah)', re.IGNORECASE)
# No customer writes these. One is enough to hide a stranger's email.
CON_TRICK = re.compile(
    r'\b(?:you(?: have|\'ve)?|your email(?: has)?) (?:just )?w[oi]n\b.{0,60}(?:\$|\b(?:usd|eur|gbp|rm|prize|lottery|million|cash)\b)'
    r'|\bclaim (?:your|the) (?:prize|winnings|inheritance|reward)\b|\b(?:next of kin|unclaimed (?:funds?|inheritance)|late client)\b'
    r'|\b(?:buy|purchase|get|need)\b.{0,40}\bgift cards?\b|\bgift cards?\b.{0,80}\bcodes?\b'
    r'|\b\d{2,4}% (?:daily|weekly|monthly|guaranteed) (?:returns?|profits?)\b|\bguaranteed (?:returns?|profits?)\b'
    r'|恭喜.{0,10}中奖|\banda (?:telah )?(?:me)?menang\w{0,3}\b.{0,40}\b(?:hadiah|rm)\b', re.IGNORECASE)
# Two different topics of cold selling, or one with an unsubscribe line, is advertising.
SELLING = re.compile(
    r'\bseo\b|\bbacklinks?\b|\bguest posts?\b|\bweb ?site (?:design|traffic|ranking)|\bfirst page of google\b|\bemail lists?\b'
    r'|\bleads? generation\b|\bdigital marketing\b|\bmobile app development\b|\b(?:business|personal|quick) loans?\b|\bcrypto\w{0,8}\b'
    r'|\bcasino\b|\blottery\b|\bviagra\b|\binvestment opportunity\b|\blimited[ -]time offer\b|\b\d{1,2}% off\b|\bbuy now\b|\bshop now\b'
    r'|\bfree trial\b|\bbook a demo\b|\bwebinar\b|代开发票|贷款|网站推广|博彩|\bpinjaman\b|\bjudi\b|\btawaran hebat\b', re.IGNORECASE)


@dataclass(frozen=True)
class Screened:
    hidden: str | None  # why it stays out of the inbox, or None to show it
    notes: tuple[str, ...] = ()  # warnings for the people who read it


def domain_of(address: str) -> str:
    return address.rpartition('@')[2]


def near(first: str, second: str) -> bool:
    """Different names that look alike: one letter changed, added or swapped, or 0 for o, 1 for l, rn for m."""
    if first == second:
        return False
    plain = [name.replace('0', 'o').replace('1', 'l').replace('rn', 'm').replace('-', '') for name in (first, second)]
    if plain[0] == plain[1]:
        return True
    start = 0
    while start < min(len(first), len(second)) and first[start] == second[start]:
        start += 1
    left, right = first[start:], second[start:]
    while left and right and left[-1] == right[-1]:
        left, right = left[:-1], right[:-1]
    return max(len(left), len(right)) <= 1 or len(left) == 2 and left == right[::-1]


def copies_a_contact(email: EmailMetadata, contacts: list[tuple[str, str]]) -> bool:
    """The name or the domain imitates a customer or supplier we know, from an address that is not theirs."""
    address = address_of(email.sender)
    domain, shown = domain_of(address), email.sender.rpartition('<')[0].casefold()
    typed = re.search(r'@([\w.-]{3,100})', shown)
    if typed and typed[1] != domain:
        return True
    for name, contact in contacts:
        real = domain_of(contact.strip().lower())
        if real == domain or domain.endswith('.' + real):
            continue
        if real not in PUBLIC_MAIL_DOMAINS and len(real) > 6 and near(domain, real):
            return True
        if len(name) > 4 and name.casefold() in shown:
            return True
    return False


def scam_points(email: EmailMetadata, check: PoCheck, contacts: list[tuple[str, str]]) -> int:
    address, headers = address_of(email.sender), email.headers
    pressure, bank = bool(PRESSURE.search(check.words)), bool(BANK_CHANGE.search(check.words))
    link = email.has_link or bool(URL.search(check.words))
    reply_domain = domain_of(address_of(headers.get('reply-to', '')))
    diverted = bool(reply_domain) and reply_domain != domain_of(address) and all(
        reply_domain != domain_of(contact.strip().lower()) for _, contact in contacts)
    points = 2 * (not email.verified) + 2 * copies_a_contact(email, contacts) + 2 * (pressure or bank)
    points += 2 * ('web page file' in email.dangers) + (pressure and link) + diverted
    points += 3 * bool(CON_TRICK.search(check.words))
    # Only a link and nothing else to read.
    return points + 3 * (link and not check.unread and is_empty(URL.sub(' ', check.words)))


def is_empty(words: str) -> bool:
    found = re.findall(r'[^\W_]+', words[:5000].casefold())
    left = [word for word in found if word not in EMPTY_WORDS]
    return not left or len(left) == 1 and (left[0].isascii() and any(char.isdigit() for char in left[0])) and any(
        word in TEST_WORDS for word in found)


def screen(email: EmailMetadata, check: PoCheck, *, skipped: list[str] = (), labels: list[str] = (),
           contacts: list[tuple[str, str]] = (), known: bool = False, in_thread: bool = False,
           repeated: bool = False) -> Screened:
    """`known`: the address is a customer's or supplier's. `in_thread`: it answers a conversation shown in the inbox."""
    trusted = in_thread or known and email.verified
    points = scam_points(email, check, contacts)
    notes = []
    if email.dangers:
        notes.append(UNSAFE_FILE)
    if known and not email.verified:
        notes.append(UNVERIFIED)
    elif points >= (3 if trusted else 2):
        notes.append(SUSPICIOUS)
    if not check.files and (PO_WORD.search(check.words) or 'po' in signals(check.words)) and not REPLY_SUBJECT.match(email.subject):
        notes.append(NO_DETAILS)
    return Screened(None if trusted else junk_reason(
        email, check, skipped, set(labels), 0 if known else points, repeated), tuple(notes))


def own_group(headers: dict[str, str]) -> bool:
    """Our address is a Google Group: every email to it carries mailing-list headers, named after that address."""
    name = re.search(r'<([^<>\s]+)>\s*$', headers.get('list-id', ''))
    receivers = getaddresses([headers.get('to', ''), headers.get('cc', '')])
    return bool(name) and any(name[1].casefold() == address.replace('@', '.').casefold() for _, address in receivers if address)


def junk_reason(email, check, skipped, labels, points, repeated) -> str | None:
    headers = email.headers
    # Real customers do send forms with macros or scripts, so for those only the file is refused.
    if 'program or script' in email.dangers:
        return PROGRAM
    if labels & {'SPAM', 'TRASH'}:
        return SPAM
    if points >= 3:
        return SCAM
    if check.files:
        return None  # a genuine-looking PO from a new customer, even from an ERP's no-reply address
    automatic = headers.get('auto-submitted', 'no').split(';')[0].strip().lower() or 'no'
    if ('multipart/report' in headers.get('content-type', '').lower() or automatic == 'auto-replied'
            or address_of(email.sender).startswith(('mailer-daemon@', 'postmaster@'))):
        return BOUNCE
    if not check.unread and not skipped and is_empty(check.words):
        return EMPTY
    selling = {match.lower() for match in SELLING.findall(check.words)}
    enquiry = ENQUIRY.search(check.words)
    precedence = headers.get('precedence', '').strip().lower()
    bulk = not own_group(headers) and (
        headers.get('list-unsubscribe') or headers.get('list-id') or precedence in ('bulk', 'list', 'junk'))
    # A buyer may write through a mailing list. A newsletter that only invites enquiries sells or offers to unsubscribe.
    if bulk and enquiry and not selling and precedence not in ('bulk', 'junk') and not UNSUBSCRIBE.search(
            GROUP_FOOTER.split(check.words)[0]):
        bulk = False
    if bulk or len(selling) > 1 or selling and UNSUBSCRIBE.search(check.words):
        return MARKETING
    if labels & {'CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL'} and not enquiry:
        return MARKETING
    # A contact form on our own website also writes from a no-reply address, so an enquiry is kept.
    if (AUTOMATED_SENDER.match(address_of(email.sender)) or automatic != 'no') and not enquiry:
        return AUTOMATED
    return REPEATED if repeated else None
