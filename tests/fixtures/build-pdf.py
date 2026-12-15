from pathlib import Path

from PIL import Image, ImageDraw
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen import canvas
from reportlab.lib.utils import ImageReader


HERE = Path(__file__).resolve().parent


def make(name, **options):
    pdf = canvas.Canvas(str(HERE / f"{name}.pdf"), pagesize=(595, 842), invariant=True, **options)
    pdf.setTitle("L-UP synthetic PDF fixture")
    return pdf


def scan_page(pdf):
    image = Image.new("RGB", (500, 280), "#f4f7f6")
    drawing = ImageDraw.Draw(image)
    drawing.rectangle((16, 16, 483, 263), outline="#235b56", width=3)
    drawing.text((36, 46), "SYNTHETIC SCAN", fill="#173633", font_size=32)
    drawing.text((36, 112), "This text is pixels only.", fill="#173633", font_size=20)
    for col in range(4):
        x = 36 + 64 * col
        drawing.rectangle((x, 174, x + 60, 222), fill="#64b6a8" if col < 2 else "white", outline="#235b56")
    pdf.drawImage(ImageReader(image), 47, 470)
    pdf.showPage()


pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
pdf = make("m07-text")
pdf.setFont("Helvetica-Bold", 22)
pdf.drawString(48, 768, "Synthetic fractions handout")
pdf.setFont("Helvetica", 15)
pdf.drawString(48, 724, "UNSELECTED-PAGE-ONE")
pdf.drawString(48, 695, "This page is not needed for the selected lesson.")
pdf.showPage()
pdf.setFont("STSong-Light", 19)
pdf.drawString(48, 768, "分数与等份")
pdf.setFont("STSong-Light", 15)
pdf.drawString(48, 723, "把纸带平均分成四份，取两份就是整条纸带的四分之二。")
pdf.drawString(48, 694, "分母表示总份数，分子表示取出的份数。")
pdf.setFont("Helvetica", 14)
pdf.drawString(48, 655, "SELECTED-SOURCE-TWO")
pdf.showPage()
scan_page(pdf)
pdf.setFont("Helvetica", 12)
for index in range(53):
    pdf.drawString(48, 775 - index * 13, f"{index + 1:02d}. Extra material for testing the preview character limit.")
pdf.showPage()
pdf.save()

pdf = make("m07-image-only")
scan_page(pdf)
pdf.save()

pdf = make("m07-locked", encrypt="fixture-password")
pdf.drawString(48, 768, "Locked synthetic PDF")
pdf.showPage()
pdf.save()
