"""Regenerates the seven intake test files (all fictional: "Sunrise Traders Private Limited"). Run: python3 tests/fixtures/intake/make_intake_fixtures.py
 blurry.png        a statement page photographed out of focus
 lowres.jpg        a statement page as a tiny thumbnail
 cutpage.pdf       "Page 1 of 3" and "Page 3 of 3": page 2 is missing
 locked.pdf        a password-protected statement
 empty.pdf         one blank page
 (wrong month, wrong client and wrong type reuse demo/sample-pack files)
"""
import os
from PIL import Image, ImageDraw, ImageFilter, ImageFont
from reportlab.lib.pagesizes import A4
from reportlab.lib.pdfencrypt import StandardEncryption
from reportlab.pdfgen import canvas

HERE = os.path.dirname(os.path.abspath(__file__))
LINES = [
    "HDFC BANK LIMITED  SUNRISE TRADERS PRIVATE LIMITED",
    "Account No : 50200012345678   Statement of account From : 01/10/2026 To : 31/10/2026",
    "Date      Narration                         Withdrawal      Deposit        Balance",
    "01/10/26  NEFT CR-SHARMA STEELS-INV 2201                     3,50,000.00    16,00,000.00",
    "02/10/26  UPI-RAVI TRADERS-PAYMENT                              48,500.00    16,48,500.00",
    "03/10/26  NEFT DR-SUNON MODULAR INDIA        8,00,029.21                     8,48,470.79",
    "05/10/26  ECS-AXIS LOAN 8801 EMI                42,500.00                     8,05,970.79",
]

def page_image(size):
    img = Image.new("RGB", size, "white")
    d = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", max(10, size[0] // 70))
    except Exception:
        font = ImageFont.load_default()
    y = size[1] // 20
    for line in LINES:
        d.text((size[0] // 20, y), line, fill="black", font=font)
        y += size[1] // 22
    return img

page_image((1240, 1754)).filter(ImageFilter.GaussianBlur(7)).save(os.path.join(HERE, "blurry.png"))
page_image((1240, 1754)).resize((420, 594)).save(os.path.join(HERE, "lowres.jpg"), quality=40)

def pdf(name, pages, encrypt=None, text=True):
    c = canvas.Canvas(os.path.join(HERE, name), pagesize=A4, encrypt=encrypt)
    for i, body in enumerate(pages):
        if text:
            y = 800
            for line in body:
                c.drawString(40, y, line); y -= 16
        c.showPage()
    c.save()

cut = [LINES + ["Page 1 of 3"], LINES[:2] + ["07/10/26  UPI-ASHA TRADERS-PAYMENT   50,000.00   9,00,000.00", "Page 3 of 3"]]
pdf("cutpage.pdf", cut)
pdf("locked.pdf", [LINES + ["Page 1 of 1"]], encrypt=StandardEncryption("fyn-test-open", ownerPassword="fyn-test-owner", canPrint=1))
pdf("empty.pdf", [[]], text=False)
print("written")
