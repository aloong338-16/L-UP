from pathlib import Path

from reportlab.pdfgen.canvas import Canvas


pdf = Canvas(str(Path(__file__).with_name("m14-timing.pdf")), pagesize=(595, 842), invariant=True)
pdf.setTitle("L-UP synthetic clock")
pdf.setFont("Helvetica", 16)
pdf.drawString(60, 750, "SYNTHETIC UNSELECTED FIRST PAGE")
pdf.showPage()
for _ in range(159):
    pdf.showPage()

pdf.setFont("Helvetica-Bold", 22)
pdf.setFillColor("#182e35")
pdf.drawString(48, 748, "SYNTHETIC CLOCK")
pdf.setFont("Helvetica", 13)
pdf.drawString(48, 710, "Sample on the rising edge.")
pdf.setFillColor("#f0f5f4")
pdf.roundRect(48, 400, 499, 250, 4, fill=1, stroke=0)
pdf.setFont("Helvetica-Bold", 15)
pdf.setFillColor("#18393e")
pdf.drawString(75, 510, "CLK")
for x, label in [(210, "A"), (290, "B"), (420, "C")]:
    pdf.drawCentredString(x, 610, label)
    pdf.setStrokeColor("#71838b")
    pdf.setLineWidth(1)
    pdf.setDash(5, 4)
    pdf.line(x, 598, x, 480)
pdf.setStrokeColor("#006760")
pdf.setLineWidth(3)
pdf.setDash()
path = pdf.beginPath()
path.moveTo(139, 495)
for point in [(290, 495), (290, 555), (420, 555), (420, 495), (495, 495)]:
    path.lineTo(*point)
pdf.drawPath(path)
pdf.showPage()
pdf.save()
