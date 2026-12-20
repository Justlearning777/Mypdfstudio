from fastapi import FastAPI, UploadFile, File, Form
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, Response
from typing import List
import pymupdf
import json
import base64
import io
import zipfile
import csv

app = FastAPI()

app.mount("/static", StaticFiles(directory="static"), name="static")

@app.get("/")
def serve_home():
    return FileResponse("static/index.html")
@app.get("/privacy")
def serve_privacy():
    return FileResponse("static/privacy.html")

@app.middleware("http")
async def add_privacy_headers(request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response
@app.post("/api/extract")
async def extract_text(file: UploadFile = File(...)):
    pdf_bytes = await file.read()
    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    pages_data = []

    for page_num, page in enumerate(doc, start=1):
        blocks = page.get_text("dict")["blocks"]
        items = []
        for block in blocks:
            if "lines" not in block:
                continue
            for line in block["lines"]:
                for span in line["spans"]:
                    if not span["text"].strip():
                        continue
                    items.append({
                        "text": span["text"],
                        "bbox": span["bbox"],
                        "size": span["size"],
                        "font": span["font"],
                        "color": f"#{span['color']:06x}"
                    })
        pages_data.append({
            "page": page_num,
            "width": page.rect.width,
            "height": page.rect.height,
            "items": items
        })

    doc.close()
    return {"pages": pages_data}

@app.post("/api/rotate")
async def rotate_page(file: UploadFile = File(...), page_num: int = Form(...)):
    pdf_bytes = await file.read()
    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    page = doc[page_num - 1]
    page.set_rotation((page.rotation + 90) % 360)
    output_bytes = doc.tobytes()
    doc.close()
    return Response(content=output_bytes, media_type="application/pdf")

def pick_font(font_name: str) -> str:
    name = font_name.lower()
    is_bold = "bold" in name
    is_italic = "italic" in name or "oblique" in name

    if "times" in name or "serif" in name:
        if is_bold and is_italic: return "tibi"
        if is_bold: return "tibo"
        if is_italic: return "tiit"
        return "tiro"
    if "courier" in name or "mono" in name:
        if is_bold and is_italic: return "cobi"
        if is_bold: return "cobo"
        if is_italic: return "coit"
        return "cour"

    if is_bold and is_italic: return "hebi"
    if is_bold: return "hebo"
    if is_italic: return "heit"
    return "helv"

def hex_to_rgb(hex_color: str) -> tuple:
    h = hex_color.lstrip("#")
    return tuple(int(h[i:i+2], 16) / 255 for i in (0, 2, 4))

@app.post("/api/save")
async def save_pdf(
    file: UploadFile = File(...),
    edits: str = Form("[]"),
    added_texts: str = Form("[]"),
    whiteouts: str = Form("[]"),
    signatures: str = Form("[]"),
    deleted_pages: str = Form("[]"),
    watermark: str = Form(""),
    password: str = Form(""),
    add_page_numbers: str = Form("false")
):
    pdf_bytes = await file.read()
    edits_list = json.loads(edits)
    added_list = json.loads(added_texts)
    whiteouts_list = json.loads(whiteouts)
    sigs_list = json.loads(signatures)
    deleted_list = json.loads(deleted_pages)
    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")

    pages_to_redact = set(e["page"] for e in edits_list) | set(w["page"] for w in whiteouts_list)
    for page_num in pages_to_redact:
        page = doc[page_num - 1]
        pw, ph = page.rect.width, page.rect.height

        for edit in edits_list:
            if edit["page"] == page_num:
                page.add_redact_annot(pymupdf.Rect(edit["bbox"]), fill=(1, 1, 1))

        for box in whiteouts_list:
            if box["page"] == page_num:
                rect = pymupdf.Rect(
                    box["x"] * pw,
                    box["y"] * ph,
                    (box["x"] + box["w"]) * pw,
                    (box["y"] + box["h"]) * ph
                )
                fill = (0, 0, 0) if box.get("color") == "black" else (1, 1, 1)
                page.add_redact_annot(rect, fill=fill)

        page.apply_redactions()

    for edit in edits_list:
        new_text = edit.get("newText", "")
        if not new_text:
            continue
        page = doc[edit["page"] - 1]
        x0, y0, x1, y1 = edit["bbox"]
        baseline_y = y1 - (y1 - y0) * 0.18
        page.insert_text(
            pymupdf.Point(x0, baseline_y),
            new_text,
            fontsize=edit["size"],
            fontname=pick_font(edit["font"]),
            color=hex_to_rgb(edit["color"])
        )

    for item in added_list:
        text = item.get("text", "").strip()
        if not text:
            continue
        page = doc[item["page"] - 1]
        pw, ph = page.rect.width, page.rect.height
        x = item["x"] * pw
        y = item["y"] * ph + item["size"] * 0.9
        page.insert_text(
            pymupdf.Point(x, y),
            text,
            fontsize=item["size"],
            fontname="helv",
            color=(0, 0, 0)
        )

    for sig in sigs_list:
        page = doc[sig["page"] - 1]
        pw, ph = page.rect.width, page.rect.height
        rect = pymupdf.Rect(
            sig["x"] * pw,
            sig["y"] * ph,
            (sig["x"] + sig["w"]) * pw,
            (sig["y"] + sig["h"]) * ph
        )
        img_bytes = base64.b64decode(sig["dataUrl"].split(",")[1])
        page.insert_image(rect, stream=img_bytes)

    for p_num in sorted(set(deleted_list), reverse=True):
        if 1 <= p_num <= len(doc) and len(doc) > 1:
            doc.delete_page(p_num - 1)

    wm_text = watermark.strip()
    if wm_text:
        for page in doc:
            pw, ph = page.rect.width, page.rect.height
            fsize = min(48, max(20, int(pw / max(len(wm_text), 1) * 1.1)))
            tw = pymupdf.get_text_length(wm_text, fontname="hebo", fontsize=fsize)
            center = pymupdf.Point(pw / 2, ph / 2)
            start = pymupdf.Point((pw - tw) / 2, ph / 2)
            page.insert_text(
                start,
                wm_text,
                fontsize=fsize,
                fontname="hebo",
                color=(0.75, 0.75, 0.75),
                fill_opacity=0.35,
                morph=(center, pymupdf.Matrix(45))
            )

    if add_page_numbers == "true":
        total = len(doc)
        for idx, page in enumerate(doc, start=1):
            label = f"{idx} / {total}"
            tw = pymupdf.get_text_length(label, fontname="helv", fontsize=11)
            page.insert_text(
                pymupdf.Point((page.rect.width - tw) / 2, page.rect.height - 20),
                label,
                fontsize=11,
                fontname="helv",
                color=(0.35, 0.35, 0.35)
            )

    if password:
        output_bytes = doc.tobytes(
            encryption=pymupdf.PDF_ENCRYPT_AES_256,
            user_pw=password,
            owner_pw=password
        )
    else:
        output_bytes = doc.tobytes()

    doc.close()
    return Response(
        content=output_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": "attachment; filename=My-PDF-Studio-Edited.pdf"}
    )

# --- Quick PDF Converter Tools ---

@app.post("/api/merge")
async def merge_pdfs(files: List[UploadFile] = File(...)):
    out = pymupdf.open()
    for f in files:
        data = await f.read()
        src = pymupdf.open(stream=data, filetype="pdf")
        out.insert_pdf(src)
        src.close()
    output_bytes = out.tobytes()
    out.close()
    return Response(
        content=output_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": "attachment; filename=Merged.pdf"}
    )

@app.post("/api/images-to-pdf")
async def images_to_pdf(files: List[UploadFile] = File(...)):
    out = pymupdf.open()
    for f in files:
        data = await f.read()
        ext = f.filename.rsplit(".", 1)[-1].lower() if f.filename and "." in f.filename else "png"
        img_doc = pymupdf.open(stream=data, filetype=ext)
        pdf_bytes = img_doc.convert_to_pdf()
        img_doc.close()
        img_pdf = pymupdf.open("pdf", pdf_bytes)
        out.insert_pdf(img_pdf)
        img_pdf.close()
    output_bytes = out.tobytes()
    out.close()
    return Response(
        content=output_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": "attachment; filename=Photos-to-PDF.pdf"}
    )

@app.post("/api/pdf-to-images")
async def pdf_to_images(file: UploadFile = File(...)):
    pdf_bytes = await file.read()
    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    zip_buf = io.BytesIO()
    with zipfile.ZipFile(zip_buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for idx, page in enumerate(doc, start=1):
            pix = page.get_pixmap(dpi=150)
            zf.writestr(f"page_{idx}.png", pix.tobytes("png"))
    doc.close()
    return Response(
        content=zip_buf.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": "attachment; filename=PDF-Photos.zip"}
    )

@app.post("/api/pdf-to-csv")
async def pdf_to_csv(file: UploadFile = File(...)):
    pdf_bytes = await file.read()
    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    output = io.StringIO()
    writer = csv.writer(output)
    found_table = False

    for page_num, page in enumerate(doc, start=1):
        tabs = page.find_tables()
        if tabs.tables:
            found_table = True
            for table in tabs.tables:
                for row in table.extract():
                    writer.writerow([cell or "" for cell in row])
                writer.writerow([])

    # Fallback if the PDF has no grid tables: export text lines cleanly
    if not found_table:
        for page_num, page in enumerate(doc, start=1):
            writer.writerow([f"--- Page {page_num} ---"])
            for line in page.get_text("text").splitlines():
                if line.strip():
                    writer.writerow([line.strip()])

    doc.close()
    csv_bytes = ("\ufeff" + output.getvalue()).encode("utf-8")
    return Response(
        content=csv_bytes,
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=PDF-Export.csv"}
    )