const {
  Plugin,
  PluginSettingTab,
  Setting,
  Notice,
  MarkdownRenderChild,
  MarkdownView,
} = require("obsidian");
const cmView = require("@codemirror/view");
const cmState = require("@codemirror/state");

const showPanel = cmView.showPanel;
const ViewPlugin = cmView.ViewPlugin;
const layer = cmView.layer;
const RectangleMarker = cmView.RectangleMarker;
const StateField = cmState.StateField;
const StateEffect = cmState.StateEffect;

const DAY_MS = 86400000;
const TARGET_DAY_PX = 28;
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const MONTH_INDEX = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

const DEFAULT_SETTINGS = { enabled: true };

const setViewEffect = StateEffect.define();
const setHoverEffect = StateEffect.define();

const trackedViews = new Set();
let activePlugin = null;

function toISO(year, monthIndex, day) {
  const y = String(year);
  const m = String(monthIndex + 1).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function isValidISODate(iso) {
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function parseFriendlyDate(token) {
  const m = String(token).match(/^(\d{1,2})([A-Za-z]{3})(\d{4}|\d{2})?$/);
  if (!m) return null;
  const day = Number(m[1]);
  const mon = MONTH_INDEX[m[2].toLowerCase()];
  if (mon == null || day < 1 || day > 31) return null;

  let year;
  let yearExplicit = false;
  if (m[3]) {
    yearExplicit = true;
    year = Number(m[3]);
    if (m[3].length === 2) year += 2000;
  } else {
    year = new Date().getFullYear();
  }

  const dt = new Date(Date.UTC(year, mon, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== mon ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return { iso: toISO(year, mon, day), yearExplicit };
}

function isDoneLine(line) {
  return /~~.+~~/.test(line) || /^\s*[-*+]\s+\[[xX]\]/.test(line);
}

function isDonePreviewEl(el) {
  if (el.querySelector("del, s")) return true;
  if (el.querySelector('input[type="checkbox"]:checked')) return true;
  return isDoneLine(el.textContent || "");
}

function parseRange(line) {
  const text = String(line);

  const friendlyStart = text.match(
    /@(\d{1,2}[A-Za-z]{3}(?:\d{4}|\d{2})?)(?![\dA-Za-z])/,
  );
  if (friendlyStart) {
    const startParsed = parseFriendlyDate(friendlyStart[1]);
    if (!startParsed) return null;

    const after = text.slice(
      friendlyStart.index + friendlyStart[0].length,
    );
    if (after.startsWith("->")) {
      const endMatch = after
        .slice(2)
        .match(/^(\d{1,2}[A-Za-z]{3}(?:\d{4}|\d{2})?)(?![\dA-Za-z])/);
      if (!endMatch) return null;
      const endParsed = parseFriendlyDate(endMatch[1]);
      if (!endParsed) return null;

      let end = endParsed.iso;
      if (end < startParsed.iso) {
        if (!startParsed.yearExplicit && !endParsed.yearExplicit) {
          const parts = end.split("-");
          end = `${Number(parts[0]) + 1}-${parts[1]}-${parts[2]}`;
        } else {
          return null;
        }
      }
      const afterEnd = after.slice(2 + endMatch[0].length);
      if (afterEnd.startsWith("->") || afterEnd.startsWith("..")) return null;
      return {
        start: startParsed.iso,
        end,
        done: isDoneLine(text),
      };
    }

    return {
      start: startParsed.iso,
      end: startParsed.iso,
      done: isDoneLine(text),
    };
  }

  const isoStart = text.match(/@(\d{4}-\d{2}-\d{2})(?![\dA-Za-z])/);
  if (!isoStart) return null;
  if (!isValidISODate(isoStart[1])) return null;

  const afterIso = text.slice(isoStart.index + isoStart[0].length);
  if (afterIso.startsWith("..")) {
    const endMatch = afterIso
      .slice(2)
      .match(/^(\d{4}-\d{2}-\d{2})(?![\dA-Za-z])/);
    if (!endMatch) return null;
    if (!isValidISODate(endMatch[1])) return null;
    if (endMatch[1] < isoStart[1]) return null;
    const afterEnd = afterIso.slice(2 + endMatch[0].length);
    if (afterEnd.startsWith("->") || afterEnd.startsWith("..")) return null;
    return {
      start: isoStart[1],
      end: endMatch[1],
      done: isDoneLine(text),
    };
  }

  return {
    start: isoStart[1],
    end: isoStart[1],
    done: isDoneLine(text),
  };
}

const viewField = StateField.define({
  create() {
    return { offset: 0, dayPx: TARGET_DAY_PX, windowDays: 21, gutterPx: 0 };
  },
  update(value, tr) {
    let next = value;
    for (const e of tr.effects) {
      if (e.is(setViewEffect)) next = Object.assign({}, next, e.value);
    }
    return next;
  },
});

const hoverField = StateField.define({
  create() {
    return null;
  },
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setHoverEffect)) return e.value;
    }
    return value;
  },
});

function todayISO() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseDay(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function addDays(iso, n) {
  const t = parseDay(iso) + n * DAY_MS;
  const d = new Date(t);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function daysBetweenFrac(a, b) {
  return (parseDay(b) - parseDay(a)) / DAY_MS;
}

function monthFlag(iso) {
  const d = new Date(parseDay(iso));
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function dayNumber(iso) {
  return String(new Date(parseDay(iso)).getUTCDate());
}

function isMonthStart(iso) {
  return new Date(parseDay(iso)).getUTCDate() === 1;
}

function dayLeftPx(iso, today, offset, dayPx, windowDays) {
  const half = (windowDays - 1) / 2;
  return (daysBetweenFrac(today, iso) - offset + half) * dayPx;
}

function clipBar(range, today, offset, dayPx, windowDays) {
  const windowWidth = windowDays * dayPx;
  let left = dayLeftPx(range.start, today, offset, dayPx, windowDays);
  let right = dayLeftPx(range.end, today, offset, dayPx, windowDays) + dayPx;
  if (right <= 0 || left >= windowWidth) return null;
  left = Math.max(0, left);
  right = Math.min(windowWidth, right);
  const width = right - left;
  if (width <= 0) return null;
  return {
    left,
    width,
    active: !range.done && range.start <= today && range.end >= today,
    past: range.end < today,
    done: !!range.done,
  };
}

function eachBar(state, fn) {
  const { offset, dayPx, windowDays } = state.field(viewField);
  const today = todayISO();
  const doc = state.doc;
  for (let i = 1; i <= doc.lines; i++) {
    const line = doc.line(i);
    const range = parseRange(line.text);
    if (!range) continue;
    const bar = clipBar(range, today, offset, dayPx, windowDays);
    if (!bar) continue;
    fn(line, bar);
  }
}

function msUntilNextLocalMidnight() {
  const now = new Date();
  const next = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    0,
    50,
  );
  return Math.max(1000, next.getTime() - now.getTime());
}

function refreshTrackedViews() {
  for (const v of trackedViews) {
    try {
      v.dispatch({ effects: setViewEffect.of({}) });
    } catch {}
  }
}

if (!ViewPlugin || typeof ViewPlugin.fromClass !== "function") {
  throw new Error("CodeMirror ViewPlugin is unavailable");
}
if (typeof layer !== "function" || typeof RectangleMarker !== "function") {
  throw new Error("CodeMirror layer API is unavailable");
}

function getLayerBase(view) {
  const rect = view.scrollDOM.getBoundingClientRect();
  const scaleX = view.scaleX || 1;
  const scaleY = view.scaleY || 1;
  return {
    left: rect.left - view.scrollDOM.scrollLeft * scaleX,
    top: rect.top - view.scrollDOM.scrollTop * scaleY,
  };
}

function contentOriginX(view) {
  const base = getLayerBase(view);
  const contentRect = view.contentDOM.getBoundingClientRect();
  const lineElt = view.contentDOM.querySelector(".cm-line");
  let pad = 0;
  if (lineElt) {
    const ls = getComputedStyle(lineElt);
    pad =
      (parseInt(ls.paddingLeft, 10) || 0) +
      Math.min(0, parseInt(ls.textIndent, 10) || 0);
  } else {
    pad = parseFloat(getComputedStyle(view.contentDOM).paddingLeft) || 0;
  }
  return contentRect.left + pad - base.left;
}

function underlayMarkers(view) {
  const markers = [];
  const { offset, dayPx, windowDays } = view.state.field(viewField);
  const today = todayISO();
  const windowWidth = windowDays * dayPx;
  const originX = contentOriginX(view);
  const base = getLayerBase(view);
  const todayCenter = Math.round(
    dayLeftPx(today, today, offset, dayPx, windowDays) + dayPx / 2,
  );

  if (todayCenter >= 0 && todayCenter <= windowWidth) {
    markers.push(
      new RectangleMarker(
        "tu-today-guide",
        originX + todayCenter,
        0,
        1,
        view.contentHeight,
      ),
    );
  }

  const hover = view.state.field(hoverField);
  if (
    hover &&
    hover.width > 0 &&
    hover.left + hover.width > 0 &&
    hover.left < windowWidth
  ) {
    markers.push(
      new RectangleMarker(
        "tu-hover-guide",
        originX + Math.round(hover.left),
        0,
        Math.round(hover.width),
        view.contentHeight,
      ),
    );
  }

  eachBar(view.state, (line, bar) => {
    let block;
    try {
      block = view.lineBlockAt(line.from);
    } catch (e) {
      return;
    }
    if (!block || block.height <= 0) return;

    let top = block.top;
    let height = block.height;
    const fromCoords = view.coordsAtPos(line.from, 1);
    const toPos = line.to > line.from ? line.to - 1 : line.from;
    const toCoords = view.coordsAtPos(toPos, -1);
    if (fromCoords && toCoords) {
      top = fromCoords.top - base.top;
      height = Math.max(toCoords.bottom - fromCoords.top, 8);
    }

    const cls =
      "tu-bar" +
      (bar.done ? " is-done" : "") +
      (bar.active ? " is-active" : "") +
      (bar.past ? " is-past" : "");
    markers.push(
      new RectangleMarker(
        cls,
        originX + Math.round(bar.left),
        top + 2,
        Math.round(bar.width),
        Math.max(height - 4, 8),
      ),
    );
  });

  return markers;
}

const underlayLayer = layer({
  above: false,
  class: "tu-underlay-layer",
  update(update) {
    return (
      update.docChanged ||
      update.viewportChanged ||
      update.geometryChanged ||
      update.transactions.some((tr) =>
        tr.effects.some(
          (e) => e.is(setViewEffect) || e.is(setHoverEffect),
        ),
      )
    );
  },
  markers: underlayMarkers,
});

const trackViewsPlugin = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.view = view;
      trackedViews.add(view);
      const offset = activePlugin ? activePlugin.sharedOffset : 0;
      if (!offset) return;
      queueMicrotask(() => {
        if (!trackedViews.has(view)) return;
        try {
          view.dispatch({ effects: setViewEffect.of({ offset }) });
        } catch {}
      });
    }
    destroy() {
      trackedViews.delete(this.view);
    }
  },
);

function createRulerPanel(view) {
  const root = document.createElement("div");
  root.className = "tu-ruler";

  const controls = document.createElement("div");
  controls.className = "tu-ruler-controls";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.textContent = "←";
  backBtn.title = "Back one week";

  const todayBtn = document.createElement("button");
  todayBtn.type = "button";
  todayBtn.textContent = "Today";
  todayBtn.title = "Jump to today";

  const aheadBtn = document.createElement("button");
  aheadBtn.type = "button";
  aheadBtn.textContent = "→";
  aheadBtn.title = "Ahead one week";

  controls.appendChild(backBtn);
  controls.appendChild(todayBtn);
  controls.appendChild(aheadBtn);

  const track = document.createElement("div");
  track.className = "tu-ruler-track";
  const axis = document.createElement("div");
  axis.className = "tu-ruler-axis";
  const monthsEl = document.createElement("div");
  monthsEl.className = "tu-ruler-months";
  const daysEl = document.createElement("div");
  daysEl.className = "tu-ruler-days";
  const todayLine = document.createElement("div");
  todayLine.className = "tu-today-line";
  axis.appendChild(monthsEl);
  axis.appendChild(daysEl);
  axis.appendChild(todayLine);
  track.appendChild(axis);

  root.appendChild(track);
  root.appendChild(controls);

  let destroyed = false;
  let dispatchQueued = false;
  let pendingPartial = null;
  let pendingClearHover = false;

  function clearHover() {
    if (destroyed) return;
    try {
      view.dispatch({ effects: setHoverEffect.of(null) });
    } catch (e) {
      console.error("Timeline Underlay clearHover", e);
    }
  }

  function patchView(partial) {
    pendingPartial = Object.assign({}, pendingPartial || {}, partial);
    pendingClearHover = true;
    if (dispatchQueued) return;
    dispatchQueued = true;
    queueMicrotask(() => {
      dispatchQueued = false;
      if (destroyed) {
        pendingPartial = null;
        pendingClearHover = false;
        return;
      }
      const payload = pendingPartial;
      const clear = pendingClearHover;
      pendingPartial = null;
      pendingClearHover = false;
      const effects = [];
      if (payload) effects.push(setViewEffect.of(payload));
      if (clear) effects.push(setHoverEffect.of(null));
      if (!effects.length) return;
      try {
        view.dispatch({ effects });
      } catch (e) {
        console.error("Timeline Underlay dispatch", e);
      }
    });
  }

  function setOffset(next) {
    patchView({ offset: next });
    if (activePlugin) activePlugin.setSharedOffset(next, view);
  }

  function endDrag() {
    dragging = false;
  }

  backBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setOffset(view.state.field(viewField).offset - 7);
  });
  aheadBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setOffset(view.state.field(viewField).offset + 7);
  });
  todayBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setOffset(0);
  });

  let dragging = false;
  let startX = 0;
  let startOffset = 0;

  root.addEventListener("pointerdown", (e) => {
    if (e.target instanceof HTMLButtonElement) return;
    dragging = true;
    startX = e.clientX;
    startOffset = view.state.field(viewField).offset;
    root.setPointerCapture(e.pointerId);
  });
  root.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const { dayPx } = view.state.field(viewField);
    setOffset(startOffset + -(e.clientX - startX) / dayPx);
  });
  root.addEventListener("pointerup", endDrag);
  root.addEventListener("pointercancel", endDrag);
  root.addEventListener("lostpointercapture", endDrag);
  root.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const { dayPx, offset } = view.state.field(viewField);
      const pixels = e.deltaX !== 0 ? e.deltaX : e.deltaY;
      if (!pixels) return;
      setOffset(offset + pixels / dayPx);
    },
    { passive: false },
  );

  function readGutterPx() {
    try {
      const content = view.contentDOM;
      if (!content) return 0;
      const contentRect = content.getBoundingClientRect();
      const trackRect = track.getBoundingClientRect();
      const padLeft = parseFloat(getComputedStyle(content).paddingLeft) || 0;
      return Math.max(0, contentRect.left + padLeft - trackRect.left);
    } catch {
      return 0;
    }
  }

  function measureAndFit() {
    if (destroyed) return;
    try {
      const gutterPx = readGutterPx();
      axis.style.marginLeft = `${gutterPx}px`;
      axis.style.width = `calc(100% - ${gutterPx}px)`;

      const width = axis.clientWidth || Math.max(0, track.clientWidth - gutterPx);
      if (width < 40) return;
      const windowDays = Math.max(7, Math.round(width / TARGET_DAY_PX));
      const dayPx = width / windowDays;
      const cur = view.state.field(viewField);
      const prevGutter = cur.gutterPx || 0;
      if (
        Math.abs(cur.dayPx - dayPx) > 0.01 ||
        cur.windowDays !== windowDays ||
        Math.abs(prevGutter - gutterPx) > 0.5
      ) {
        patchView({ dayPx, windowDays, gutterPx });
      }
    } catch (e) {
      console.error("Timeline Underlay measureAndFit", e);
    }
  }

  const ro = new ResizeObserver(() => {
    if (destroyed) return;
    measureAndFit();
    render();
  });
  try {
    ro.observe(track);
    if (view.contentDOM) ro.observe(view.contentDOM);
  } catch {}

  function render() {
    if (destroyed) return;
    const { offset, dayPx, windowDays, gutterPx } = view.state.field(viewField);
    const g = gutterPx || readGutterPx();
    axis.style.marginLeft = `${g}px`;
    axis.style.width = `calc(100% - ${g}px)`;
    const today = todayISO();
    const half = (windowDays - 1) / 2;
    const startIndex = Math.floor(offset - half);
    const frac = offset - half - startIndex;
    const shiftPx = -frac * dayPx;

    while (monthsEl.firstChild) monthsEl.removeChild(monthsEl.firstChild);
    while (daysEl.firstChild) daysEl.removeChild(daysEl.firstChild);

    const pad = 1;
    for (let i = -pad; i < windowDays + pad; i++) {
      const iso = addDays(today, startIndex + i);
      const x = i * dayPx + shiftPx;
      const cell = document.createElement("div");
      const monthStart = isMonthStart(iso);
      cell.className =
        "tu-day" +
        (iso === today ? " is-today" : "") +
        (monthStart ? " is-month-start" : "");
      cell.style.left = `${x}px`;
      cell.style.width = `${dayPx}px`;
      cell.textContent = dayNumber(iso);
      cell.title = iso;
      cell.addEventListener("pointerenter", () => {
        if (destroyed) return;
        view.dispatch({
          effects: setHoverEffect.of({ left: x, width: dayPx }),
        });
      });
      daysEl.appendChild(cell);
    }

    axis.onpointerleave = () => {
      if (destroyed) return;
      clearHover();
    };

    let lastMonth = "";
    for (let i = -pad; i < windowDays + pad; i++) {
      const iso = addDays(today, startIndex + i);
      const key = iso.slice(0, 7);
      if (key === lastMonth) continue;
      lastMonth = key;
      const x = i * dayPx + shiftPx;
      if (x >= windowDays * dayPx) continue;
      const flag = document.createElement("div");
      flag.className = "tu-month-flag";
      flag.textContent = monthFlag(iso);
      flag.style.left = `${Math.max(0, x)}px`;
      monthsEl.appendChild(flag);
    }

    const todayCenter = Math.round(
      dayLeftPx(today, today, offset, dayPx, windowDays) + dayPx / 2,
    );
    const visible =
      todayCenter >= 0 && todayCenter <= windowDays * dayPx;
    todayLine.style.left = `${todayCenter}px`;
    todayLine.style.display = visible ? "block" : "none";
  }

  let lastToday = todayISO();

  requestAnimationFrame(() => {
    if (destroyed) return;
    measureAndFit();
    render();
  });

  return {
    top: true,
    dom: root,
    update(update) {
      if (destroyed) return;
      const today = todayISO();
      const dayRolled = today !== lastToday;
      if (dayRolled) lastToday = today;

      if (update.geometryChanged || dayRolled) {
        queueMicrotask(() => {
          if (destroyed) return;
          measureAndFit();
          render();
        });
        return;
      }

      const hoverOnly = update.transactions.some((tr) =>
        tr.effects.some((e) => e.is(setHoverEffect)),
      );
      const viewChanged = update.transactions.some((tr) =>
        tr.effects.some((e) => e.is(setViewEffect)),
      );
      if (hoverOnly && !update.docChanged && !viewChanged) return;

      if (update.docChanged || viewChanged) {
        render();
      }
    },
    destroy() {
      destroyed = true;
      pendingPartial = null;
      pendingClearHover = false;
      ro.disconnect();
    },
  };
}

const rulerPanel = showPanel.of(createRulerPanel);

const ACTIVE_EXT = [
  viewField,
  hoverField,
  underlayLayer,
  trackViewsPlugin,
  rulerPanel,
];

const PREVIEW_BLOCK_SELECTOR = "p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote > p";

function fitTimeline(widthPx, offset) {
  const windowDays = Math.max(7, Math.round(widthPx / TARGET_DAY_PX));
  const dayPx = widthPx / windowDays;
  return { offset, dayPx, windowDays };
}

class PreviewBarChild extends MarkdownRenderChild {
  constructor(plugin, el, range) {
    super(el);
    this.plugin = plugin;
    this.range = range;
    this.barEl = null;
  }

  previewSizer() {
    return (
      this.containerEl.closest(".markdown-preview-sizer") ||
      this.containerEl.closest(".markdown-preview-view") ||
      this.containerEl
    );
  }

  onload() {
    this.barEl = document.createElement("div");
    this.barEl.className = "tu-bar tu-preview-bar";
    this.barEl.setAttribute("aria-hidden", "true");
    const sizer = this.previewSizer();
    if (getComputedStyle(sizer).position === "static") {
      sizer.style.position = "relative";
    }
    // Mount on sizer — not the indented block — so bar.left matches the ruler.
    sizer.appendChild(this.barEl);
    this.plugin.previewBars.add(this);
    this.redraw();
  }

  onunload() {
    this.plugin.previewBars.delete(this);
    if (this.barEl) this.barEl.remove();
  }

  redraw() {
    if (!this.barEl || !this.plugin.settings.enabled) {
      if (this.barEl) this.barEl.style.display = "none";
      return;
    }
    const sizer = this.previewSizer();
    if (this.barEl.parentElement !== sizer) {
      if (getComputedStyle(sizer).position === "static") {
        sizer.style.position = "relative";
      }
      sizer.appendChild(this.barEl);
    }
    const width = Math.max(sizer.clientWidth || 0, 40);
    const tl = fitTimeline(width, this.plugin.sharedOffset);
    const bar = clipBar(
      this.range,
      todayISO(),
      tl.offset,
      tl.dayPx,
      tl.windowDays,
    );
    if (!bar) {
      this.barEl.style.display = "none";
      return;
    }

    const sizerRect = sizer.getBoundingClientRect();
    const blockRect = this.containerEl.getBoundingClientRect();
    const top = blockRect.top - sizerRect.top;
    const height = Math.max(blockRect.height, 8);

    this.barEl.style.display = "block";
    this.barEl.style.left = `${Math.round(bar.left)}px`;
    this.barEl.style.width = `${Math.round(bar.width)}px`;
    this.barEl.style.top = `${Math.round(top + 2)}px`;
    this.barEl.style.height = `${Math.round(Math.max(height - 4, 8))}px`;
    this.barEl.className =
      "tu-bar tu-preview-bar" +
      (bar.done ? " is-done" : "") +
      (bar.active ? " is-active" : "") +
      (bar.past ? " is-past" : "");
  }
}

function buildPreviewRuler(plugin, chrome, scrollRoot) {
  const root = document.createElement("div");
  root.className = "tu-ruler tu-ruler-preview";

  const controls = document.createElement("div");
  controls.className = "tu-ruler-controls";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.textContent = "←";
  backBtn.title = "Back one week";

  const todayBtn = document.createElement("button");
  todayBtn.type = "button";
  todayBtn.textContent = "Today";
  todayBtn.title = "Jump to today";

  const aheadBtn = document.createElement("button");
  aheadBtn.type = "button";
  aheadBtn.textContent = "→";
  aheadBtn.title = "Ahead one week";

  controls.appendChild(backBtn);
  controls.appendChild(todayBtn);
  controls.appendChild(aheadBtn);

  const track = document.createElement("div");
  track.className = "tu-ruler-track";
  const axis = document.createElement("div");
  axis.className = "tu-ruler-axis";
  const monthsEl = document.createElement("div");
  monthsEl.className = "tu-ruler-months";
  const daysEl = document.createElement("div");
  daysEl.className = "tu-ruler-days";
  const todayLine = document.createElement("div");
  todayLine.className = "tu-today-line";
  axis.appendChild(monthsEl);
  axis.appendChild(daysEl);
  axis.appendChild(todayLine);
  track.appendChild(axis);
  root.appendChild(track);
  root.appendChild(controls);

  const guides = document.createElement("div");
  guides.className = "tu-preview-guides";
  guides.setAttribute("aria-hidden", "true");
  const todayGuide = document.createElement("div");
  todayGuide.className = "tu-today-guide";
  const hoverGuide = document.createElement("div");
  hoverGuide.className = "tu-hover-guide";
  hoverGuide.style.display = "none";
  guides.appendChild(hoverGuide);
  guides.appendChild(todayGuide);

  let destroyed = false;
  let dragging = false;
  let startX = 0;
  let startOffset = 0;
  let dayPx = TARGET_DAY_PX;
  let windowDays = 21;
  let hover = null;

  function sizerEl() {
    return (
      scrollRoot.querySelector(".markdown-preview-sizer") || scrollRoot
    );
  }

  function setOffset(next) {
    plugin.setSharedOffset(next, null);
    render();
  }

  function clearHover() {
    hover = null;
    hoverGuide.style.display = "none";
  }

  backBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setOffset(plugin.sharedOffset - 7);
  });
  aheadBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setOffset(plugin.sharedOffset + 7);
  });
  todayBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setOffset(0);
  });

  root.addEventListener("pointerdown", (e) => {
    if (e.target instanceof HTMLButtonElement) return;
    dragging = true;
    startX = e.clientX;
    startOffset = plugin.sharedOffset;
    root.setPointerCapture(e.pointerId);
  });
  root.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    setOffset(startOffset + -(e.clientX - startX) / dayPx);
  });
  const endDrag = () => {
    dragging = false;
  };
  root.addEventListener("pointerup", endDrag);
  root.addEventListener("pointercancel", endDrag);
  root.addEventListener("lostpointercapture", endDrag);
  root.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const pixels = e.deltaX !== 0 ? e.deltaX : e.deltaY;
      if (!pixels) return;
      setOffset(plugin.sharedOffset + pixels / dayPx);
    },
    { passive: false },
  );
  axis.addEventListener("pointerleave", clearHover);

  function alignAxisToSizer() {
    const sizer = sizerEl();
    const sizerRect = sizer.getBoundingClientRect();
    const trackRect = track.getBoundingClientRect();
    const left = sizerRect.left - trackRect.left;
    axis.style.marginLeft = `${Math.max(0, left)}px`;
    axis.style.width = `${Math.max(40, sizerRect.width)}px`;
    return sizer;
  }

  function layoutGuides(sizer, todayCenter, visible) {
    if (guides.parentElement !== sizer) {
      if (getComputedStyle(sizer).position === "static") {
        sizer.style.position = "relative";
      }
      sizer.appendChild(guides);
    }
    guides.style.height = `${Math.max(sizer.scrollHeight, sizer.clientHeight, 1)}px`;

    if (visible) {
      todayGuide.style.display = "block";
      todayGuide.style.left = `${todayCenter}px`;
    } else {
      todayGuide.style.display = "none";
    }

    if (hover && hover.width > 0) {
      hoverGuide.style.display = "block";
      hoverGuide.style.left = `${Math.round(hover.left)}px`;
      hoverGuide.style.width = `${Math.round(hover.width)}px`;
    } else {
      hoverGuide.style.display = "none";
    }
  }

  function measure() {
    const width = axis.clientWidth || track.clientWidth;
    if (width < 40) return;
    const fit = fitTimeline(width, plugin.sharedOffset);
    dayPx = fit.dayPx;
    windowDays = fit.windowDays;
  }

  function render() {
    if (destroyed) return;
    const sizer = alignAxisToSizer();
    measure();
    const offset = plugin.sharedOffset;
    const today = todayISO();
    const half = (windowDays - 1) / 2;
    const startIndex = Math.floor(offset - half);
    const frac = offset - half - startIndex;
    const shiftPx = -frac * dayPx;

    while (monthsEl.firstChild) monthsEl.removeChild(monthsEl.firstChild);
    while (daysEl.firstChild) daysEl.removeChild(daysEl.firstChild);

    const pad = 1;
    for (let i = -pad; i < windowDays + pad; i++) {
      const iso = addDays(today, startIndex + i);
      const x = i * dayPx + shiftPx;
      const cell = document.createElement("div");
      const monthStart = isMonthStart(iso);
      cell.className =
        "tu-day" +
        (iso === today ? " is-today" : "") +
        (monthStart ? " is-month-start" : "");
      cell.style.left = `${x}px`;
      cell.style.width = `${dayPx}px`;
      cell.textContent = dayNumber(iso);
      cell.title = iso;
      cell.addEventListener("pointerenter", () => {
        if (destroyed) return;
        hover = { left: x, width: dayPx };
        hoverGuide.style.display = "block";
        hoverGuide.style.left = `${Math.round(x)}px`;
        hoverGuide.style.width = `${Math.round(dayPx)}px`;
      });
      daysEl.appendChild(cell);
    }

    let lastMonth = "";
    for (let i = -pad; i < windowDays + pad; i++) {
      const iso = addDays(today, startIndex + i);
      const key = iso.slice(0, 7);
      if (key === lastMonth) continue;
      lastMonth = key;
      const x = i * dayPx + shiftPx;
      if (x >= windowDays * dayPx) continue;
      const flag = document.createElement("div");
      flag.className = "tu-month-flag";
      flag.textContent = monthFlag(iso);
      flag.style.left = `${Math.max(0, x)}px`;
      monthsEl.appendChild(flag);
    }

    const todayCenter = Math.round(
      dayLeftPx(today, today, offset, dayPx, windowDays) + dayPx / 2,
    );
    const visible = todayCenter >= 0 && todayCenter <= windowDays * dayPx;
    todayLine.style.left = `${todayCenter}px`;
    todayLine.style.display = visible ? "block" : "none";
    layoutGuides(sizer, todayCenter, visible);
  }

  const ro = new ResizeObserver(() => {
    if (destroyed) return;
    render();
    plugin.refreshPreviewBars();
  });
  ro.observe(track);
  ro.observe(scrollRoot);

  requestAnimationFrame(() => {
    if (!destroyed) render();
  });

  return {
    dom: root,
    render,
    destroy() {
      destroyed = true;
      ro.disconnect();
      guides.remove();
      root.remove();
    },
  };
}

module.exports = class TimelineUnderlayPlugin extends Plugin {
  settings = { ...DEFAULT_SETTINGS };
  editorExtensions = [];
  _midnightTimer = null;
  sharedOffset = 0;
  previewBars = new Set();
  previewRulers = new Map();

  async onload() {
    activePlugin = this;
    try {
      await this.loadSettings();
      this.registerEditorExtension(this.editorExtensions);
      this.applyExtensions();
      this.scheduleMidnightTick();
      this.registerMarkdownPostProcessor((el, ctx) =>
        this.decoratePreview(el, ctx),
      );
      this.registerEvent(
        this.app.workspace.on("layout-change", () => {
          this.prunePreviewBars();
          this.syncPreviewChrome();
        }),
      );
      this.registerEvent(
        this.app.workspace.on("active-leaf-change", () => {
          this.prunePreviewBars();
          this.syncPreviewChrome();
        }),
      );
      this.app.workspace.onLayoutReady(() => this.syncPreviewChrome());
    } catch (e) {
      console.error("Timeline Underlay failed to load", e);
      new Notice(`Timeline Underlay failed: ${e && e.message ? e.message : e}`);
      throw e;
    }

    this.addCommand({
      id: "timeline-underlay-today",
      name: "Timeline Underlay: jump ruler to today",
      callback: () => this.setSharedOffset(0, null),
    });

    this.addCommand({
      id: "timeline-underlay-toggle",
      name: "Timeline Underlay: toggle on/off",
      callback: async () => {
        this.settings.enabled = !this.settings.enabled;
        await this.saveSettings();
        this.applyEnabledState();
        new Notice(
          `Timeline Underlay ${this.settings.enabled ? "enabled" : "disabled"}`,
        );
      },
    });

    this.addSettingTab(new TimelineUnderlaySettingTab(this.app, this));
  }

  setSharedOffset(next, sourceView) {
    this.sharedOffset = next;
    for (const v of trackedViews) {
      if (sourceView && v === sourceView) continue;
      try {
        v.dispatch({ effects: setViewEffect.of({ offset: next }) });
      } catch {}
    }
    for (const ruler of this.previewRulers.values()) {
      try {
        ruler.render();
      } catch {}
    }
    this.refreshPreviewBars();
  }

  refreshPreviewBars() {
    for (const bar of this.previewBars) {
      try {
        bar.redraw();
      } catch {}
    }
  }

  unloadAllPreviewBars() {
    for (const bar of [...this.previewBars]) {
      try {
        bar.unload();
      } catch {}
    }
    this.previewBars.clear();
  }

  prunePreviewBars() {
    for (const bar of [...this.previewBars]) {
      if (bar.containerEl && bar.containerEl.isConnected) continue;
      try {
        bar.unload();
      } catch {}
    }
  }

  hasPreviewBarFor(node) {
    for (const bar of this.previewBars) {
      if (bar.containerEl === node) return true;
    }
    return false;
  }

  attachPreviewBar(node, ctx) {
    if (this.hasPreviewBarFor(node)) return;
    if (node.closest(".tu-ruler, .tu-preview-chrome")) return;
    if (node.querySelector(PREVIEW_BLOCK_SELECTOR)) return;
    const range = parseRange(node.textContent || "");
    if (!range) return;
    if (isDonePreviewEl(node)) range.done = true;
    const child = new PreviewBarChild(this, node, range);
    if (ctx && typeof ctx.addChild === "function") {
      ctx.addChild(child);
    } else {
      child.load();
    }
  }

  /** Walk open reading views and attach any missing bars (toggle-safe). */
  ensurePreviewBarsFromDom() {
    if (!this.settings.enabled) return;
    this.app.workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) return;
      if (view.getMode() !== "preview") return;
      const root =
        view.contentEl.querySelector(".markdown-preview-sizer") ||
        view.contentEl.querySelector(".markdown-preview-view");
      if (!root) return;
      root.querySelectorAll(PREVIEW_BLOCK_SELECTOR).forEach((node) => {
        this.attachPreviewBar(node, null);
      });
    });
  }

  applyEnabledState() {
    this.applyExtensions();
    if (!this.settings.enabled) {
      this.unloadAllPreviewBars();
      this.syncPreviewChrome();
      return;
    }
    // Remount ruler, then attach bars from the live DOM. Do not rely on
    // previewMode.rerender() alone — it is async and often leaves bars missing
    // until the note is reopened.
    this.syncPreviewChrome();
    this.ensurePreviewBarsFromDom();
    this.refreshPreviewBars();
    try {
      this.rerenderOpenPreviews();
    } catch {}
    window.setTimeout(() => {
      if (!this.settings.enabled) return;
      this.prunePreviewBars();
      this.syncPreviewChrome();
      this.ensurePreviewBarsFromDom();
      this.refreshPreviewBars();
    }, 50);
  }

  rerenderOpenPreviews() {
    this.app.workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) return;
      if (view.getMode() !== "preview") return;
      try {
        view.previewMode.rerender(true);
      } catch {
        try {
          view.previewMode.rerender();
        } catch {}
      }
    });
  }

  decoratePreview(el, ctx) {
    if (!this.settings.enabled) return;
    const nodes = el.querySelectorAll(PREVIEW_BLOCK_SELECTOR);
    nodes.forEach((node) => this.attachPreviewBar(node, ctx));
  }

  syncPreviewChrome() {
    const alive = new Set();
    if (this.settings.enabled) {
      this.app.workspace.iterateAllLeaves((leaf) => {
        const view = leaf.view;
        if (!(view instanceof MarkdownView)) return;
        if (view.getMode() !== "preview") return;
        const previewRoot = view.contentEl.querySelector(
          ".markdown-preview-view",
        );
        if (!previewRoot) return;
        const host =
          view.contentEl.querySelector(".markdown-reading-view") ||
          previewRoot.parentElement ||
          view.contentEl;
        alive.add(view);
        if (this.previewRulers.has(view)) return;
        let chrome = host.querySelector(":scope > .tu-preview-chrome");
        if (!chrome) {
          chrome = document.createElement("div");
          chrome.className = "tu-preview-chrome";
          host.insertBefore(chrome, previewRoot);
        }
        const ruler = buildPreviewRuler(this, chrome, previewRoot);
        chrome.appendChild(ruler.dom);
        this.previewRulers.set(view, ruler);
      });
    }
    for (const [view, ruler] of [...this.previewRulers.entries()]) {
      if (alive.has(view) && this.settings.enabled) continue;
      const chrome = ruler.dom.parentElement;
      ruler.destroy();
      if (chrome && chrome.classList.contains("tu-preview-chrome")) {
        chrome.remove();
      }
      this.previewRulers.delete(view);
    }
    this.refreshPreviewBars();
  }

  applyExtensions() {
    this.editorExtensions.length = 0;
    if (this.settings.enabled) {
      for (const ext of ACTIVE_EXT) this.editorExtensions.push(ext);
    }
    this.app.workspace.updateOptions();
  }

  scheduleMidnightTick() {
    if (this._midnightTimer != null) window.clearTimeout(this._midnightTimer);
    this._midnightTimer = window.setTimeout(() => {
      this._midnightTimer = null;
      refreshTrackedViews();
      this.refreshPreviewBars();
      for (const ruler of this.previewRulers.values()) {
        try {
          ruler.render();
        } catch {}
      }
      this.scheduleMidnightTick();
    }, msUntilNextLocalMidnight());
  }

  onunload() {
    activePlugin = null;
    if (this._midnightTimer != null) {
      window.clearTimeout(this._midnightTimer);
      this._midnightTimer = null;
    }
    for (const ruler of this.previewRulers.values()) ruler.destroy();
    this.previewRulers.clear();
    this.previewBars.clear();
    trackedViews.clear();
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }
};

class TimelineUnderlaySettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "Timeline Underlay" });
    containerEl.createEl("p", { text: "Your notes are your timeline." });

    new Setting(containerEl)
      .setName("Enable")
      .setDesc(
        "Full-width time ruler; date ranges paint as shadows under lines. Drag or scroll the ruler smoothly — text stays put.",
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enabled).onChange(async (v) => {
          this.plugin.settings.enabled = v;
          await this.plugin.saveSettings();
          this.plugin.applyEnabledState();
        }),
      );

    containerEl.createEl("p", {
      text: "Dates: @12Dec  ·  @12Dec->15Dec  ·  @2027-01-12..2027-01-15",
    });
    containerEl.createEl("p", {
      text: "Done: use Obsidian ~~strikethrough~~ or - [x] — underlay just dims",
    });
  }
};
