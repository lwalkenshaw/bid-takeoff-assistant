"""
Generates the two synthetic sample bid documents used by the demo and the evals.

  samples/spec-07-41-13-roof-panels.pdf   clean vector PDF (text layer present)
  samples/scan-07-42-13-wall-panels.pdf   deliberately bad scan (image only, skewed, noisy)

The project, owner and quantities are fictional. The committed PDFs are the source
of truth for the recorded LLM fixtures (fixtures are keyed by PDF hash), so only
re-run this if you also re-record the fixtures.

Usage: python3 scripts/make-samples.py
"""
import io
import os
import random

import img2pdf
from PIL import Image, ImageFilter
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import (PageBreak, Paragraph, SimpleDocTemplate, Spacer,
                                Table, TableStyle)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "samples")
styles = getSampleStyleSheet()
H = styles["Heading2"]
B = styles["BodyText"]


def schedule_table(rows):
    header = ["Item", "Section", "Description", "Material", "Gauge", "Finish", "Qty", "Unit"]
    t = Table([header] + rows, colWidths=[0.45, 0.7, 2.1, 1.1, 0.5, 1.15, 0.6, 0.4], hAlign="LEFT")
    t._argW = [w * inch for w in t._argW]
    t.setStyle(TableStyle([
        ("FONT", (0, 0), (-1, -1), "Helvetica", 8),
        ("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 8),
        ("GRID", (0, 0), (-1, -1), 0.4, colors.black),
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#dddddd")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    return t


def build_pdf(path, story):
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=letter, leftMargin=0.7 * inch, rightMargin=0.7 * inch,
                            title="Bid specification", author="Sample", invariant=1)
    doc.build(story)
    with open(path, "wb") as f:
        f.write(buf.getvalue())
    return buf.getvalue()


def roof_spec():
    s = []
    s.append(Paragraph("NORTHBROOK ELEMENTARY SCHOOL ADDITION", styles["Title"]))
    s.append(Paragraph("Bid Package 07: Thermal and Moisture Protection", B))
    s.append(Spacer(1, 12))
    s.append(Paragraph("SECTION 07 41 13 - METAL ROOF PANELS", H))
    s.append(Paragraph("PART 1 - GENERAL", B))
    s.append(Paragraph(
        "1.1 SUMMARY. This Section includes factory-formed standing seam metal roof panels, "
        "ridge caps, eave trim and related accessories for the classroom wing roof.", B))
    s.append(Paragraph(
        "1.2 RELATED SECTIONS. Section 07 62 00 Sheet Metal Flashing and Trim. Section 07 72 53 "
        "Snow Guards. Section 06 10 00 Rough Carpentry.", B))
    s.append(Paragraph(
        "1.3 SUBMITTALS. Submit shop drawings showing panel layout, seam details and fastening "
        "patterns. Submit 12 in. long finish samples of each color.", B))
    s.append(Paragraph(
        "1.4 WARRANTY. Manufacturer's 20 year finish warranty and installer's 2 year "
        "workmanship warranty.", B))
    s.append(PageBreak())
    s.append(Paragraph("PART 2 - PRODUCTS", B))
    s.append(Paragraph(
        "2.1 STANDING SEAM ROOF PANELS. 24 gauge Galvalume coated steel, 16 in. wide panels with "
        "2 in. mechanically seamed ribs. Finish: Kynar 500 PVDF, color Zinc Gray.", B))
    s.append(Paragraph(
        "2.2 FLASHING. Counterflashing at parapets shall be 16 oz cold-rolled copper, natural finish.", B))
    s.append(Paragraph(
        "2.3 ACCESSORIES. Ridge caps and eave trim to match roof panel material, gauge and finish. "
        "Provide continuous cleats at eaves.", B))
    s.append(Paragraph(
        "2.4 ALTERNATES. Alternate No. 2: aluminum pad-style snow guards. Alternate No. 2 is NOT "
        "IN THE BASE BID and shall be priced separately.", B))
    s.append(PageBreak())
    s.append(Paragraph("PART 3 - BID QUANTITY SCHEDULE", B))
    s.append(Paragraph("Quantities are for bid reference only. Contractor shall verify all "
                       "quantities from the drawings.", B))
    s.append(Spacer(1, 8))
    s.append(schedule_table([
        ["R-1", "07 41 13", "Standing seam roof panels, 2 in. seam", "Galvalume steel", "24", "PVDF Zinc Gray", "12,450", "SF"],
        ["R-2", "07 41 13", "Panel ridge cap", "Galvalume steel", "24", "PVDF Zinc Gray", "310", "LF"],
        ["R-3", "07 41 13", "Eave trim with continuous cleat", "Galvalume steel", "24", "PVDF Zinc Gray", "640", "LF"],
        ["F-1", "07 62 00", "Parapet counterflashing, 16 oz", "Copper", "-", "Natural", "420", "LF"],
        ["ALT-2", "07 72 53", "Alternate No. 2: pad-style snow guards (NOT IN BASE BID)", "Aluminum", "-", "Mill", "85", "EA"],
    ]))
    s.append(Spacer(1, 10))
    s.append(Paragraph("END OF SECTION 07 41 13", B))
    return s


def wall_spec():
    s = []
    s.append(Paragraph("NORTHBROOK ELEMENTARY SCHOOL ADDITION", styles["Title"]))
    s.append(Paragraph("SECTION 07 42 13 - METAL WALL PANELS", H))
    s.append(Paragraph(
        "2.1 INSULATED METAL WALL PANELS. 3 in. thick foamed-insulation-core panels with 22 gauge "
        "galvanized steel faces. Finish: siliconized polyester, color Slate Blue.", B))
    s.append(Paragraph(
        "2.2 ACM RAINSCREEN. 4 mm aluminum composite material panels, route and return, "
        "finish PVDF Champagne.", B))
    s.append(Paragraph(
        "2.3 TRIM. Outside and inside corner trim, 24 gauge galvanized steel, finish to match panels.", B))
    s.append(Paragraph("BID QUANTITY SCHEDULE", B))
    s.append(Spacer(1, 6))
    s.append(schedule_table([
        ["W-1", "07 42 13", "Insulated metal wall panels, 3 in.", "Galvanized steel", "22", "SMP Slate Blue", "8,200", "SF"],
        ["W-2", "07 42 13", "ACM rainscreen panels, 4 mm", "ACM", "-", "PVDF Champagne", "2,350", "SF"],
        ["W-3", "07 42 13", "Panel corner trim", "Galvanized steel", "24", "Match panels", "460", "LF"],
        ["E-1", "07 42 13", "Entrance canopy fascia, 0.063 in.", "Aluminum", "-", "Clear anodized", "2", "EA"],
    ]))
    return s


def degrade_to_scan(clean_pdf_bytes, path):
    """Rasterise at low DPI, skew, blur, add noise and JPEG artifacts, then rebuild as an image-only PDF."""
    import subprocess
    import tempfile
    random.seed(7)
    with tempfile.TemporaryDirectory() as tmp:
        src = os.path.join(tmp, "clean.pdf")
        with open(src, "wb") as f:
            f.write(clean_pdf_bytes)
        subprocess.run(["pdftoppm", "-r", "150", "-gray", "-png", src, os.path.join(tmp, "p")], check=True)
        pages = sorted(p for p in os.listdir(tmp) if p.startswith("p") and p.endswith(".png"))
        jpgs = []
        for p in pages:
            im = Image.open(os.path.join(tmp, p)).convert("L")
            im = im.rotate(1.3, resample=Image.BICUBIC, expand=False, fillcolor=255)
            im = im.filter(ImageFilter.GaussianBlur(0.6))
            px = im.load()
            w, h = im.size
            for _ in range(int(w * h * 0.004)):
                x, y = random.randrange(w), random.randrange(h)
                px[x, y] = random.choice((0, 90, 180))
            out = io.BytesIO()
            im.save(out, "JPEG", quality=35)
            jpgs.append(out.getvalue())
        layout = img2pdf.get_fixed_dpi_layout_fun((150, 150))
        with open(path, "wb") as f:
            f.write(img2pdf.convert(jpgs, layout_fun=layout))


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    build_pdf(os.path.join(OUT, "spec-07-41-13-roof-panels.pdf"), roof_spec())
    clean = build_pdf(os.path.join(OUT, "_wall-clean.pdf"), wall_spec())
    degrade_to_scan(clean, os.path.join(OUT, "scan-07-42-13-wall-panels.pdf"))
    os.remove(os.path.join(OUT, "_wall-clean.pdf"))
    print("samples written to", OUT)
