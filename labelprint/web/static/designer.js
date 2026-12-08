/** Label designer — JSON layout editor with live server preview. */

(function () {
  const ANCHOR_OFFSETS = {
    "top-left": [0, 0],
    "top-center": [-0.5, 0],
    "top-right": [-1, 0],
    "center-left": [0, -0.5],
    center: [-0.5, -0.5],
    "center-right": [-1, -0.5],
    "bottom-left": [0, -1],
    "bottom-center": [-0.5, -1],
    "bottom-right": [-1, -1],
  };

  const TYPE_LABELS = {
    text: "Static text",
    dynamic_text: "Dynamic text",
    qr: "QR code",
    image: "Image",
    box: "Box",
  };

  let design = null;
  let selectedId = null;
  let previewTimer = null;
  let previewRequest = 0;
  let designNames = [];
  let openedName = null;
  let cleanSnapshot = null;
  let menuBusy = false;
  let moveMode = false;
  let drag = null;
  let snapGuides = { x: null, y: null, xActive: false, yActive: false };
  let moveHistory = [];
  let nudgeUndo = null;

  const els = {
    designMenu: document.getElementById("design-menu"),
    closeDesigns: document.getElementById("btn-close-designs"),
    designList: document.getElementById("design-list"),
    designListEmpty: document.getElementById("design-list-empty"),
    menuStatus: document.getElementById("menu-status"),
    designName: document.getElementById("design-name"),
    saveStatus: document.getElementById("save-status"),
    labelWidth: document.getElementById("label-width"),
    labelHeight: document.getElementById("label-height"),
    elementList: document.getElementById("element-list"),
    previewImage: document.getElementById("preview-image"),
    previewStatus: document.getElementById("preview-status"),
    overlay: document.getElementById("overlay"),
    canvasWrap: document.getElementById("canvas-wrap"),
    btnMove: document.getElementById("btn-move"),
    moveHint: document.getElementById("move-hint"),
    noSelection: document.getElementById("no-selection"),
    propertiesForm: document.getElementById("properties-form"),
    variablesList: document.getElementById("variables-list"),
    previewValuesForm: document.getElementById("preview-values-form"),
    propId: document.getElementById("prop-id"),
    propTypeLabel: document.getElementById("prop-type-label"),
    propX: document.getElementById("prop-x"),
    propY: document.getElementById("prop-y"),
    propWidth: document.getElementById("prop-width"),
    propHeight: document.getElementById("prop-height"),
    propAnchor: document.getElementById("prop-anchor"),
    propsTextStatic: document.getElementById("props-text-static"),
    propsTextDynamic: document.getElementById("props-text-dynamic"),
    propContent: document.getElementById("prop-content"),
    propVariable: document.getElementById("prop-variable"),
    propFont: document.getElementById("prop-font"),
    propLineSpacing: document.getElementById("prop-line-spacing"),
    propAlign: document.getElementById("prop-align"),
    propBold: document.getElementById("prop-bold"),
    propFontDynamic: document.getElementById("prop-font-dynamic"),
    propLineSpacingDynamic: document.getElementById("prop-line-spacing-dynamic"),
    propAlignDynamic: document.getElementById("prop-align-dynamic"),
    propBoldDynamic: document.getElementById("prop-bold-dynamic"),
    propsQr: document.getElementById("props-qr"),
    propQrVariable: document.getElementById("prop-qr-variable"),
    propsImage: document.getElementById("props-image"),
    propImageFile: document.getElementById("prop-image-file"),
    propsBox: document.getElementById("props-box"),
    propBorder: document.getElementById("prop-border"),
    propFill: document.getElementById("prop-fill"),
  };

  function blankDesign() {
    return {
      name: "Untitled",
      version: 1,
      setup: {
        label_width_mm: 75,
        label_length_mm: 50,
        gap_mm: 2,
        darkness: 8,
        speed: 4,
        copies: 1,
        dpi: 203,
        page_direction: "Portrait",
      },
      variables: [],
      elements: [],
    };
  }

  function sanitizeDesignName(raw) {
    return String(raw || "").replace(/[^a-zA-Z0-9_-]/g, "");
  }

  function uniqueDesignName(base, taken) {
    const cleaned = sanitizeDesignName(base) || "Untitled";
    if (!taken.has(cleaned)) {
      return cleaned;
    }
    let index = 2;
    while (taken.has(`${cleaned}_${index}`)) {
      index += 1;
    }
    return `${cleaned}_${index}`;
  }

  function designSnapshot() {
    syncSetupFromInputs();
    syncVariablesFromCards();
    return JSON.stringify(design);
  }

  function markClean() {
    cleanSnapshot = designSnapshot();
  }

  function isDirty() {
    if (!design || cleanSnapshot === null) {
      return false;
    }
    return designSnapshot() !== cleanSnapshot;
  }

  function confirmReplaceDesign() {
    if (!isDirty()) {
      return true;
    }
    return window.confirm("This design has unsaved changes. Leave without saving?");
  }

  function normalizeElement(el) {
    if (el.type === "text-dynamic" || el.type === "text_dynamic") {
      el.type = "dynamic_text";
    }
    if (
      el.type === "text" &&
      (el.variable || (el.content && /^\{[^}]+\}$/.test(el.content.trim())))
    ) {
      el.type = "dynamic_text";
      if (!el.variable && el.content) {
        el.variable = el.content.trim().slice(1, -1);
      }
    }
    if (el.type === "text") {
      delete el.variable;
    }
    if (el.type === "dynamic_text") {
      delete el.content;
    }
    return el;
  }

  function normalizeDesign(data) {
    data.elements = (data.elements || []).map(normalizeElement);
    return data;
  }

  function typeLabel(type) {
    return TYPE_LABELS[type] || type;
  }

  let previewValuesCache = {};

  function sanitizeVarName(raw) {
    return String(raw || "")
      .trim()
      .replace(/[^a-zA-Z0-9_]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .replace(/^(\d)/, "_$1");
  }

  function variableUsage(name) {
    if (!name) {
      return [];
    }
    return design.elements.filter(
      (el) =>
        (el.type === "dynamic_text" && el.variable === name) ||
        (el.type === "qr" && el.variable === name),
    );
  }

  function capturePreviewValues() {
    if (!els.previewValuesForm) {
      return;
    }
    els.previewValuesForm.querySelectorAll("input[data-var-name]").forEach((input) => {
      previewValuesCache[input.dataset.varName] = input.value;
    });
  }

  function syncVariablesFromCards() {
    const cards = els.variablesList.querySelectorAll(".variable-card");
    const previous = design.variables.slice();
    const next = [];

    cards.forEach((card, index) => {
      const old = previous[index] || {};
      const name = sanitizeVarName(card.querySelector('[data-field="name"]').value) || old.name || "";
      const label = card.querySelector('[data-field="label"]').value.trim();
      const defaultValue = card.querySelector('[data-field="default"]').value;
      const computed = card.querySelector('[data-field="computed"]').value.trim();

      if (!name) {
        return;
      }

      if (old.name && old.name !== name) {
        design.elements.forEach((el) => {
          if (
            (el.type === "dynamic_text" || el.type === "qr") &&
            el.variable === old.name
          ) {
            el.variable = name;
          }
        });
        if (previewValuesCache[old.name] !== undefined) {
          previewValuesCache[name] = previewValuesCache[old.name];
          delete previewValuesCache[old.name];
        }
      }

      next.push({
        name,
        label,
        default: defaultValue,
        computed,
      });
    });

    design.variables = next;
  }

  function renderVariablesList() {
    els.variablesList.innerHTML = "";
    design.variables.forEach((variable, index) => {
      const card = document.createElement("div");
      card.className = "variable-card" + (variable.computed ? " is-computed" : "");
      card.dataset.index = String(index);

      const header = document.createElement("div");
      header.className = "variable-card-header";
      header.innerHTML = `<strong>${variable.name || "new_variable"}</strong>`;

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "btn btn-secondary btn-sm btn-icon btn-danger";
      deleteBtn.title = "Delete variable";
      deleteBtn.textContent = "×";
      deleteBtn.addEventListener("click", () => deleteVariable(index));
      header.appendChild(deleteBtn);
      card.appendChild(header);

      const fields = [
        { key: "name", label: "Name", placeholder: "evse_id", mono: true },
        { key: "label", label: "Label", placeholder: "EVSE-ID" },
        { key: "default", label: "Default", placeholder: "Sample value" },
        {
          key: "computed",
          label: "Computed",
          placeholder: "{qr_base_url}/{evse_id}",
        },
      ];

      fields.forEach(({ key, label, placeholder }) => {
        const wrap = document.createElement("div");
        wrap.className = "field";
        const fieldLabel = document.createElement("label");
        fieldLabel.textContent = label;
        const input = document.createElement("input");
        input.type = "text";
        input.dataset.field = key;
        input.placeholder = placeholder || "";
        input.value = variable[key] || "";
        input.addEventListener("input", () => {
          syncVariablesFromCards();
          const name = sanitizeVarName(
            card.querySelector('[data-field="name"]').value,
          );
          card.querySelector(".variable-card-header strong").textContent =
            name || "new_variable";
          card.classList.toggle(
            "is-computed",
            !!card.querySelector('[data-field="computed"]').value.trim(),
          );
          renderPreviewValuesForm();
          if (selectedId) {
            renderProperties();
          }
          schedulePreview();
        });
        wrap.appendChild(fieldLabel);
        wrap.appendChild(input);
        card.appendChild(wrap);
      });

      els.variablesList.appendChild(card);
    });
  }

  function renderPreviewValuesForm() {
    capturePreviewValues();
    els.previewValuesForm.innerHTML = "";

    design.variables.forEach((variable) => {
      if (variable.computed) {
        const note = document.createElement("p");
        note.className = "preview-computed";
        note.innerHTML = `<strong>${variable.label || variable.name}</strong> · computed: <span>${variable.computed}</span>`;
        els.previewValuesForm.appendChild(note);
        return;
      }

      const wrap = document.createElement("div");
      wrap.className = "field";
      const label = document.createElement("label");
      label.textContent = variable.label || variable.name;
      label.htmlFor = `preview-${variable.name}`;
      const input = document.createElement("input");
      input.type = "text";
      input.id = `preview-${variable.name}`;
      input.dataset.varName = variable.name;
      input.value =
        previewValuesCache[variable.name] ??
        variable.default ??
        "";
      input.addEventListener("input", schedulePreview);
      wrap.appendChild(label);
      wrap.appendChild(input);
      els.previewValuesForm.appendChild(wrap);
    });
  }

  function refreshVariableUi() {
    renderVariablesList();
    renderPreviewValuesForm();
    if (selectedId) {
      renderProperties();
    }
    schedulePreview();
  }

  function addVariable() {
    let index = 1;
    let name = "variable_1";
    while (design.variables.some((item) => item.name === name)) {
      index += 1;
      name = `variable_${index}`;
    }
    design.variables.push({
      name,
      label: "",
      default: "",
      computed: "",
    });
    refreshVariableUi();
    els.saveStatus.textContent = `Added variable ${name}.`;
  }

  function deleteVariable(index) {
    const variable = design.variables[index];
    if (!variable) {
      return;
    }
    const usedBy = variableUsage(variable.name);
    if (usedBy.length) {
      els.saveStatus.textContent = `Cannot delete ${variable.name}: used by ${usedBy.length} element(s).`;
      return;
    }
    design.variables.splice(index, 1);
    delete previewValuesCache[variable.name];
    refreshVariableUi();
    els.saveStatus.textContent = `Deleted variable ${variable.name}.`;
  }

  function populateVariableSelect(select, selected) {
    const current = selected || select.value;
    select.innerHTML = '<option value="">Choose variable…</option>';
    (design.variables || []).forEach((variable) => {
      const option = document.createElement("option");
      option.value = variable.name;
      const kind = variable.computed ? "computed" : "input";
      option.textContent = variable.label
        ? `${variable.label} (${variable.name}) · ${kind}`
        : `${variable.name} · ${kind}`;
      select.appendChild(option);
    });
    select.value = current;
    if (current && !select.value) {
      const custom = document.createElement("option");
      custom.value = current;
      custom.textContent = `${current} (custom)`;
      select.appendChild(custom);
      select.value = current;
    }
  }

  function setTypeBadge(type) {
    els.propTypeLabel.textContent = typeLabel(type);
    els.propTypeLabel.className = "element-type-badge";
    if (type) {
      els.propTypeLabel.classList.add(`type-${type}`);
    }
  }

  function uid(prefix) {
    return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function getElement(id) {
    return design.elements.find((el) => el.id === id);
  }

  function selectedElement() {
    return selectedId ? getElement(selectedId) : null;
  }

  function syncSetupFromInputs() {
    design.setup.label_width_mm = parseFloat(els.labelWidth.value) || 75;
    design.setup.label_length_mm = parseFloat(els.labelHeight.value) || 50;
    design.name = els.designName.value.trim() || "Untitled";
  }

  function syncSetupToInputs() {
    els.labelWidth.value = design.setup.label_width_mm;
    els.labelHeight.value = design.setup.label_length_mm;
    els.designName.value = design.name;
  }

  function elementSummary(el) {
    if (el.type === "text") {
      return el.content || "(empty)";
    }
    if (el.type === "dynamic_text") {
      return el.variable ? `{${el.variable}}` : "(no variable)";
    }
    if (el.type === "qr") {
      return el.variable ? `{${el.variable}}` : el.content || "(empty)";
    }
    if (el.type === "image") {
      return el.image_data ? "Image loaded" : "No image";
    }
    return `${el.width_mm}×${el.height_mm} mm`;
  }

  function renderElementList() {
    els.elementList.innerHTML = "";
    design.elements.forEach((el) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = el.id === selectedId ? "selected" : "";
      btn.innerHTML = `<strong>${typeLabel(el.type)}</strong> <span class="element-meta">${el.id} · ${elementSummary(el)}</span>`;
      btn.addEventListener("click", () => selectElement(el.id));
      li.appendChild(btn);
      els.elementList.appendChild(li);
    });
  }

  function previewVariableValues() {
    const values = {};
    els.previewValuesForm.querySelectorAll("input[data-var-name]").forEach((input) => {
      values[input.dataset.varName] = input.value;
    });
    return values;
  }

  function hideTypeProps() {
    els.propsTextStatic.hidden = true;
    els.propsTextDynamic.hidden = true;
    els.propsQr.hidden = true;
    els.propsImage.hidden = true;
    els.propsBox.hidden = true;
  }

  function renderProperties() {
    const el = selectedElement();
    if (!el) {
      els.noSelection.hidden = false;
      els.propertiesForm.hidden = true;
      return;
    }

    els.noSelection.hidden = true;
    els.propertiesForm.hidden = false;
    hideTypeProps();

    els.propId.value = el.id;
    setTypeBadge(el.type);
    els.propX.value = el.x_mm;
    els.propY.value = el.y_mm;
    els.propWidth.value = el.width_mm;
    els.propHeight.value = el.height_mm;
    els.propAnchor.value = el.anchor || "top-left";

    if (el.type === "text") {
      els.propsTextStatic.hidden = false;
      els.propContent.value = el.content || "";
      els.propFont.value = el.font_size_pt || 10;
      els.propLineSpacing.value = el.line_spacing_mm || "";
      els.propAlign.value = el.alignment || "left";
      els.propBold.checked = !!el.bold;
    } else if (el.type === "dynamic_text") {
      els.propsTextDynamic.hidden = false;
      populateVariableSelect(els.propVariable, el.variable || "");
      els.propFontDynamic.value = el.font_size_pt || 10;
      els.propLineSpacingDynamic.value = el.line_spacing_mm || "";
      els.propAlignDynamic.value = el.alignment || "left";
      els.propBoldDynamic.checked = !!el.bold;
    } else if (el.type === "qr") {
      els.propsQr.hidden = false;
      populateVariableSelect(els.propQrVariable, el.variable || "");
    } else if (el.type === "image") {
      els.propsImage.hidden = false;
    } else if (el.type === "box") {
      els.propsBox.hidden = false;
      els.propBorder.value = el.border_width ?? 1;
      els.propFill.checked = !!el.fill;
    }
  }

  function bboxTopLeft(el) {
    const anchor = el.anchor || "top-left";
    const [ox, oy] = ANCHOR_OFFSETS[anchor] || [0, 0];
    return {
      x: el.x_mm + ox * el.width_mm,
      y: el.y_mm + oy * el.height_mm,
    };
  }

  function roundMm(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  function placeElementTopLeft(el, x, y) {
    const anchor = el.anchor || "top-left";
    const [ox, oy] = ANCHOR_OFFSETS[anchor] || [0, 0];
    el.x_mm = roundMm(x - ox * el.width_mm);
    el.y_mm = roundMm(y - oy * el.height_mm);
  }

  function labelScale() {
    const img = els.previewImage;
    const labelW = design.setup.label_width_mm;
    const labelH = design.setup.label_length_mm;
    return {
      labelW,
      labelH,
      scaleX: img.clientWidth / labelW,
      scaleY: img.clientHeight / labelH,
      widthPx: img.clientWidth,
      heightPx: img.clientHeight,
    };
  }

  function dedupeMm(values) {
    const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
    const out = [];
    sorted.forEach((value) => {
      if (!out.length || Math.abs(value - out[out.length - 1]) > 0.05) {
        out.push(value);
      }
    });
    return out;
  }

  function snapTargets(movingId) {
    const labelW = design.setup.label_width_mm;
    const labelH = design.setup.label_length_mm;
    const xs = [0, labelW / 2, labelW];
    const ys = [0, labelH / 2, labelH];
    design.elements.forEach((other) => {
      if (other.id === movingId) {
        return;
      }
      const topLeft = bboxTopLeft(other);
      xs.push(topLeft.x, topLeft.x + other.width_mm / 2, topLeft.x + other.width_mm);
      ys.push(topLeft.y, topLeft.y + other.height_mm / 2, topLeft.y + other.height_mm);
    });
    return { xs: dedupeMm(xs), ys: dedupeMm(ys) };
  }

  function nearestOnAxis(edges, targets, maxDist) {
    let best = null;
    edges.forEach((edge) => {
      targets.forEach((target) => {
        const delta = target - edge;
        const dist = Math.abs(delta);
        if (dist <= maxDist && (!best || dist < best.dist)) {
          best = { delta, target, dist };
        }
      });
    });
    return best;
  }

  function snapTopLeft(el, x, y) {
    const scale = labelScale();
    const snapX = 8 / scale.scaleX;
    const snapY = 8 / scale.scaleY;
    const showX = 14 / scale.scaleX;
    const showY = 14 / scale.scaleY;
    const targets = snapTargets(el.id);
    const xHit = nearestOnAxis([x, x + el.width_mm / 2, x + el.width_mm], targets.xs, showX);
    const yHit = nearestOnAxis([y, y + el.height_mm / 2, y + el.height_mm], targets.ys, showY);
    const xSnap = !!(xHit && xHit.dist <= snapX);
    const ySnap = !!(yHit && yHit.dist <= snapY);
    return {
      x: x + (xSnap ? xHit.delta : 0),
      y: y + (ySnap ? yHit.delta : 0),
      guideX: xHit ? xHit.target : null,
      guideY: yHit ? yHit.target : null,
      xActive: xSnap,
      yActive: ySnap,
    };
  }

  function syncPositionInputs(el) {
    els.propX.value = el.x_mm;
    els.propY.value = el.y_mm;
  }

  function updateMoveHint() {
    if (!els.moveHint) {
      return;
    }
    if (!moveMode) {
      els.moveHint.textContent = "Move: select a field, then drag or use arrow keys.";
      return;
    }
    els.moveHint.textContent = selectedId
      ? "Drag or use arrow keys (Shift: 0.1 mm). Hold Shift while dragging to skip snap. ⌘Z undoes."
      : "Click a field to select it, then drag or use arrow keys. ⌘Z undoes.";
  }

  function setMoveMode(on) {
    const next = !!on && !!design;
    if (!next) {
      endDrag(false);
      snapGuides = { x: null, y: null, xActive: false, yActive: false };
    }
    moveMode = next;
    els.btnMove.classList.toggle("is-active", moveMode);
    els.btnMove.setAttribute("aria-pressed", moveMode ? "true" : "false");
    els.overlay.classList.toggle("move-mode", moveMode);
    updateMoveHint();
    if (design) {
      renderOverlay();
    }
  }

  function isFieldEditor(target) {
    const tag = target && target.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || !!(target && target.isContentEditable);
  }

  function pushMoveUndo(entry) {
    const last = moveHistory[moveHistory.length - 1];
    if (last && last.id === entry.id && last.x_mm === entry.x_mm && last.y_mm === entry.y_mm) {
      return;
    }
    moveHistory.push(entry);
    if (moveHistory.length > 40) {
      moveHistory.shift();
    }
  }

  function commitNudgeUndo() {
    if (!nudgeUndo) {
      return;
    }
    clearTimeout(nudgeUndo.timer);
    const entry = nudgeUndo;
    nudgeUndo = null;
    const el = design && getElement(entry.id);
    if (el && (el.x_mm !== entry.x_mm || el.y_mm !== entry.y_mm)) {
      pushMoveUndo({ id: entry.id, x_mm: entry.x_mm, y_mm: entry.y_mm });
    }
  }

  function noteNudgeUndo(el) {
    if (!nudgeUndo || nudgeUndo.id !== el.id) {
      commitNudgeUndo();
      nudgeUndo = { id: el.id, x_mm: el.x_mm, y_mm: el.y_mm, timer: null };
    }
    clearTimeout(nudgeUndo.timer);
    nudgeUndo.timer = setTimeout(commitNudgeUndo, 500);
  }

  function clearMoveHistory() {
    if (nudgeUndo) {
      clearTimeout(nudgeUndo.timer);
    }
    nudgeUndo = null;
    moveHistory = [];
  }

  function restoreMove(entry) {
    const el = getElement(entry.id);
    if (!el) {
      return false;
    }
    el.x_mm = entry.x_mm;
    el.y_mm = entry.y_mm;
    selectElement(el.id);
    schedulePreview();
    return true;
  }

  function undoMove(event) {
    if (event.key.toLowerCase() !== "z" || event.shiftKey || event.altKey) {
      return false;
    }
    if (!(event.metaKey || event.ctrlKey)) {
      return false;
    }
    if (!design || !els.designMenu.hidden || drag || isFieldEditor(event.target)) {
      return false;
    }
    if (nudgeUndo) {
      const entry = { id: nudgeUndo.id, x_mm: nudgeUndo.x_mm, y_mm: nudgeUndo.y_mm };
      clearTimeout(nudgeUndo.timer);
      nudgeUndo = null;
      event.preventDefault();
      restoreMove(entry);
      return true;
    }
    while (moveHistory.length) {
      const entry = moveHistory.pop();
      event.preventDefault();
      if (restoreMove(entry)) {
        return true;
      }
    }
    return false;
  }

  function beginDrag(el, event) {
    commitNudgeUndo();
    const topLeft = bboxTopLeft(el);
    drag = {
      id: el.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: topLeft.x,
      originY: topLeft.y,
      originXMM: el.x_mm,
      originYMM: el.y_mm,
      moved: false,
    };
    document.addEventListener("pointermove", onDragMove);
    document.addEventListener("pointerup", onDragEnd);
    document.addEventListener("pointercancel", onDragEnd);
  }

  function onDragMove(event) {
    if (!drag || event.pointerId !== drag.pointerId) {
      return;
    }
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 3) {
      return;
    }
    const el = getElement(drag.id);
    const img = els.previewImage;
    if (!el || !img.clientWidth || !img.clientHeight) {
      return;
    }
    drag.moved = true;
    els.canvasWrap.classList.add("is-moving");
    document.body.classList.add("is-field-moving");
    const scale = labelScale();
    let x = drag.originX + dx / scale.scaleX;
    let y = drag.originY + dy / scale.scaleY;
    if (event.shiftKey) {
      snapGuides = { x: null, y: null, xActive: false, yActive: false };
    } else {
      const snapped = snapTopLeft(el, x, y);
      x = snapped.x;
      y = snapped.y;
      snapGuides = {
        x: snapped.guideX,
        y: snapped.guideY,
        xActive: snapped.xActive,
        yActive: snapped.yActive,
      };
    }
    placeElementTopLeft(el, x, y);
    syncPositionInputs(el);
    renderOverlay();
    schedulePreview();
  }

  function endDrag(refresh) {
    const finished = drag;
    const moved = !!(finished && finished.moved);
    drag = null;
    document.removeEventListener("pointermove", onDragMove);
    document.removeEventListener("pointerup", onDragEnd);
    document.removeEventListener("pointercancel", onDragEnd);
    if (els.canvasWrap) {
      els.canvasWrap.classList.remove("is-moving");
    }
    document.body.classList.remove("is-field-moving");
    snapGuides = { x: null, y: null, xActive: false, yActive: false };
    if (!moved || !design || !finished) {
      return;
    }
    const el = getElement(finished.id);
    if (el && (el.x_mm !== finished.originXMM || el.y_mm !== finished.originYMM)) {
      pushMoveUndo({ id: finished.id, x_mm: finished.originXMM, y_mm: finished.originYMM });
    }
    renderOverlay();
    if (refresh === false) {
      schedulePreview();
    } else {
      updatePreview();
    }
  }

  function onDragEnd(event) {
    if (drag && event.pointerId !== drag.pointerId) {
      return;
    }
    endDrag(true);
  }

  function nudgeSelected(event) {
    const dirs = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const dir = dirs[event.key];
    if (!dir || !moveMode || !design || !selectedId || drag) {
      return;
    }
    if (!els.designMenu.hidden) {
      return;
    }
    if (isFieldEditor(event.target)) {
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    const el = selectedElement();
    if (!el) {
      return;
    }
    event.preventDefault();
    noteNudgeUndo(el);
    const step = event.shiftKey ? 0.1 : 0.5;
    const topLeft = bboxTopLeft(el);
    placeElementTopLeft(el, topLeft.x + dir[0] * step, topLeft.y + dir[1] * step);
    syncPositionInputs(el);
    renderOverlay();
    schedulePreview();
  }

  function releaseFieldFocus() {
    const active = document.activeElement;
    if (!active) {
      return;
    }
    const tag = active.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      active.blur();
    }
  }

  function onOverlayPointerDown(event, el) {
    if (event.button !== 0 || drag) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    releaseFieldFocus();
    if (!moveMode || el.id !== selectedId) {
      selectElement(el.id);
      return;
    }
    beginDrag(el, event);
  }

  function addConstructionLine(axis, mm, scale, active, near) {
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    if (axis === "x") {
      const px = mm * scale.scaleX;
      line.setAttribute("x1", px);
      line.setAttribute("x2", px);
      line.setAttribute("y1", 0);
      line.setAttribute("y2", scale.heightPx);
    } else {
      const py = mm * scale.scaleY;
      line.setAttribute("y1", py);
      line.setAttribute("y2", py);
      line.setAttribute("x1", 0);
      line.setAttribute("x2", scale.widthPx);
    }
    line.classList.add("construction-line");
    if (active) {
      line.classList.add("construction-snap");
    } else if (near) {
      line.classList.add("construction-near");
    }
    els.overlay.appendChild(line);
  }

  function renderConstructionLines(scale) {
    if (!moveMode) {
      return;
    }
    const midX = scale.labelW / 2;
    const midY = scale.labelH / 2;
    const xIsCenter = snapGuides.x != null && Math.abs(snapGuides.x - midX) < 0.05;
    const yIsCenter = snapGuides.y != null && Math.abs(snapGuides.y - midY) < 0.05;
    addConstructionLine("x", midX, scale, xIsCenter && snapGuides.xActive, xIsCenter && !snapGuides.xActive);
    addConstructionLine("y", midY, scale, yIsCenter && snapGuides.yActive, yIsCenter && !snapGuides.yActive);
    if (snapGuides.x != null && !xIsCenter) {
      addConstructionLine("x", snapGuides.x, scale, snapGuides.xActive, !snapGuides.xActive);
    }
    if (snapGuides.y != null && !yIsCenter) {
      addConstructionLine("y", snapGuides.y, scale, snapGuides.yActive, !snapGuides.yActive);
    }
  }

  function renderOverlay() {
    const img = els.previewImage;
    if (!design || !img.complete || !img.naturalWidth) {
      return;
    }

    const scale = labelScale();
    els.overlay.setAttribute("width", scale.widthPx);
    els.overlay.setAttribute("height", scale.heightPx);
    els.overlay.setAttribute("viewBox", `0 0 ${scale.widthPx} ${scale.heightPx}`);
    els.overlay.style.width = `${scale.widthPx}px`;
    els.overlay.style.height = `${scale.heightPx}px`;
    els.overlay.classList.toggle("move-mode", moveMode);

    els.overlay.innerHTML = "";
    renderConstructionLines(scale);
    design.elements.forEach((el) => {
      const topLeft = bboxTopLeft(el);
      const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      rect.setAttribute("x", topLeft.x * scale.scaleX);
      rect.setAttribute("y", topLeft.y * scale.scaleY);
      rect.setAttribute("width", el.width_mm * scale.scaleX);
      rect.setAttribute("height", el.height_mm * scale.scaleY);
      rect.classList.add("overlay-rect");
      if (el.id === selectedId) {
        rect.classList.add("selected");
      }
      rect.dataset.id = el.id;
      rect.addEventListener("pointerdown", (event) => onOverlayPointerDown(event, el));

      const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
      label.setAttribute("x", topLeft.x * scale.scaleX + 4);
      label.setAttribute("y", topLeft.y * scale.scaleY + 12);
      label.classList.add("overlay-label");
      label.textContent = typeLabel(el.type);

      els.overlay.appendChild(rect);
      els.overlay.appendChild(label);
    });
  }

  function selectElement(id) {
    selectedId = id;
    renderElementList();
    renderProperties();
    updateMoveHint();
    renderOverlay();
  }

  function readLineSpacing(input) {
    const value = parseFloat(input.value);
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  function applyPropertiesFromForm() {
    syncSetupFromInputs();
    const el = selectedElement();
    if (!el) {
      schedulePreview();
      return;
    }

    const newId = els.propId.value.trim();
    if (newId && newId !== el.id) {
      if (design.elements.some((item) => item.id === newId && item.id !== el.id)) {
        els.saveStatus.textContent = "ID already in use.";
        return;
      }
      el.id = newId;
      selectedId = newId;
    }

    el.x_mm = parseFloat(els.propX.value) || 0;
    el.y_mm = parseFloat(els.propY.value) || 0;
    el.width_mm = Math.max(1, parseFloat(els.propWidth.value) || 1);
    el.height_mm = Math.max(1, parseFloat(els.propHeight.value) || 1);
    el.anchor = els.propAnchor.value;

    if (el.type === "text") {
      el.content = els.propContent.value;
      el.font_size_pt = parseFloat(els.propFont.value) || 10;
      el.line_spacing_mm = readLineSpacing(els.propLineSpacing);
      el.alignment = els.propAlign.value;
      el.bold = els.propBold.checked;
    } else if (el.type === "dynamic_text") {
      el.variable = els.propVariable.value.trim();
      el.font_size_pt = parseFloat(els.propFontDynamic.value) || 10;
      el.line_spacing_mm = readLineSpacing(els.propLineSpacingDynamic);
      el.alignment = els.propAlignDynamic.value;
      el.bold = els.propBoldDynamic.checked;
    } else if (el.type === "qr") {
      el.variable = els.propQrVariable.value.trim();
      delete el.content;
    } else if (el.type === "box") {
      el.border_width = parseFloat(els.propBorder.value) || 1;
      el.fill = els.propFill.checked;
    }

    renderElementList();
    renderOverlay();
    schedulePreview();
  }

  function addElement(type) {
    const base = {
      id: uid(type),
      type,
      x_mm: 5,
      y_mm: 5,
      width_mm: 20,
      height_mm: 8,
      anchor: "top-left",
    };

    if (type === "text") {
      Object.assign(base, {
        type: "text",
        content: "New text",
        font_size_pt: 10,
        line_spacing_mm: 0,
        alignment: "left",
        bold: false,
      });
    } else if (type === "text-dynamic") {
      Object.assign(base, {
        type: "dynamic_text",
        variable: "evse_id",
        font_size_pt: 10,
        line_spacing_mm: 0,
        alignment: "left",
        bold: false,
      });
    } else if (type === "qr") {
      Object.assign(base, {
        type: "qr",
        width_mm: 18,
        height_mm: 18,
        variable: "qr_url",
        content: "",
      });
    } else if (type === "image") {
      Object.assign(base, {
        type: "image",
        width_mm: 20,
        height_mm: 12,
        image_data: "",
      });
    } else if (type === "box") {
      Object.assign(base, {
        type: "box",
        width_mm: 30,
        height_mm: 15,
        border_width: 0.3,
        fill: false,
      });
    }

    design.elements.push(base);
    selectElement(base.id);
    schedulePreview();
  }

  async function updatePreview() {
    syncSetupFromInputs();
    syncVariablesFromCards();
    const requestId = ++previewRequest;
    els.previewStatus.textContent = "Updating preview…";

    try {
      const resp = await fetch("/designer/api/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          design,
          variables: previewVariableValues(),
        }),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error || "Preview failed");
      }
      if (requestId !== previewRequest) {
        return;
      }
      const blob = await resp.blob();
      els.previewImage.src = URL.createObjectURL(blob);
      els.previewStatus.textContent = "Preview";
    } catch (err) {
      els.previewStatus.textContent = err.message || "Preview failed";
    }
  }

  function schedulePreview(delay = 300) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(updatePreview, delay);
  }

  function rememberSavedName(previous, saved) {
    designNames = designNames.filter((item) => item !== previous && item !== saved);
    designNames.push(saved);
    designNames.sort((a, b) => a.localeCompare(b));
  }

  function openDesignDialog() {
    els.closeDesigns.hidden = !design;
    els.designMenu.hidden = false;
    refreshDesignList();
  }

  function closeDesignDialog() {
    if (!design) {
      return;
    }
    els.designMenu.hidden = true;
  }

  function renderDesignList() {
    els.designList.innerHTML = "";
    els.designListEmpty.hidden = designNames.length > 0;
    designNames.forEach((name) => {
      const li = document.createElement("li");
      li.className = "design-row";

      const title = document.createElement("span");
      title.className = "design-row-name";
      title.textContent = name;

      const actions = document.createElement("div");
      actions.className = "design-row-actions";

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "btn btn-primary btn-sm";
      editBtn.dataset.action = "edit";
      editBtn.dataset.name = name;
      editBtn.textContent = "Edit";

      const duplicateBtn = document.createElement("button");
      duplicateBtn.type = "button";
      duplicateBtn.className = "btn btn-secondary btn-sm";
      duplicateBtn.dataset.action = "duplicate";
      duplicateBtn.dataset.name = name;
      duplicateBtn.textContent = "Duplicate";

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "design-delete";
      deleteBtn.dataset.action = "delete";
      deleteBtn.dataset.name = name;
      deleteBtn.title = `Delete ${name}`;
      deleteBtn.setAttribute("aria-label", `Delete ${name}`);
      deleteBtn.textContent = "×";

      actions.append(editBtn, duplicateBtn, deleteBtn);
      li.append(title, actions);
      els.designList.appendChild(li);
    });
  }

  async function refreshDesignList() {
    els.menuStatus.textContent = "Loading designs…";
    try {
      const resp = await fetch("/designer/api/designs");
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || "Could not load designs.");
      }
      designNames = data.map((item) => item.name);
      renderDesignList();
      els.menuStatus.textContent = "";
    } catch (err) {
      els.menuStatus.textContent = err.message || "Could not load designs.";
    }
  }

  function enterEditor(nextDesign, opened, status) {
    endDrag(false);
    clearMoveHistory();
    snapGuides = { x: null, y: null, xActive: false, yActive: false };
    design = normalizeDesign(nextDesign);
    previewValuesCache = {};
    selectedId = design.elements[0]?.id || null;
    openedName = opened;
    closeDesignDialog();
    syncSetupToInputs();
    renderElementList();
    renderVariablesList();
    renderPreviewValuesForm();
    renderProperties();
    updateMoveHint();
    schedulePreview();
    markClean();
    els.saveStatus.textContent = status;
  }

  function startNewDesign() {
    if (!confirmReplaceDesign()) {
      return;
    }
    const next = blankDesign();
    next.name = uniqueDesignName("Untitled", new Set(designNames));
    enterEditor(next, null, "New design. Save to keep it.");
  }

  async function saveDesign() {
    syncSetupFromInputs();
    syncVariablesFromCards();
    const name = sanitizeDesignName(els.designName.value);
    if (!name) {
      els.saveStatus.textContent = "Enter a design name using letters, numbers, _ or -.";
      els.designName.focus();
      return;
    }
    els.designName.value = name;
    design.name = name;

    if (designNames.includes(name) && name !== openedName) {
      const replace = window.confirm(`A design named “${name}” already exists. Replace it?`);
      if (!replace) {
        return;
      }
    }

    const previous = openedName;
    els.saveStatus.textContent = "Saving…";
    try {
      const resp = await fetch(`/designer/api/designs/${encodeURIComponent(name)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...design, previous_name: previous || "" }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || "Save failed");
      }

      openedName = data.name || name;
      design.name = openedName;
      els.designName.value = openedName;
      rememberSavedName(previous, openedName);
      markClean();
      els.saveStatus.textContent = previous && previous !== openedName
        ? `Renamed to ${openedName}.`
        : "Saved.";
    } catch (err) {
      els.saveStatus.textContent = err.message || "Save failed";
    }
  }

  async function loadDesign(name) {
    if (!name || !confirmReplaceDesign()) {
      return;
    }
    els.menuStatus.textContent = `Opening ${name}…`;
    try {
      const resp = await fetch(`/designer/api/designs/${encodeURIComponent(name)}`);
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || "Load failed");
      }
      els.menuStatus.textContent = "";
      enterEditor(data, name, `Editing ${name}.`);
    } catch (err) {
      els.menuStatus.textContent = err.message || "Load failed";
    }
  }

  async function duplicateDesign(name) {
    if (menuBusy || !confirmReplaceDesign()) {
      return;
    }
    menuBusy = true;
    els.menuStatus.textContent = `Duplicating ${name}…`;
    try {
      const resp = await fetch(`/designer/api/designs/${encodeURIComponent(name)}`);
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || "Could not duplicate design.");
      }
      const copyName = uniqueDesignName(`${sanitizeDesignName(name)}_copy`, new Set(designNames));
      const copy = normalizeDesign(data);
      copy.name = copyName;
      const saveResp = await fetch(`/designer/api/designs/${encodeURIComponent(copyName)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(copy),
      });
      const saved = await saveResp.json();
      if (!saveResp.ok) {
        throw new Error(saved.error || "Could not duplicate design.");
      }
      const savedName = saved.name || copyName;
      rememberSavedName(null, savedName);
      els.menuStatus.textContent = "";
      enterEditor(copy, savedName, `Duplicated as ${savedName}.`);
    } catch (err) {
      els.menuStatus.textContent = err.message || "Could not duplicate design.";
    } finally {
      menuBusy = false;
    }
  }

  async function deleteDesign(name) {
    if (menuBusy) {
      return;
    }
    const remove = window.confirm(`Delete “${name}”? This cannot be undone.`);
    if (!remove) {
      return;
    }
    menuBusy = true;
    els.menuStatus.textContent = `Deleting ${name}…`;
    try {
      const resp = await fetch(`/designer/api/designs/${encodeURIComponent(name)}`, {
        method: "DELETE",
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.error || "Could not delete design.");
      }
      designNames = designNames.filter((item) => item !== name);
      if (openedName === name) {
        openedName = null;
        cleanSnapshot = "";
        els.saveStatus.textContent = `Deleted ${name}. Save to keep this copy.`;
      }
      renderDesignList();
      els.menuStatus.textContent = `Deleted ${name}.`;
    } catch (err) {
      els.menuStatus.textContent = err.message || "Could not delete design.";
    } finally {
      menuBusy = false;
    }
  }

  function bindEvents() {
    document.getElementById("btn-new-design").addEventListener("click", startNewDesign);
    document.getElementById("btn-designs").addEventListener("click", openDesignDialog);
    document.getElementById("btn-save").addEventListener("click", saveDesign);
    els.designMenu.addEventListener("click", (event) => {
      if (event.target.closest("[data-close-dialog]")) {
        closeDesignDialog();
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        if (!els.designMenu.hidden) {
          closeDesignDialog();
          return;
        }
        if (moveMode) {
          setMoveMode(false);
        }
        return;
      }
      if (undoMove(event)) {
        return;
      }
      nudgeSelected(event);
    });
    if (els.btnMove) {
      els.btnMove.addEventListener("click", () => {
        if (!design) {
          return;
        }
        setMoveMode(!moveMode);
      });
    }
    els.designList.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-action]");
      if (!button || menuBusy) {
        return;
      }
      const name = button.dataset.name;
      if (button.dataset.action === "edit") {
        loadDesign(name);
      } else if (button.dataset.action === "duplicate") {
        duplicateDesign(name);
      } else if (button.dataset.action === "delete") {
        deleteDesign(name);
      }
    });
    document.getElementById("btn-add-variable").addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      addVariable();
    });
    document.getElementById("btn-delete").addEventListener("click", () => {
      if (!selectedId) {
        return;
      }
      design.elements = design.elements.filter((el) => el.id !== selectedId);
      selectedId = design.elements[0]?.id || null;
      renderElementList();
      renderProperties();
      schedulePreview();
    });

    document.querySelectorAll("[data-add]").forEach((btn) => {
      btn.addEventListener("click", () => addElement(btn.dataset.add));
    });

    [
      els.labelWidth,
      els.labelHeight,
      els.designName,
      els.propId,
      els.propX,
      els.propY,
      els.propWidth,
      els.propHeight,
      els.propAnchor,
      els.propContent,
      els.propFont,
      els.propLineSpacing,
      els.propAlign,
      els.propBold,
      els.propVariable,
      els.propFontDynamic,
      els.propLineSpacingDynamic,
      els.propAlignDynamic,
      els.propBoldDynamic,
      els.propQrVariable,
      els.propBorder,
      els.propFill,
    ].forEach((input) => {
      input.addEventListener("input", applyPropertiesFromForm);
      input.addEventListener("change", applyPropertiesFromForm);
    });

    els.propImageFile.addEventListener("change", () => {
      const el = selectedElement();
      const file = els.propImageFile.files?.[0];
      if (!el || el.type !== "image" || !file) {
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        el.image_data = reader.result;
        renderElementList();
        schedulePreview();
      };
      reader.readAsDataURL(file);
    });

    els.previewImage.addEventListener("load", renderOverlay);
    window.addEventListener("resize", renderOverlay);
  }

  function init() {
    bindEvents();
    openDesignDialog();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
