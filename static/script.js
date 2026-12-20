const pdfUpload = document.getElementById("pdfUpload");
const canvas = document.getElementById("pdfCanvas");
const ctx = canvas.getContext("2d");
const pageContainer = document.getElementById("pageContainer");
const textLayer = document.getElementById("textLayer");

const placeholder = document.getElementById("placeholder");
const fileName = document.getElementById("fileName");
const status = document.getElementById("status");

const prevPage = document.getElementById("prevPage");
const nextPage = document.getElementById("nextPage");
const zoomIn = document.getElementById("zoomIn");
const zoomOut = document.getElementById("zoomOut");
const pageInfo = document.getElementById("pageInfo");
const zoomInfo = document.getElementById("zoomInfo");
const downloadBtn = document.getElementById("downloadBtn");

const rotatePageBtn = document.getElementById("rotatePageBtn");
const deletePageBtn = document.getElementById("deletePageBtn");
const addTextBtn = document.getElementById("addTextBtn");
const dateStampBtn = document.getElementById("dateStampBtn");
const whiteoutBtn = document.getElementById("whiteoutBtn");
const signBtn = document.getElementById("signBtn");
const undoBtn = document.getElementById("undoBtn");
const resetPageBtn = document.getElementById("resetPageBtn");

pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

let pdfDocument = null;
let currentFile = null;
let extractedPages = [];
let textEdits = {};
let addedTexts = [];
let whiteouts = [];
let signatures = [];
let deletedPages = [];
let undoStack = [];

let activeTool = null;
let pendingSignature = null;
let currentPage = 1;
let zoom = 1;
let renderTask = null;

function getActivePages() {
  if (!pdfDocument) return [];
  const pages = [];
  for (let i = 1; i <= pdfDocument.numPages; i++) {
    if (!deletedPages.includes(i)) pages.push(i);
  }
  return pages;
}

function setActiveTool(tool) {
  activeTool = activeTool === tool ? null : tool;
  addTextBtn.classList.toggle("tool-active", activeTool === "text");
  dateStampBtn.classList.toggle("tool-active", activeTool === "date");
  whiteoutBtn.classList.toggle("tool-active", activeTool === "whiteout");
  pageContainer.style.cursor = activeTool ? "crosshair" : "default";
}

pdfUpload.addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file || file.type !== "application/pdf") {
    status.textContent = "Please select a valid PDF.";
    return;
  }

  status.textContent = "Reading PDF text and fonts...";
  currentFile = file;
  textEdits = {};
  addedTexts = [];
  whiteouts = [];
  signatures = [];
  deletedPages = [];
  undoStack = [];
  pendingSignature = null;
  setActiveTool(null);

  try {
    await loadPdfData(file, 1);
    fileName.textContent = file.name;
    status.textContent = "PDF ready! Click any text to edit, or pick a tool from the toolbar.";
  } catch (error) {
    console.error(error);
    status.textContent = "Could not load PDF. Make sure your Python server is running.";
  }
});

async function loadPdfData(file, targetPage) {
  const formData = new FormData();
  formData.append("file", file);

  const response = await fetch("/api/extract", {
    method: "POST",
    body: formData
  });
  const data = await response.json();
  extractedPages = data.pages;

  const buffer = await file.arrayBuffer();
  pdfDocument = await pdfjsLib.getDocument({ data: new Uint8Array(buffer) }).promise;

  currentPage = targetPage;
  placeholder.hidden = true;
  pageContainer.hidden = false;
  await renderPage();
}

async function renderPage() {
  if (!pdfDocument) return;

  if (renderTask) {
    try { renderTask.cancel(); } catch {}
  }

  const page = await pdfDocument.getPage(currentPage);
  const viewport = page.getViewport({ scale: zoom });

  canvas.width = viewport.width;
  canvas.height = viewport.height;

  renderTask = page.render({ canvasContext: ctx, viewport });
  try {
    await renderTask.promise;
  } catch (error) {
    if (error.name !== "RenderingCancelledException") console.error(error);
    return;
  }

  renderEditableText();
  renderWhiteouts();
  renderAddedTexts();
  renderSignatures();

  const activePages = getActivePages();
  const displayIndex = activePages.indexOf(currentPage) + 1;
  pageInfo.textContent = `Page ${displayIndex} of ${activePages.length}`;
  zoomInfo.textContent = Math.round(zoom * 100) + "%";
  prevPage.disabled = displayIndex <= 1;
  nextPage.disabled = displayIndex >= activePages.length;
}

function getFontStyle(pdfFontName) {
  const name = pdfFontName.toLowerCase();
  const family = name.includes("times") || name.includes("serif")
    ? "Times New Roman, serif"
    : name.includes("courier") || name.includes("mono")
      ? "Courier New, monospace"
      : "Arial, sans-serif";

  return {
    family,
    weight: name.includes("bold") ? "bold" : "normal",
    style: name.includes("italic") || name.includes("oblique") ? "italic" : "normal"
  };
}

function renderEditableText() {
  textLayer.innerHTML = "";
  const pageData = extractedPages.find(p => p.page === currentPage);
  if (!pageData) return;

  pageData.items.forEach((item, index) => {
    const [x0, y0, x1, y1] = item.bbox;
    const key = `${currentPage}-${index}`;
    const fontStyle = getFontStyle(item.font);

    const div = document.createElement("div");
    div.className = "editable-text";
    div.contentEditable = true;
    div.textContent = textEdits[key] ? textEdits[key].newText : item.text;

    div.style.left = `${(x0 / pageData.width) * 100}%`;
    div.style.top = `${(y0 / pageData.height) * 100}%`;
    div.style.minWidth = `${((x1 - x0) / pageData.width) * 100}%`;
    div.style.fontSize = `${item.size * zoom}px`;
    div.style.fontFamily = fontStyle.family;
    div.style.fontWeight = fontStyle.weight;
    div.style.fontStyle = fontStyle.style;
    div.style.setProperty("--text-color", item.color);

    if (textEdits[key]) div.classList.add("edited");

    let prevEditSnapshot = null;
    div.addEventListener("focus", () => {
      prevEditSnapshot = textEdits[key] ? { ...textEdits[key] } : null;
    });

    div.addEventListener("input", () => {
      div.classList.add("edited");
      textEdits[key] = {
        page: currentPage,
        bbox: item.bbox,
        size: item.size,
        font: item.font,
        color: item.color,
        newText: div.textContent
      };
    });

    div.addEventListener("blur", () => {
      const currentText = textEdits[key]?.newText;
      const oldText = prevEditSnapshot ? prevEditSnapshot.newText : item.text;
      if (currentText !== undefined && currentText !== oldText) {
        undoStack.push({ type: "inlineEdit", key, prev: prevEditSnapshot });
      }
    });

    textLayer.appendChild(div);
  });
}

// Rotate current page 90 degrees
rotatePageBtn.addEventListener("click", async () => {
  if (!currentFile) { status.textContent = "Please open a PDF first."; return; }
  status.textContent = "Rotating page...";
  rotatePageBtn.disabled = true;

  try {
    const formData = new FormData();
    formData.append("file", currentFile);
    formData.append("page_num", String(currentPage));

    const response = await fetch("/api/rotate", { method: "POST", body: formData });
    if (!response.ok) throw new Error("Rotate failed");

    const blob = await response.blob();
    currentFile = new File([blob], currentFile.name, { type: "application/pdf" });

    // Clear edits on the rotated page so coordinates stay aligned
    Object.keys(textEdits).forEach(k => {
      if (textEdits[k].page === currentPage) delete textEdits[k];
    });
    addedTexts = addedTexts.filter(t => t.page !== currentPage);
    whiteouts = whiteouts.filter(w => w.page !== currentPage);
    signatures = signatures.filter(s => s.page !== currentPage);

    await loadPdfData(currentFile, currentPage);
    status.textContent = "Page rotated 90°.";
  } catch (error) {
    console.error(error);
    status.textContent = "Could not rotate page.";
  } finally {
    rotatePageBtn.disabled = false;
  }
});

// Delete current page
deletePageBtn.addEventListener("click", async () => {
  if (!currentFile) { status.textContent = "Please open a PDF first."; return; }
  const activePages = getActivePages();
  if (activePages.length <= 1) {
    status.textContent = "Cannot delete the only remaining page.";
    return;
  }

  const pageToDelete = currentPage;
  deletedPages.push(pageToDelete);
  undoStack.push({ type: "deletePage", page: pageToDelete });

  const remaining = getActivePages();
  const nextTarget = remaining.find(p => p > pageToDelete) || remaining[remaining.length - 1];
  currentPage = nextTarget;
  await renderPage();
  status.textContent = "Page deleted (click Undo to restore it).";
});

// Toolbar tool buttons
addTextBtn.addEventListener("click", () => {
  if (!currentFile) { status.textContent = "Please open a PDF first."; return; }
  setActiveTool("text");
  status.textContent = activeTool ? "Click anywhere on the PDF to add new text." : "Add Text cancelled.";
});

dateStampBtn.addEventListener("click", () => {
  if (!currentFile) { status.textContent = "Please open a PDF first."; return; }
  setActiveTool("date");
  status.textContent = activeTool ? "Click anywhere on the PDF to stamp today's date." : "Date Stamp cancelled.";
});

whiteoutBtn.addEventListener("click", () => {
  if (!currentFile) { status.textContent = "Please open a PDF first."; return; }
  setActiveTool("whiteout");
  status.textContent = activeTool ? "Click anywhere on the PDF to place a whiteout box." : "Whiteout cancelled.";
});

// Undo & Reset Page
undoBtn.addEventListener("click", async () => {
  if (!undoStack.length) {
    status.textContent = "Nothing to undo.";
    return;
  }
  const action = undoStack.pop();
  if (action.type === "signature") {
    signatures = signatures.filter(s => s.id !== action.id);
    renderSignatures();
  } else if (action.type === "addedText") {
    addedTexts = addedTexts.filter(t => t.id !== action.id);
    renderAddedTexts();
  } else if (action.type === "whiteout") {
    whiteouts = whiteouts.filter(w => w.id !== action.id);
    renderWhiteouts();
  } else if (action.type === "inlineEdit") {
    if (action.prev) textEdits[action.key] = action.prev;
    else delete textEdits[action.key];
    renderEditableText();
  } else if (action.type === "deletePage") {
    deletedPages = deletedPages.filter(p => p !== action.page);
    currentPage = action.page;
    await renderPage();
  }
  status.textContent = "Last action undone.";
});

resetPageBtn.addEventListener("click", () => {
  if (!currentFile) return;
  Object.keys(textEdits).forEach(k => {
    if (textEdits[k].page === currentPage) delete textEdits[k];
  });
  addedTexts = addedTexts.filter(t => t.page !== currentPage);
  whiteouts = whiteouts.filter(w => w.page !== currentPage);
  signatures = signatures.filter(s => s.page !== currentPage);
  renderEditableText();
  renderWhiteouts();
  renderAddedTexts();
  renderSignatures();
  status.textContent = "All edits cleared on this page.";
});

// Page navigation & zoom
prevPage.addEventListener("click", async () => {
  const activePages = getActivePages();
  const idx = activePages.indexOf(currentPage);
  if (idx > 0) {
    currentPage = activePages[idx - 1];
    await renderPage();
  }
});

nextPage.addEventListener("click", async () => {
  const activePages = getActivePages();
  const idx = activePages.indexOf(currentPage);
  if (idx >= 0 && idx < activePages.length - 1) {
    currentPage = activePages[idx + 1];
    await renderPage();
  }
});

zoomIn.addEventListener("click", async () => {
  if (zoom < 3) { zoom += 0.2; await renderPage(); }
});

zoomOut.addEventListener("click", async () => {
  if (zoom > 0.4) { zoom -= 0.2; await renderPage(); }
});

// Save Options modal & download
const saveModal = document.getElementById("saveModal");
const watermarkInput = document.getElementById("watermarkInput");
const passwordInput = document.getElementById("passwordInput");
const pageNumbersCheck = document.getElementById("pageNumbersCheck");
const confirmSaveBtn = document.getElementById("confirmSaveBtn");
const cancelSaveBtn = document.getElementById("cancelSaveBtn");

downloadBtn.addEventListener("click", () => {
  if (!currentFile) {
    status.textContent = "Please open a PDF first.";
    return;
  }
  saveModal.hidden = false;
});

cancelSaveBtn.addEventListener("click", () => {
  saveModal.hidden = true;
});

confirmSaveBtn.addEventListener("click", async () => {
  saveModal.hidden = true;
  status.textContent = "Saving your edited PDF...";
  downloadBtn.disabled = true;

  try {
    const formData = new FormData();
    formData.append("file", currentFile);
    formData.append("edits", JSON.stringify(Object.values(textEdits)));
    formData.append("added_texts", JSON.stringify(addedTexts));
    formData.append("whiteouts", JSON.stringify(whiteouts));
    formData.append("signatures", JSON.stringify(signatures));
    formData.append("deleted_pages", JSON.stringify(deletedPages));
    formData.append("watermark", watermarkInput.value.trim());
    formData.append("password", passwordInput.value);
    formData.append("add_page_numbers", pageNumbersCheck.checked ? "true" : "false");

    const response = await fetch("/api/save", {
      method: "POST",
      body: formData
    });

    if (!response.ok) throw new Error("Save failed");

    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "My-PDF-Studio-Edited.pdf";
    link.click();

    setTimeout(() => URL.revokeObjectURL(url), 2000);
    status.textContent = "Edited PDF downloaded!";
  } catch (error) {
    console.error(error);
    status.textContent = "Could not save PDF. Check the terminal for details.";
  } finally {
    downloadBtn.disabled = false;
  }
});

// E-Signature modal logic
const sigModal = document.getElementById("sigModal");
const sigCanvas = document.getElementById("sigCanvas");
const sigCtx = sigCanvas.getContext("2d");
const sigUpload = document.getElementById("sigUpload");
const sigSliderRow = document.getElementById("sigSliderRow");
const sigThreshold = document.getElementById("sigThreshold");

let drawing = false;
let uploadedSigImg = null;

signBtn.addEventListener("click", () => {
  if (!currentFile) { status.textContent = "Please open a PDF first."; return; }
  setActiveTool(null);
  sigModal.hidden = false;
});

document.getElementById("closeSig").addEventListener("click", () => { sigModal.hidden = true; });

document.getElementById("clearSig").addEventListener("click", () => {
  sigCtx.clearRect(0, 0, sigCanvas.width, sigCanvas.height);
  uploadedSigImg = null;
  sigSliderRow.hidden = true;
  sigUpload.value = "";
});

sigCanvas.addEventListener("pointerdown", (e) => {
  drawing = true;
  sigCtx.beginPath();
  sigCtx.moveTo(e.offsetX, e.offsetY);
});

sigCanvas.addEventListener("pointermove", (e) => {
  if (!drawing) return;
  sigCtx.lineWidth = 2.5;
  sigCtx.lineCap = "round";
  sigCtx.strokeStyle = "#111";
  sigCtx.lineTo(e.offsetX, e.offsetY);
  sigCtx.stroke();
});

sigCanvas.addEventListener("pointerup", () => { drawing = false; });

sigUpload.addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const img = new Image();
  const url = URL.createObjectURL(file);
  img.onload = () => {
    URL.revokeObjectURL(url);
    uploadedSigImg = img;
    sigSliderRow.hidden = false;
    extractSignatureToCanvas(img, Number(sigThreshold.value));
  };
  img.src = url;
});

sigThreshold.addEventListener("input", () => {
  if (uploadedSigImg) extractSignatureToCanvas(uploadedSigImg, Number(sigThreshold.value));
});

function extractSignatureToCanvas(img, threshold) {
  const maxDim = 900;
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));

  const temp = document.createElement("canvas");
  temp.width = w;
  temp.height = h;
  const tCtx = temp.getContext("2d");
  tCtx.drawImage(img, 0, 0, w, h);

  const imgData = tCtx.getImageData(0, 0, w, h);
  const data = imgData.data;
  let minX = w, minY = h, maxX = 0, maxY = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const brightness = (data[i] + data[i + 1] + data[i + 2]) / 3;
      if (data[i + 3] < 20 || brightness > threshold) {
        data[i + 3] = 0;
      } else {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  tCtx.putImageData(imgData, 0, 0);
  sigCtx.clearRect(0, 0, sigCanvas.width, sigCanvas.height);
  if (maxX <= minX || maxY <= minY) return;

  const cropW = maxX - minX + 1;
  const cropH = maxY - minY + 1;
  const pad = 10;
  const fitScale = Math.min((sigCanvas.width - pad * 2) / cropW, (sigCanvas.height - pad * 2) / cropH);
  const drawW = cropW * fitScale;
  const drawH = cropH * fitScale;
  sigCtx.drawImage(temp, minX, minY, cropW, cropH, (sigCanvas.width - drawW) / 2, (sigCanvas.height - drawH) / 2, drawW, drawH);
}

document.getElementById("applySig").addEventListener("click", () => {
  pendingSignature = sigCanvas.toDataURL("image/png");
  sigModal.hidden = true;
  setActiveTool("signature");
  status.textContent = "Click anywhere on the PDF to place your signature.";
});

// Place active tool item when clicking on the PDF
pageContainer.addEventListener("click", (e) => {
  if (!activeTool) return;
  e.preventDefault();
  e.stopPropagation();

  const rect = pageContainer.getBoundingClientRect();
  const pageData = extractedPages.find(p => p.page === currentPage);
  const clickX = (e.clientX - rect.left) / rect.width;
  const clickY = (e.clientY - rect.top) / rect.height;
  const id = Date.now() + Math.random();

  if (activeTool === "signature" && pendingSignature) {
    const w = 150 / pageData.width;
    const h = 60 / pageData.height;
    signatures.push({
      id,
      page: currentPage,
      x: Math.max(0, clickX - w / 2),
      y: Math.max(0, clickY - h / 2),
      w,
      h,
      dataUrl: pendingSignature
    });
    undoStack.push({ type: "signature", id });
    pendingSignature = null;
    setActiveTool(null);
    renderSignatures();
    status.textContent = "Signature placed! Drag to move or drag the blue corner to resize.";
  } else if (activeTool === "text" || activeTool === "date") {
    const today = new Date().toLocaleDateString("en-GB");
    const initialText = activeTool === "date" ? today : "Type here";
    addedTexts.push({
      id,
      page: currentPage,
      x: Math.max(0, Math.min(0.9, clickX)),
      y: Math.max(0, Math.min(0.95, clickY)),
      size: 14,
      text: initialText
    });
    undoStack.push({ type: "addedText", id });
    setActiveTool(null);
    renderAddedTexts();
    status.textContent = "Text added! Click inside to type, or drag the border to move it.";
  } else if (activeTool === "whiteout") {
    const w = 140 / pageData.width;
    const h = 28 / pageData.height;
    whiteouts.push({
      id,
      page: currentPage,
      x: Math.max(0, clickX - w / 2),
      y: Math.max(0, clickY - h / 2),
      w,
      h,
      color: "white"
    });
    undoStack.push({ type: "whiteout", id });
    setActiveTool(null);
    renderWhiteouts();
    status.textContent = "Whiteout placed! Drag corner to resize, or click the left dot for Blackout.";
  }
}, true);

function renderAddedTexts() {
  pageContainer.querySelectorAll(".added-text-box").forEach(el => el.remove());
  addedTexts
    .filter(t => t.page === currentPage)
    .forEach(t => {
      const box = document.createElement("div");
      box.className = "added-text-box";
      box.style.left = `${t.x * 100}%`;
      box.style.top = `${t.y * 100}%`;

      const content = document.createElement("div");
      content.className = "added-text-content";
      content.contentEditable = true;
      content.textContent = t.text;
      content.style.fontSize = `${t.size * zoom}px`;
      content.addEventListener("pointerdown", (e) => e.stopPropagation());
      content.addEventListener("input", () => { t.text = content.textContent; });

      const delBtn = document.createElement("button");
      delBtn.className = "sig-delete";
      delBtn.type = "button";
      delBtn.textContent = "×";
      delBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        addedTexts = addedTexts.filter(item => item.id !== t.id);
        renderAddedTexts();
      });

      makeDraggable(box, t, () => 0.1, () => 0.04);
      box.appendChild(content);
      box.appendChild(delBtn);
      pageContainer.appendChild(box);
    });
}

function renderWhiteouts() {
  pageContainer.querySelectorAll(".whiteout-box").forEach(el => el.remove());
  whiteouts
    .filter(w => w.page === currentPage)
    .forEach(w => {
      const box = document.createElement("div");
      box.className = `whiteout-box ${w.color === "black" ? "black" : ""}`;
      box.style.left = `${w.x * 100}%`;
      box.style.top = `${w.y * 100}%`;
      box.style.width = `${w.w * 100}%`;
      box.style.height = `${w.h * 100}%`;

      const toggleBtn = document.createElement("button");
      toggleBtn.className = "whiteout-toggle";
      toggleBtn.type = "button";
      toggleBtn.title = "Switch White / Black";
      toggleBtn.textContent = w.color === "black" ? "W" : "B";
      toggleBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
      toggleBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        w.color = w.color === "black" ? "white" : "black";
        renderWhiteouts();
      });

      const delBtn = document.createElement("button");
      delBtn.className = "sig-delete";
      delBtn.type = "button";
      delBtn.textContent = "×";
      delBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        whiteouts = whiteouts.filter(item => item.id !== w.id);
        renderWhiteouts();
      });

      const resizeHandle = document.createElement("div");
      resizeHandle.className = "sig-resize";
      makeResizable(resizeHandle, box, w);
      makeDraggable(box, w, () => w.w, () => w.h);

      box.appendChild(toggleBtn);
      box.appendChild(delBtn);
      box.appendChild(resizeHandle);
      pageContainer.appendChild(box);
    });
}

function renderSignatures() {
  pageContainer.querySelectorAll(".sig-wrapper").forEach(el => el.remove());
  signatures
    .filter(s => s.page === currentPage)
    .forEach(s => {
      const wrapper = document.createElement("div");
      wrapper.className = "sig-wrapper";
      wrapper.style.left = `${s.x * 100}%`;
      wrapper.style.top = `${s.y * 100}%`;
      wrapper.style.width = `${s.w * 100}%`;
      wrapper.style.height = `${s.h * 100}%`;

      const img = document.createElement("img");
      img.src = s.dataUrl;

      const delBtn = document.createElement("button");
      delBtn.className = "sig-delete";
      delBtn.type = "button";
      delBtn.textContent = "×";
      delBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        signatures = signatures.filter(item => item.id !== s.id);
        renderSignatures();
      });

      const resizeHandle = document.createElement("div");
      resizeHandle.className = "sig-resize";
      makeResizable(resizeHandle, wrapper, s);
      makeDraggable(wrapper, s, () => s.w, () => s.h);

      wrapper.appendChild(img);
      wrapper.appendChild(delBtn);
      wrapper.appendChild(resizeHandle);
      pageContainer.appendChild(wrapper);
    });
}

function makeDraggable(el, item, getW, getH) {
  el.addEventListener("pointerdown", (e) => {
    if (e.target.tagName === "BUTTON" || e.target.classList.contains("sig-resize")) return;
    e.stopPropagation();
    e.preventDefault();
    const rect = pageContainer.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = item.x;
    const origY = item.y;

    function onMove(ev) {
      item.x = Math.max(0, Math.min(1 - getW(), origX + (ev.clientX - startX) / rect.width));
      item.y = Math.max(0, Math.min(1 - getH(), origY + (ev.clientY - startY) / rect.height));
      el.style.left = `${item.x * 100}%`;
      el.style.top = `${item.y * 100}%`;
    }
    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  });
}

function makeResizable(handle, el, item) {
  handle.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    e.preventDefault();
    const rect = pageContainer.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const origW = item.w;
    const origH = item.h;

    function onMove(ev) {
      item.w = Math.max(0.03, Math.min(1 - item.x, origW + (ev.clientX - startX) / rect.width));
      item.h = Math.max(0.02, Math.min(1 - item.y, origH + (ev.clientY - startY) / rect.height));
      el.style.width = `${item.w * 100}%`;
      el.style.height = `${item.h * 100}%`;
    }
    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  });
}

// Drag-and-drop PDF upload
const dropZone = document.getElementById("dropZone");

dropZone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropZone.classList.add("drag-over");
});

dropZone.addEventListener("dragleave", () => {
  dropZone.classList.remove("drag-over");
});

dropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropZone.classList.remove("drag-over");
  const file = e.dataTransfer.files[0];
  if (file) {
    const dt = new DataTransfer();
    dt.items.add(file);
    pdfUpload.files = dt.files;
    pdfUpload.dispatchEvent(new Event("change"));
  }
});
// Quick PDF Converter Tools
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// 1. Merge PDFs
const mergeInput = document.getElementById("mergeInput");
mergeInput.addEventListener("change", async () => {
  const files = Array.from(mergeInput.files);
  if (files.length < 2) {
    status.textContent = "Please select at least 2 PDF files to merge.";
    mergeInput.value = "";
    return;
  }
  status.textContent = "Merging PDFs...";
  try {
    const formData = new FormData();
    files.forEach(f => formData.append("files", f));
    const res = await fetch("/api/merge", { method: "POST", body: formData });
    if (!res.ok) throw new Error("Merge failed");
    downloadBlob(await res.blob(), "Merged.pdf");
    status.textContent = `Merged ${files.length} PDFs successfully!`;
  } catch (err) {
    console.error(err);
    status.textContent = "Could not merge PDFs.";
  } finally {
    mergeInput.value = "";
  }
});

// 2. Photos to PDF
const imgToPdfInput = document.getElementById("imgToPdfInput");
imgToPdfInput.addEventListener("change", async () => {
  const files = Array.from(imgToPdfInput.files);
  if (!files.length) return;
  status.textContent = "Converting photos to PDF...";
  try {
    const formData = new FormData();
    files.forEach(f => formData.append("files", f));
    const res = await fetch("/api/images-to-pdf", { method: "POST", body: formData });
    if (!res.ok) throw new Error("Conversion failed");
    downloadBlob(await res.blob(), "Photos-to-PDF.pdf");
    status.textContent = `Converted ${files.length} photo(s) into a PDF!`;
  } catch (err) {
    console.error(err);
    status.textContent = "Could not convert photos to PDF.";
  } finally {
    imgToPdfInput.value = "";
  }
});

// 3. PDF to Photos (ZIP)
const pdfToImgInput = document.getElementById("pdfToImgInput");
pdfToImgInput.addEventListener("change", async () => {
  const file = pdfToImgInput.files[0];
  if (!file) return;
  status.textContent = "Converting PDF pages to photos...";
  try {
    const formData = new FormData();
    formData.append("file", file);
    const res = await fetch("/api/pdf-to-images", { method: "POST", body: formData });
    if (!res.ok) throw new Error("Conversion failed");
    downloadBlob(await res.blob(), "PDF-Photos.zip");
    status.textContent = "PDF converted to PNG photos (downloaded as ZIP)!";
  } catch (err) {
    console.error(err);
    status.textContent = "Could not convert PDF to photos.";
  } finally {
    pdfToImgInput.value = "";
  }
});

// 4. PDF to Excel (CSV)
const pdfToCsvInput = document.getElementById("pdfToCsvInput");
pdfToCsvInput.addEventListener("change", async () => {
  const file = pdfToCsvInput.files[0];
  if (!file) return;
  status.textContent = "Extracting PDF tables to Excel (CSV)...";
  try {
    const formData = new FormData();
    formData.append("file", file);
    const res = await fetch("/api/pdf-to-csv", { method: "POST", body: formData });
    if (!res.ok) throw new Error("Extraction failed");
    downloadBlob(await res.blob(), "PDF-Export.csv");
    status.textContent = "Excel-ready CSV downloaded!";
  } catch (err) {
    console.error(err);
    status.textContent = "Could not export PDF to CSV.";
  } finally {
    pdfToCsvInput.value = "";
  }
});