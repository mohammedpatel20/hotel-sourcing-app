"""Builds the intern handbook PDF (reportlab). pip install reportlab"""
from reportlab.lib.pagesizes import A4
from reportlab.platypus import (SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, PageBreak,
                                KeepTogether, Image)
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib import colors
from reportlab.lib.units import mm
from reportlab.graphics.shapes import Drawing, Rect, String, Line, Circle, Polygon, Ellipse

RED = colors.HexColor("#C0392B"); DARK = colors.HexColor("#1E1E1E"); GREEN = colors.HexColor("#1E7E34")
GREY = colors.HexColor("#555555"); LIGHT = colors.HexColor("#F4F4F4"); BLUE = colors.HexColor("#2457A6")
PINK = colors.HexColor("#FDF2F0"); MINT = colors.HexColor("#EAF6EC")

H1 = ParagraphStyle("h1", fontName="Helvetica-Bold", fontSize=24, leading=29, textColor=RED, spaceAfter=6)
SUB = ParagraphStyle("sub", fontName="Helvetica", fontSize=12, leading=16, textColor=GREY, spaceAfter=12)
H2 = ParagraphStyle("h2", fontName="Helvetica-Bold", fontSize=16, leading=20, textColor=DARK, spaceBefore=6, spaceAfter=8)
H3 = ParagraphStyle("h3", fontName="Helvetica-Bold", fontSize=12.5, leading=16, textColor=RED, spaceBefore=8, spaceAfter=4)
B = ParagraphStyle("b", fontName="Helvetica", fontSize=11, leading=15.5, spaceAfter=5)
SM = ParagraphStyle("sm", fontName="Helvetica", fontSize=10, leading=13.5)
XS = ParagraphStyle("xs", fontName="Helvetica", fontSize=8.5, leading=11, textColor=GREY)
CAP = ParagraphStyle("cap", fontName="Helvetica-Bold", fontSize=9.5, leading=12, alignment=1)
CAPN = ParagraphStyle("capn", fontName="Helvetica", fontSize=8.5, leading=11, alignment=1, textColor=GREY)
P = lambda s, st=SM: Paragraph(s, st)
W = A4[0] - 36 * mm
import os, sys
# Usage: python make_handbook_pdf.py [thumbs_dir] [output.pdf]
# thumbs_dir holds reference cover images named <index>.jpg (optional; placeholders used if missing)
TH = (sys.argv[1] if len(sys.argv) > 1 else "thumbs").rstrip("/") + "/"


def grid(rows, head_bg, widths, zebra=True):
    t = Table(rows, colWidths=widths, repeatRows=1)
    st = [("BACKGROUND", (0, 0), (-1, 0), head_bg), ("VALIGN", (0, 0), (-1, -1), "TOP"),
          ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#CCCCCC")),
          ("LEFTPADDING", (0, 0), (-1, -1), 6), ("RIGHTPADDING", (0, 0), (-1, -1), 6),
          ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5)]
    if zebra:
        for i in range(2, len(rows), 2):
            st.append(("BACKGROUND", (0, i), (-1, i), LIGHT))
    t.setStyle(TableStyle(st))
    return t


def hd(*cols):
    return [P(f"<font color='white'><b>{c}</b></font>") for c in cols]


def callout(text, border=RED, bg=PINK):
    t = Table([[Paragraph(text, B)]], colWidths=[W])
    t.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 1.2, border), ("BACKGROUND", (0, 0), (-1, -1), bg),
                           ("LEFTPADDING", (0, 0), (-1, -1), 9), ("RIGHTPADDING", (0, 0), (-1, -1), 9),
                           ("TOPPADDING", (0, 0), (-1, -1), 7), ("BOTTOMPADDING", (0, 0), (-1, -1), 7)]))
    return t


def link(url):
    short = url.replace("https://www.", "")
    return f"<link href='{url}' color='#2457A6'><u>{short}</u></link>"


# ---------- "Don't" illustrations: little phone screens ----------
PW, PH = 28 * mm, 46 * mm


def phone(draw_fn):
    d = Drawing(PW, PH)
    d.add(Rect(0, 0, PW, PH, rx=7, ry=7, fillColor=colors.HexColor("#222222"), strokeColor=None))
    sx, sy, sw, sh = 2.2 * mm, 2.2 * mm, PW - 4.4 * mm, PH - 4.4 * mm
    draw_fn(d, sx, sy, sw, sh)
    # red cross badge
    cx, cy, r = PW - 6 * mm, PH - 6 * mm, 4.2 * mm
    d.add(Circle(cx, cy, r, fillColor=RED, strokeColor=colors.white, strokeWidth=1.2))
    d.add(Line(cx - 2 * mm, cy - 2 * mm, cx + 2 * mm, cy + 2 * mm, strokeColor=colors.white, strokeWidth=2))
    d.add(Line(cx - 2 * mm, cy + 2 * mm, cx + 2 * mm, cy - 2 * mm, strokeColor=colors.white, strokeWidth=2))
    return d


def scene(d, x, y, w, h, sky="#8EC5F0", ground="#3E8E5A", sea="#2C7DB8", sun=True):
    d.add(Rect(x, y, w, h, fillColor=colors.HexColor(sky), strokeColor=None))
    d.add(Rect(x, y, w, h * 0.42, fillColor=colors.HexColor(sea), strokeColor=None))
    d.add(Polygon([x, y, x + w, y, x + w, y + h * 0.22, x + w * 0.55, y + h * 0.3, x, y + h * 0.2],
                  fillColor=colors.HexColor(ground), strokeColor=None))
    # building
    d.add(Rect(x + w * 0.12, y + h * 0.2, w * 0.28, h * 0.35, fillColor=colors.HexColor("#F1E6D2"), strokeColor=None))
    for i in range(3):
        for j in range(3):
            d.add(Rect(x + w * 0.15 + i * w * 0.08, y + h * 0.25 + j * h * 0.09, w * 0.05, h * 0.05,
                       fillColor=colors.HexColor("#9DB4C8"), strokeColor=None))
    if sun:
        d.add(Circle(x + w * 0.75, y + h * 0.8, w * 0.09, fillColor=colors.HexColor("#FFD54A"), strokeColor=None))


def f_dark(d, x, y, w, h):
    scene(d, x, y, w, h, sky="#0E1424", ground="#10201A", sea="#0B1B2C", sun=False)
    d.add(Rect(x, y, w, h, fillColor=colors.Color(0, 0, 0, alpha=0.55), strokeColor=None))
    d.add(Circle(x + w * 0.75, y + h * 0.8, w * 0.05, fillColor=colors.HexColor("#DDDDDD"), strokeColor=None))


def f_grade(d, x, y, w, h):
    scene(d, x, y, w, h)
    d.add(Rect(x, y, w, h, fillColor=colors.Color(0.85, 0.35, 0.05, alpha=0.55), strokeColor=None))


def f_text(d, x, y, w, h):
    scene(d, x, y, w, h)
    d.add(Rect(x + w * 0.08, y + h * 0.58, w * 0.84, h * 0.17, fillColor=colors.white, strokeColor=None))
    d.add(String(x + w / 2, y + h * 0.68, "BOOK NOW", fontName="Helvetica-Bold", fontSize=9, textAnchor="middle"))
    d.add(String(x + w / 2, y + h * 0.61, "20% OFF", fontName="Helvetica", fontSize=7, textAnchor="middle"))


def f_logo(d, x, y, w, h):
    d.add(Rect(x, y, w, h, fillColor=colors.HexColor("#111111"), strokeColor=None))
    d.add(Circle(x + w / 2, y + h * 0.58, w * 0.18, fillColor=None, strokeColor=colors.HexColor("#D4AF37"), strokeWidth=1.5))
    d.add(String(x + w / 2, y + h * 0.555, "H", fontName="Helvetica-Bold", fontSize=14, fillColor=colors.HexColor("#D4AF37"), textAnchor="middle"))
    d.add(String(x + w / 2, y + h * 0.35, "THE GRAND", fontName="Helvetica-Bold", fontSize=7.5, fillColor=colors.HexColor("#D4AF37"), textAnchor="middle"))
    d.add(String(x + w / 2, y + h * 0.28, "end card", fontName="Helvetica", fontSize=6, fillColor=colors.HexColor("#999999"), textAnchor="middle"))


def f_stack(d, x, y, w, h):
    ph = h / 3
    for i, (sk, sea) in enumerate([("#8EC5F0", "#2C7DB8"), ("#F5C08B", "#C9704A"), ("#BFE3F7", "#3AA5C8")]):
        scene(d, x, y + i * ph, w, ph, sky=sk, sea=sea, sun=False)
        d.add(Line(x, y + i * ph, x + w, y + i * ph, strokeColor=colors.white, strokeWidth=2))


def f_static(d, x, y, w, h):
    scene(d, x, y, w, h)
    d.add(Rect(x + w * 0.3, y + h * 0.04, w * 0.4, h * 0.08, rx=3, ry=3, fillColor=colors.white, strokeColor=None))
    d.add(String(x + w / 2, y + h * 0.065, "1 shot", fontName="Helvetica-Bold", fontSize=6.5, textAnchor="middle"))


def f_face(d, x, y, w, h):
    d.add(Rect(x, y, w, h, fillColor=colors.HexColor("#E7D9C6"), strokeColor=None))
    d.add(Ellipse(x + w / 2, y + h * 0.18, w * 0.38, h * 0.2, fillColor=colors.HexColor("#3A5BA0"), strokeColor=None))
    d.add(Circle(x + w / 2, y + h * 0.52, w * 0.22, fillColor=colors.HexColor("#E0A57E"), strokeColor=None))
    d.add(Circle(x + w * 0.42, y + h * 0.55, 1.6, fillColor=DARK, strokeColor=None))
    d.add(Circle(x + w * 0.58, y + h * 0.55, 1.6, fillColor=DARK, strokeColor=None))
    d.add(Line(x + w * 0.43, y + h * 0.46, x + w * 0.57, y + h * 0.46, strokeColor=DARK, strokeWidth=1.2))


def f_land(d, x, y, w, h):
    d.add(Rect(x, y, w, h, fillColor=colors.black, strokeColor=None))
    scene(d, x, y + h * 0.36, w, h * 0.28)


def f_blur(d, x, y, w, h):
    scene(d, x, y, w, h)
    for k in range(6):
        d.add(Rect(x, y + k * h / 6, w, h / 6, fillColor=colors.Color(1, 1, 1, alpha=0.18 + 0.05 * (k % 2)), strokeColor=None))
    d.add(String(x + w / 2, y + h * 0.48, "360p", fontName="Helvetica-Bold", fontSize=10, fillColor=colors.white, textAnchor="middle"))


def f_ad(d, x, y, w, h):
    d.add(Rect(x, y, w, h, fillColor=colors.HexColor("#F3E3C8"), strokeColor=None))
    d.add(Rect(x + w * 0.38, y + h * 0.2, w * 0.24, h * 0.45, rx=3, ry=3, fillColor=colors.HexColor("#5A8F3C"), strokeColor=None))
    d.add(Rect(x + w * 0.44, y + h * 0.65, w * 0.12, h * 0.08, fillColor=colors.HexColor("#5A8F3C"), strokeColor=None))
    d.add(String(x + w / 2, y + h * 0.82, "Partner brand", fontName="Helvetica-Bold", fontSize=6.5, textAnchor="middle"))


def f_generic(d, x, y, w, h):
    d.add(Rect(x, y, w, h, fillColor=colors.HexColor("#2C9AD1"), strokeColor=None))
    for k in range(5):
        d.add(Line(x, y + h * (0.2 + 0.15 * k), x + w, y + h * (0.25 + 0.15 * k), strokeColor=colors.HexColor("#8FD3F2"), strokeWidth=1.5))
    d.add(String(x + w / 2, y + h * 0.06, "which hotel?", fontName="Helvetica-Bold", fontSize=6.5, fillColor=colors.white, textAnchor="middle"))


def f_party(d, x, y, w, h):
    d.add(Rect(x, y, w, h, fillColor=colors.HexColor("#2A1240"), strokeColor=None))
    for i in range(5):
        cx = x + w * (0.15 + 0.18 * i)
        d.add(Circle(cx, y + h * 0.35, w * 0.07, fillColor=colors.HexColor("#E0A57E"), strokeColor=None))
        d.add(Rect(cx - w * 0.07, y, w * 0.14, h * 0.3, fillColor=colors.HexColor("#6B3FA0"), strokeColor=None))
    for i in range(7):
        d.add(Circle(x + w * (0.1 + 0.13 * i), y + h * (0.7 + 0.08 * (i % 3)), 1.8, fillColor=colors.HexColor("#FFD54A"), strokeColor=None))


def f_swim(d, x, y, w, h):
    d.add(Rect(x, y, w, h, fillColor=colors.HexColor("#4FC3E8"), strokeColor=None))
    d.add(Rect(x, y, w, h * 0.3, fillColor=colors.HexColor("#E9D8B4"), strokeColor=None))
    d.add(Ellipse(x + w / 2, y + h * 0.3, w * 0.3, h * 0.05, fillColor=colors.HexColor("#E0A57E"), strokeColor=None))
    d.add(String(x + w / 2, y + h * 0.55, "swimwear", fontName="Helvetica-Bold", fontSize=7, fillColor=colors.white, textAnchor="middle"))


def f_fade(d, x, y, w, h):
    scene(d, x, y, w, h)
    steps = 8
    for k in range(steps):
        d.add(Rect(x, y + k * h / steps, w, h / steps, fillColor=colors.Color(0, 0, 0, alpha=0.12 * (steps - k) / steps * 6 / 6 + 0.05 * (steps - k)), strokeColor=None))
    d.add(String(x + w / 2, y + h * 0.06, "fade to black", fontName="Helvetica-Bold", fontSize=6.5, fillColor=colors.white, textAnchor="middle"))


def tile(fn, title, note):
    t = Table([[phone(fn)], [Paragraph(title, CAP)], [Paragraph(note, CAPN)]], colWidths=[W / 5 - 2 * mm])
    t.setStyle(TableStyle([("ALIGN", (0, 0), (-1, -1), "CENTER"), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                           ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2)]))
    return t


# ---------- story ----------
s = []

# Page 1: intro
s.append(Paragraph("Hotel Video Sourcing", H1))
s.append(Paragraph("The complete intern handbook: how the work runs, how to use our sourcing portal, what to pick and what to never pick.", SUB))
s.append(Paragraph("What is this job?", H2))
for x in [
    "Our client is building a travel app. For every hotel in the app, they need short, beautiful <b>vertical videos</b> that make people want to stay there.",
    "We find these videos on the <b>hotel's own official Instagram</b>. You will find them, check them, save them in top quality, and send them to us for approval in your sheet.",
    "We check every video. Approved videos go to the client. Rejected videos need a replacement. Your <b>approval rate</b> (approved videos divided by videos you sent) is the number that matters most.",
]:
    s.append(Paragraph(x, B))
s.append(Spacer(1, 4))
s.append(callout("<b>Confidential.</b> Never tell anyone the name of our client, never share the portal, the sheet or any file, and never post this work anywhere. This is part of your internship agreement."))
s.append(Spacer(1, 8))
s.append(Paragraph("Your daily target", H2))
rows = [hd("What", "Number"),
        [P("Videos per hotel"), P("<b>10</b> (split across 6 categories, see page 4)")],
        [P("Hotels per day"), P("<b>10 hotels</b>")],
        [P("Videos per day"), P("<b>100 videos</b>")],
        [P("Time per hotel"), P("About <b>30 to 40 minutes</b> once you are used to it")],
        [P("Approval rate to aim for"), P("<b>70% or more</b>. Quality beats speed. 8 good videos are better than 10 weak ones.")]]
s.append(grid(rows, DARK, [55 * mm, W - 55 * mm]))
s.append(Spacer(1, 8))
s.append(Paragraph("How to learn this (first day)", H2))
learn = ["Read this whole handbook once, slowly.",
         "Open every reference video in Section 4 and watch it on Instagram. Notice what they have in common: bright, real places, no text, no faces.",
         "Read the Don'ts in Section 7 twice. Most rejections come from these.",
         "Do your first <b>2 hotels</b> and send them for review. Wait for our feedback before you do more.",
         "Fix what we point out, then go to full speed."]
rows = [[Paragraph(f"<font size=14 color='#C0392B'><b>{i}</b></font>", SM), P(t, B)] for i, t in enumerate(learn, 1)]
t = Table(rows, colWidths=[10 * mm, W - 10 * mm])
t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2)]))
s.append(t)

# Page 2: workflow
s.append(PageBreak())
s.append(Paragraph("1. The workflow, step by step", H2))
s.append(Paragraph("Do these steps for every hotel, in this order.", B))
steps = [
    ("Pick the next hotel", "Open the sourcing portal (Hotels tab) or your sheet. Take the next hotel marked <b>To do</b>. Write the hotel ID (for example <b>H007</b>) and name in your sheet."),
    ("Verify the hotel", "Open the hotel card. Note the exact name and city. Use the buttons on the card to find the official Instagram. Do the 3 checks in Section 3."),
    ("Check if videos exist", "Open the <b>Reels</b> tab of the official account. Scroll far back (40 to 60 reels). Is there enough good content? If there is <b>no Instagram</b> or <b>no usable video</b>, stop here and report it (Section 6)."),
    ("Choose videos by category", "Fill the 6 categories in priority order: Views first, Amenities last. 10 videos per hotel. See Section 4 and the quota table on page 4."),
    ("Download in best quality", "Save the original file. Check it is vertical 9:16 and at least 720p (1080 x 1920 is best)."),
    ("Trim only if needed", "Cut away only fades, black frames, or the few seconds with text, a logo or a face. Nothing else. See Section 5."),
    ("Upload to Drive", "Put the file in your Drive folder for that hotel. Name it like <b>H007_Views_1.mp4</b>. Set sharing to <b>Anyone with the link can view</b>."),
    ("Add it to your sheet", "One row per video: hotel ID, hotel name, category, Instagram reel link, Drive link, notes. Status stays <b>Pending</b>. See Section 6."),
    ("We review", "We mark each row <b>Approved</b> or <b>Rejected</b> with a reason. We upload approved videos to the portal ourselves."),
    ("Replace rejected videos", "Read the reason, find a better video in the same category, and add it as a new row. Learn from the reason so it does not happen again."),
]
rows = [[Paragraph(f"<font size=15 color='#C0392B'><b>{i}</b></font>", SM), Paragraph(f"<b>{a}</b><br/>{b}", SM)] for i, (a, b) in enumerate(steps, 1)]
t = Table(rows, colWidths=[12 * mm, W - 12 * mm])
t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LINEBELOW", (0, 0), (-1, -1), 0.5, colors.HexColor("#DDDDDD")),
                       ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
s.append(t)

# Page 3: portal
s.append(PageBreak())
s.append(Paragraph("2. Our sourcing portal", H2))
s.append(Paragraph("The portal is the website where all hotels are listed. We will give you the link and a login. Here is what you see.", B))
s.append(Paragraph("The hotel list", H3))
rows = [hd("Part of the page", "What it does"),
        [P("<b>Hotels / Places & activities / City videos</b>"), P("Tabs at the top. <b>Only work on Hotels</b> for now.")],
        [P("<b>All / To do / In progress / Done</b>"), P("Filters. Use <b>To do</b> to see hotels nobody has started.")],
        [P("<b>All countries</b>"), P("Filter the list by country.")],
        [P("<b>Hotel card</b>"), P("Shows the hotel ID (like #H007), name, city, country, stars, status and progress (0/10 = no videos yet).")],
        [P("<b>My uploads / All uploads / Team</b>"), P("Pages for our team. You do not need these.")]]
s.append(grid(rows, DARK, [62 * mm, W - 62 * mm]))
s.append(Paragraph("Buttons on each hotel card", H3))
rows = [hd("Button", "Use it to"),
        [P("<b>Preview button</b> (first button)"), P("See the exact hotel in the client app. That is the property you must match.")],
        [P("<b>Hotel IG</b>"), P("Open the hotel's own Instagram. Your first place to look.")],
        [P("<b>Chain IG</b> (with a warning sign)"), P("The brand's main account (Marriott, Hilton, Accor...). It posts <b>many hotels</b>. Only use a reel if the caption or location tag names <b>this exact hotel</b>.")],
        [P("<b>View on Google Maps</b>"), P("Check the location and compare it with what you see in the video.")],
        [P("<b>Website</b>"), P("The hotel's own website. The Instagram icon at the bottom links to the official account.")],
        [P("<b>#hashtag and search chips</b>"), P("Ready made searches for the hotel's hashtag and name on Instagram.")]]
s.append(grid(rows, DARK, [62 * mm, W - 62 * mm]))
s.append(Spacer(1, 6))
s.append(callout("<b>No Hotel IG button?</b> The hotel may still have an account. Search the hotel name on Instagram and check the hotel website. If you still find nothing, report it (Section 6).", border=BLUE, bg=colors.HexColor("#EEF3FB")))

s.append(Paragraph("The upload area (inside a hotel)", H3))
s.append(Paragraph("When you open a hotel you see <b>\"What does this video show?\"</b> with the 6 categories and how many videos each one needs. "
                   "The rules there are: vertical 9:16, at least 720p, and the Instagram reel link is required. "
                   "You do not upload here. You send videos to <b>your sheet</b> and we upload the approved ones. "
                   "But every video you send must follow these same rules.", B))

# Page 4: verify + quotas
s.append(PageBreak())
s.append(Paragraph("3. Make sure it is the right hotel", H2))
s.append(Paragraph("A video from the <b>wrong hotel</b> is the number one reason videos get rejected. Before you choose any video, all 3 must be true:", B))
rows = [hd("Check", "What must match"),
        [P("<b>1. Account</b>"), P("Posted by the hotel's official Instagram, or tagged by it. Not a travel page, fan page or influencer.")],
        [P("<b>2. Caption, bio or hashtags</b>"), P("The hotel name is actually written there.")],
        [P("<b>3. Location tag</b>"), P("The post location is this hotel or its city. Not another city or another hotel of the same brand.")]]
s.append(grid(rows, GREEN, [55 * mm, W - 55 * mm]))
s.append(Spacer(1, 4))
s.append(Paragraph("Still unsure? Compare with Google Maps and the hotel website. If it could be <b>any hotel</b> (a pool, a bed, a plate), do not use it.", B))

s.append(Paragraph("4. The 6 categories (10 videos per hotel)", H2))
s.append(Paragraph("Fill the categories <b>from top to bottom</b>. Higher categories matter more. Each category has a fixed number of videos.", B))
rows = [hd("Priority", "Category", "Videos", "Search on Instagram"),
        [P("1 (highest)"), P("<b>Views & Vantage Points</b>"), P("<b>3</b>"), P("view, balcony, rooftop, ocean view, sunset")],
        [P("2"), P("<b>Unique Hotel Features & Experiences</b>"), P("<b>2</b>"), P("overwater, cave, floating breakfast, private pool, historic")],
        [P("3"), P("<b>Rooms & Suites</b>"), P("<b>2</b>"), P("suite, room tour, room view, bathroom")],
        [P("4"), P("<b>Food & Beverage</b>"), P("<b>1</b>"), P("restaurant, breakfast, bar, signature dish")],
        [P("5"), P("<b>Property Surroundings & Location</b>"), P("<b>1</b>"), P("beach, arrival, grounds, location")],
        [P("6 (lowest)"), P("<b>Hotel Amenities</b>"), P("<b>1</b>"), P("pool, spa, gym, kids club")],
        [P(""), P("<b>Total</b>"), P("<b>10</b>"), P("Put the hotel name before each word, for example <i>Hotel Glam Milano rooftop</i>")]]
s.append(grid(rows, DARK, [22 * mm, 62 * mm, 16 * mm, W - 100 * mm]))
s.append(Spacer(1, 6))
s.append(callout("<b>Cannot fill a category?</b> Do not force a weak video into it. Send what you have and write in Notes, for example: <i>\"No F&B videos on IG\"</i>. A missing video is better than a rejected one."))

# Category reference pages
cats = [
    ("Views & Vantage Points", "3 videos. Highest priority, fill first.",
     "The hero shot. What makes the hotel's position special: balcony views over the city, room views at sunrise, rooftop terraces, infinity edges facing the ocean, sunset panoramas. These are the \"why stay here\" shots.",
     ["The view is the main subject, not a person or a plate", "Bright daylight or golden hour", "A pool with no view does NOT count here. It goes to Amenities."],
     [("1", "Sunset over the harbour from the hotel", "https://www.instagram.com/p/DciVjCaMJno/"),
      ("5", "City skyline from the rooftop", "https://www.instagram.com/p/DasI4BIFHaq/"),
      ("25", "Eiffel Tower view from the hotel", "https://www.instagram.com/p/DZH6dnhsfNX/")]),
    ("Unique Hotel Features & Experiences", "2 videos.",
     "What no other hotel has: famous architecture, overwater villas, cave rooms, floating breakfast, private plunge pools, historic interiors, signature art. The \"you won't find this anywhere else\" moment.",
     ["Ask yourself: could this be any other hotel? If yes, it is not unique", "Famous lobbies, gardens or pools with a special view count", "Must clearly belong to this hotel"],
     [("10", "The hotel's famous swan lake", "https://www.instagram.com/p/DT9GYKEk-c3/"),
      ("32", "Infinity pool over the coastline", "https://www.instagram.com/p/DPbhwz5iQG2/"),
      ("27", "Historic palace lobby with chandeliers", "https://www.instagram.com/p/DXzKn_Lu-qy/")]),
    ("Rooms & Suites", "2 videos.",
     "The inside of the room: walkthroughs, suite reveals, bathroom details, private terraces. It must feel dreamy and aspirational, not like a real estate listing. One smooth reveal shot is better than a still photo of a bed.",
     ["Smooth camera movement through the room", "A window view inside the room is a big plus", "Rooms alone score lower than views, so never fill this before Views"],
     [("6", "Suite reveal with waterfront view", "https://www.instagram.com/p/DV9GBMSERnN/"),
      ("26", "Classic bedroom, bright and clean", "https://www.instagram.com/p/DTHxIr6ipFP/"),
      ("38", "Ocean view suite, no editing needed", "https://www.instagram.com/p/C4EV8LlvPpM/")]),
    ("Food & Beverage", "1 video.",
     "The hotel's own restaurants, bars or signature dishes: breakfast spreads, cocktails at the signature bar, the chef's dish. It must be clear that it is this hotel or its outlet.",
     ["The hotel setting must be visible (terrace, restaurant, room, view)", "A close up of only a plate is NOT enough", "No brand ads (a bakery or drinks brand promoting itself)"],
     [("3", "Breakfast on the balcony", "https://www.instagram.com/p/DV-qYRiDHJz/"),
      ("7", "In-room breakfast by the window", "https://www.instagram.com/p/DYvC7XbFYJZ/"),
      ("22", "Breakfast on the garden terrace", "https://www.instagram.com/p/DctRZ2cIluP/")]),
    ("Property Surroundings & Location", "1 video.",
     "Where the hotel sits in its world: beachfront arrival, the grounds at golden hour, nearby landmarks, the approach drive. Gives the guest the \"neighbourhood\" feeling.",
     ["Wide shots of the building, grounds or the area around it", "Drone shots are great", "Must still be about this hotel, not a general city video"],
     [("0", "Hotel grounds and city walls from above", "https://www.instagram.com/p/DTSmK8LjDqL/"),
      ("30", "Gardens with the coast behind", "https://www.instagram.com/p/Dc8pfHTgWaZ/")]),
    ("Hotel Amenities", "1 video. Lowest priority, source last.",
     "General facilities: the main pool, spa, fitness centre, kids club. Only add this when categories 1 to 5 are full.",
     ["Pool, spa or gym that clearly belongs to the hotel", "No swimwear close ups", "A pool with a big view goes to Views instead"],
     [("2", "The hotel pool with loungers", "https://www.instagram.com/p/DMprHDKoEus/"),
      ("15", "Pool area with palms", "https://www.instagram.com/p/DblnvhCJDuc/")]),
]
s.append(PageBreak())
s.append(Paragraph("Category references", H2))
s.append(Paragraph("Every reference below is a real video we sent and got approved. The picture is only the first frame: <b>open the link and watch the whole reel</b>.", B))
for n, (name, quota, desc, look, refs) in enumerate(cats, 1):
    block = [Paragraph(f"{n}. {name} <font color='#555555' size=10>({quota})</font>", H3), Paragraph(desc, SM), Spacer(1, 3),
             Paragraph("<b>Look for:</b> " + " &nbsp;|&nbsp; ".join(look), SM), Spacer(1, 4)]
    cells = []
    for img, cap, url in refs:
        c = Table([[Image(TH + img + ".jpg", width=26 * mm, height=26 * mm * 262 / 146) if os.path.exists(TH + img + ".jpg") else Paragraph("(open link)", CAPN)], [Paragraph(f"<b>{cap}</b>", CAPN)], [Paragraph(link(url), CAPN)]],
                  colWidths=[W / 3 - 4 * mm])
        c.setStyle(TableStyle([("ALIGN", (0, 0), (-1, -1), "CENTER"), ("TOPPADDING", (0, 0), (-1, -1), 1), ("BOTTOMPADDING", (0, 0), (-1, -1), 1)]))
        cells.append(c)
    while len(cells) < 3:
        cells.append("")
    rt = Table([cells], colWidths=[W / 3] * 3)
    rt.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("BACKGROUND", (0, 0), (-1, -1), LIGHT)]))
    block.append(rt)
    block.append(Spacer(1, 6))
    s.append(KeepTogether(block))

# Section 5 download/trim
s.append(PageBreak())
s.append(Paragraph("5. Download and light trimming", H2))
s.append(Paragraph("Our rule: <b>keep the video as original as possible</b>. The client wants the hotel's real footage, not our edit.", B))
rows = [hd("Allowed", "Not allowed"),
        [P("Cut a fade in or fade out at the start or end"), P("Adding music, text, stickers, filters or effects")],
        [P("Cut black frames at the start or end"), P("Changing colours, brightness or speed")],
        [P("Cut the few seconds with text, a logo or an end card"), P("Joining clips from different reels (unless we ask)")],
        [P("Cut a short part where a face looks into the camera"), P("Fades or transitions of any kind")],
        [P("Cut a part with split or stacked frames, keep the rest"), P("Cropping a landscape video to make it vertical")],
        [P("Trim a long reel down to its best 30 seconds"), P("Many cuts. If a reel needs 3 or more cuts, skip it")]]
t = Table(rows, colWidths=[W / 2, W / 2])
t.setStyle(TableStyle([("BACKGROUND", (0, 0), (0, 0), GREEN), ("BACKGROUND", (1, 0), (1, 0), RED),
                       ("BACKGROUND", (0, 1), (0, -1), MINT), ("BACKGROUND", (1, 1), (1, -1), PINK),
                       ("VALIGN", (0, 0), (-1, -1), "TOP"), ("GRID", (0, 0), (-1, -1), 0.6, colors.white),
                       ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5)]))
s.append(t)
s.append(Spacer(1, 6))
rows = [hd("File check", "Must be"),
        [P("Shape"), P("Vertical 9:16 (tall like a phone screen)")],
        [P("Quality"), P("At least 720 x 1280. 1080 x 1920 is best. Always download the highest quality")],
        [P("Length"), P("Under 30 seconds")],
        [P("Format"), P("MP4")],
        [P("File name"), P("<b>HotelID_Category_Number.mp4</b>, for example H007_Views_1.mp4, H007_Rooms_2.mp4")]]
s.append(grid(rows, DARK, [35 * mm, W - 35 * mm]))
s.append(Spacer(1, 6))
s.append(callout("<b>If we ask you to join clips</b> (some hotels only have short clips): straight cuts only, no fades. Every clip must be different and must tell a little story, for example arrival, then the view, then the room. Never repeat the same empty space twice, and never use a single shot alone.", border=BLUE, bg=colors.HexColor("#EEF3FB")))

# Section 6 sheet + reporting
s.append(PageBreak())
s.append(Paragraph("6. Your approval sheet", H2))
s.append(Paragraph("Each intern gets their <b>own Google Sheet</b> from us. You only work in your sheet. One row = one video.", B))
rows = [hd("Column", "What you write"),
        [P("Hotel ID"), P("From the portal card, for example H007")],
        [P("Hotel name"), P("Exactly as on the portal")],
        [P("Category"), P("One of the 6 categories")],
        [P("Instagram reel link"), P("The link of the original reel. If you joined clips, every link on its own line")],
        [P("Drive link"), P("Link to your file, shared as <b>Anyone with the link can view</b>")],
        [P("Notes"), P("Anything we should know: what you trimmed, missing categories, doubts")],
        [P("Status"), P("Leave as <b>Pending</b>. We change it to <b>Approved</b> or <b>Rejected</b>")],
        [P("Reason"), P("We fill this when we reject a video. Read it and learn from it")]]
s.append(grid(rows, DARK, [40 * mm, W - 40 * mm]))
s.append(Paragraph("When a hotel has no Instagram or no usable video", H3))
s.append(Paragraph("Do not waste time on it. Add <b>one row</b> for that hotel with Category = <b>NOT FOUND</b> and a short reason in Notes, then message us and move to the next hotel. Reasons we accept:", B))
for r in ["No official Instagram account found (searched IG, website and Google)",
          "Account exists but has no reels, or only photos",
          "Only chain account posts, and none name this hotel",
          "Only reels with faces, text, swimwear or other Don'ts",
          "Fewer than 10 good videos (write how many you found)"]:
    s.append(Paragraph("&bull;&nbsp; " + r, SM))

# Section 7 don'ts
s.append(PageBreak())
s.append(Paragraph("7. Don'ts (read twice)", H2))
s.append(Paragraph("These come from real rejections and real feedback during our trial work. One of these in a video is enough for it to be rejected.", B))
tiles = [
    (f_dark, "Dark or night footage", "Night shots, dim rooms, dark bars. The hotel must be clearly visible."),
    (f_grade, "Heavy colour grading", "Strong filters, orange or teal looks, faded vintage effects."),
    (f_text, "Text on screen", "Titles, offers, prices, captions, subtitles. Cut it or skip it."),
    (f_logo, "Logo at start or end", "Logo intro, brand end card, watermark. Cut those seconds."),
    (f_stack, "Stacked or split frames", "2 or 3 videos in one frame, collages, picture in picture."),
    (f_static, "Static or one shot", "One still shot, a photo slideshow, or a single boring angle."),
    (f_face, "Faces to camera", "Talking heads, selfies, close up faces of guests or staff."),
    (f_swim, "Swimwear", "Bikini or swimwear shots of people, even at the pool."),
    (f_land, "Landscape or black bars", "Sideways videos, or vertical videos with black bars."),
    (f_blur, "Low quality", "Below 720p, blurry, shaky, pixelated or screen recorded."),
    (f_ad, "Brand ads and collabs", "A bakery, drink, car or fashion brand promoting itself."),
    (f_generic, "Could be any hotel", "Pool water close ups, a plain bed, a plate. Nothing shows which hotel."),
    (f_party, "Parties and events", "Weddings, DJ nights, galas, celebrities, crowds."),
    (f_fade, "Fades and transitions", "Cut fade ins and fade outs. Never add your own."),
]
rows = []
for i in range(0, len(tiles), 5):
    row = [tile(*x) for x in tiles[i:i + 5]]
    while len(row) < 5:
        row.append("")
    rows.append(row)
t = Table(rows, colWidths=[W / 5] * 5)
t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("ALIGN", (0, 0), (-1, -1), "CENTER"), ("BOTTOMPADDING", (0, 0), (-1, -1), 8)]))
s.append(t)

s.append(PageBreak())
s.append(Paragraph("More Don'ts", H2))
more = [
    ("Wrong hotel", "A reel from the chain account that shows a different property of the same brand. Always do the 3 checks."),
    ("Fan pages and influencers", "Travel pages, bloggers, guests' videos. Only the hotel's official account (or a reel it tagged or reposted with the hotel named)."),
    ("Only food", "A video that is only food, with no hotel setting, is rejected even in Food & Beverage."),
    ("Only a room", "Room-only videos get low ratings. Use rooms only for the Rooms category, never as a filler."),
    ("Same thing twice", "No two videos of the same pool, same room or same view for one hotel. 10 videos, 10 different moments."),
    ("Repeated empty space", "When joining clips, do not show the same empty spot again at the end. Every clip must add something new."),
    ("Joining clips without asking", "Do not combine reels yourself. Ask us first."),
    ("Adding anything", "No music, text, filters, speed changes, stickers or transitions. We deliver the hotel's footage, not our edit."),
    ("Re-uploads and screen recordings", "Never screen record a reel. Download the original file in the highest quality."),
    ("Sharing mistakes", "Drive link not set to Anyone with the link. Test every link in an incognito window before you send it."),
    ("Wrong file names", "Use HotelID_Category_Number.mp4 every time. Wrong names slow down our review."),
    ("Sending without checking", "Watch every video from start to end before you send it. One bad second can reject the whole video."),
    ("Talking about the work", "No posts, stories, portfolio pieces or messages about this project, the client or the hotels."),
]
rows = [hd("Don't", "Why / what to do instead")] + [[P(f"<b>{a}</b>"), P(b)] for a, b in more]
s.append(grid(rows, RED, [48 * mm, W - 48 * mm]))
s.append(Spacer(1, 8))
s.append(Paragraph("Things that are OK", H3))
ok = ["Guests seen <b>from behind</b>, far away, or only their hands or arms",
      "Staff working in the background, faces not in focus",
      "Golden hour and sunset light (bright and clear, not dark)",
      "Short text you can fully cut away, as long as the rest of the reel is clean"]
for o in ok:
    s.append(Paragraph("&bull;&nbsp; " + o, SM))

# Section 8 checklist
s.append(PageBreak())
s.append(Paragraph("8. Checklist before you mark a hotel done", H2))
chk = ["Right hotel: account, caption and location all match",
       "10 videos, or fewer with a note saying what is missing",
       "Categories in priority order: Views 3, Unique 2, Rooms 2, F&B 1, Surroundings 1, Amenities 1",
       "Every video: vertical, 720p or higher, bright, under 30 seconds",
       "No text, logos, faces, swimwear, stacked frames, ads or dark footage",
       "Only light trims, nothing added",
       "Files named HotelID_Category_Number.mp4",
       "Every Drive link opens in an incognito window",
       "Every row in your sheet is complete and set to Pending"]
rows = [["", Paragraph(c, SM)] for c in chk]
t = Table(rows, colWidths=[7 * mm, W - 7 * mm], rowHeights=[7.5 * mm] * len(chk))
st = [("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (1, 0), (1, -1), 8)]
for i in range(len(chk)):
    st.append(("BOX", (0, i), (0, i), 1, DARK))
t.setStyle(TableStyle(st))
s.append(t)
s.append(Spacer(1, 8))
s.append(callout("<b>When in doubt, skip it.</b> There is almost always a better reel further down the page. And if you are not sure about a rule, ask us before you send.", border=GREEN, bg=MINT))


def foot(c, d):
    c.saveState(); c.setFont("Helvetica", 8.5); c.setFillColor(GREY)
    c.drawString(18 * mm, 10 * mm, "Plug Media | Intern handbook: Hotel Video Sourcing | Confidential")
    c.drawRightString(A4[0] - 18 * mm, 10 * mm, f"Page {d.page}")
    c.restoreState()


OUT = sys.argv[2] if len(sys.argv) > 2 else "Hotel Sourcing Intern Handbook.pdf"
doc = SimpleDocTemplate(OUT, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=15 * mm, bottomMargin=16 * mm,
                        title="Plug Media - Hotel Sourcing Intern Handbook", author="Plug Media")
doc.build(s, onFirstPage=foot, onLaterPages=foot)
print("ok")
