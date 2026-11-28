"""
Shared HTML helpers for the guide PDF builders.

`link_toc` was imported from `scripts/recom_guide/build_pdf.py` while both guides
lived in one repository. ClinOmicsScope is its own repository now, so the helper
lives here instead of reaching across into the parent workspace — a guide build
must not depend on a sibling checkout being present.

Printed contents lists are not clickable by default: Chromium only turns an
<a href="#id"> into an internal PDF link when the target id exists. This rewrites
the TOC accordingly.
"""
import re

_TOC_RE = re.compile(r'(<ol class="toc">)(.*?)(</ol>)', re.S)
_TOC_LI_RE = re.compile(r'(<li\b[^>]*>)(.*?)(</li>)', re.S)
_HEADING_RE = re.compile(r'<(h2|h3)([^>]*)>(.*?)</\1>', re.S)


def _plain(fragment: str) -> str:
    """Normalised visible text of an HTML fragment (tags dropped, spaces collapsed)."""
    return re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', '', fragment)).strip()


def link_toc(html: str) -> str:
    """Make the printed contents list clickable: every entry becomes an
    <a href="#id"> that Chromium turns into an internal PDF link, and every
    chapter / part heading gets the matching id.

    Anchors are matched on heading *text* rather than on positional counters, so
    reordering or renaming a chapter can never link silently to the wrong page —
    an unmatched entry is reported and left unlinked instead.
    """
    toc = _TOC_RE.search(html)
    if not toc:
        print('  ! contents list not found — TOC entries left unlinked')
        return html

    # 1) index the body headings by normalised text and give each one a stable id
    heads = []
    for hm in _HEADING_RE.finditer(html):
        tag, attrs, text = hm.group(1), hm.group(2), hm.group(3)
        if 'id=' in attrs:                      # already anchored (e.g. a second pass)
            continue
        heads.append({'tag': tag, 'attrs': attrs, 'text': text, 'plain': _plain(text),
                      'start': hm.start(), 'end': hm.end(), 'id': f'jump{len(heads) + 1}'})
    text_to_id = {}
    for h in heads:
        text_to_id.setdefault(h['plain'], h['id'])

    # rewrite headings from the end so earlier offsets stay valid
    out = html
    for h in reversed(heads):
        replacement = (f'<{h["tag"]}{h["attrs"]} id="{h["id"]}">{h["text"]}</{h["tag"]}>')
        out = out[:h['start']] + replacement + out[h['end']:]

    # 2) wrap every contents entry in a link to its heading
    matched = []
    missed = []

    def wrap_li(match: re.Match) -> str:
        open_tag, inner, close_tag = match.group(1), match.group(2), match.group(3)
        plain = _plain(inner)
        hid = text_to_id.get(plain)
        if not hid:
            missed.append(plain)
            return match.group(0)
        matched.append(plain)
        return f'{open_tag}<a href="#{hid}">{inner}</a>{close_tag}'

    new_inner = _TOC_LI_RE.sub(wrap_li, toc.group(2))
    out = _TOC_RE.sub(lambda m: m.group(1) + new_inner + m.group(3), out, count=1)

    print(f'  toc links: {len(matched)} linked, {len(missed)} unlinked')
    for plain in missed:
        print(f'    ! no heading found for: {plain}')
    return out
