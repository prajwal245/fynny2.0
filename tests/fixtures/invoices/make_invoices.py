"""Makes the invoice test files: the demo pack's six purchase invoices as text PDFs (two layouts), one scanned (image only) and one photographed copy,
and three broken ones (wrong total, bad GSTIN, IGST inside one state). Synthetic: invented names and numbers only. Run: python3 make_invoices.py"""
import os, random
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas
from PIL import Image, ImageDraw, ImageFont, ImageFilter

OUT = os.path.dirname(os.path.abspath(__file__))
BUYER = ("Demo Client Industries Private Limited", "37ABCDE1234F1ZZ")
INV = [  # name, gstin, no, date, taxable, total, tax each (cgst = sgst)
    ("Sunon Modular India Private Limited", "37SUNON1234M1ZS", "SM/2026/041", "03/09/2026", 800000, 72000),
    ("Gopi Machinery", "37GOPIM1234K1ZV", "GM-118", "14/09/2026", 125000, 11250),
    ("Lakshmi Suppliers", "37LAKSH1234S1ZT", "LS/0907", "19/09/2026", 64250, 5782.5),
    ("Vasudeva Builders", "37VASUD1234B1ZA", "VB-77", "18/09/2026", 86100, 7749),
    ("Kaveri Packers", "37KAVER1234P1Z8", "KP/09/12", "20/09/2026", 42000, 3780),
    ("Ravi Agencies", "37RAVIA1234G1ZS", "RA-5521", "23/09/2026", 91000, 8190),
]
f = lambda n: f"{n:,.2f}"

def lines_a(name, gstin, no, date, taxable, half, total=None, igst=False):
    t = total if total is not None else taxable + 2 * half
    L = [name, f"GSTIN: {gstin}", "TAX INVOICE", f"Invoice No: {no}", f"Invoice Date: {date}", "Place of Supply: 37",
         "Bill To:", BUYER[0], f"GSTIN: {BUYER[1]}", "HSN: 8479", f"Taxable Value: Rs. {f(taxable)}"]
    if igst: L.append(f"IGST @ 18%: Rs. {f(2 * half)}")
    else: L += [f"CGST @ 9%: Rs. {f(half)}", f"SGST @ 9%: Rs. {f(half)}"]
    L.append(f"Grand Total: Rs. {f(t)}")
    return L

def lines_b(name, gstin, no, date, taxable, half):
    return [name.upper(), "Tax Invoice", f"Invoice Number : {no}", f"Date : {date}", f"Supplier GSTIN : {gstin}", "Place of Supply : Andhra Pradesh (37)",
            "Buyer", BUYER[0], f"Buyer GSTIN : {BUYER[1]}", f"Total Taxable Amount {f(taxable)}", f"CGST 9% {f(half)}", f"SGST 9% {f(half)}", f"Total Invoice Value {f(taxable + 2 * half)}"]

def pdf(path, lines):
    c = canvas.Canvas(path, pagesize=A4); y = 800
    for l in lines:
        c.setFont("Helvetica-Bold" if l == lines[0] else "Helvetica", 12 if l != lines[0] else 15); c.drawString(50, y, l); y -= 24
    c.save()

def image(lines, path, noise=0, rot=0, size=(1000, 900), fmt="JPEG"):
    im = Image.new("RGB", size, "white"); d = ImageDraw.Draw(im)
    try: fnt = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 26)
    except Exception: fnt = ImageFont.load_default()
    y = 40
    for l in lines: d.text((50, y), l, fill="black", font=fnt); y += 48
    if rot: im = im.rotate(rot, expand=True, fillcolor="white")
    if noise:
        random.seed(7); px = im.load()
        for _ in range(size[0] * size[1] // 25): px[random.randrange(im.width), random.randrange(im.height)] = (random.randrange(110, 255),) * 3
        im = im.filter(ImageFilter.GaussianBlur(1.2))
    im.save(path, fmt)

for i, (n, g, no, d, tx, half) in enumerate(INV):
    pdf(f"{OUT}/inv{i + 1}_{'a' if i % 2 == 0 else 'b'}.pdf", lines_a(n, g, no, d, tx, half) if i % 2 == 0 else lines_b(n, g, no, d, tx, half))
n, g, no, d, tx, half = INV[0]
image(lines_a(n, g, no, d, tx, half), f"{OUT}/scan1.png", fmt="PNG")
Image.open(f"{OUT}/scan1.png").convert("RGB").save(f"{OUT}/scan1_imageonly.pdf")
image(lines_a(n, g, no, d, tx, half), f"{OUT}/photo1.jpg", noise=1, rot=2)
n, g, no, d, tx, half = INV[1]
pdf(f"{OUT}/bad_total.pdf", lines_a(n, g, no, d, tx, half, total=tx + 2 * half + 5000))
pdf(f"{OUT}/bad_gstin.pdf", lines_a(n, "37GOPIM1234K1ZX", no, d, tx, half))
pdf(f"{OUT}/igst_in_state.pdf", lines_a(n, g, no, d, tx, half, igst=True))
print("ok")
