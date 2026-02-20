const LAYOUT_STORAGE = "aurora_layout_v1";

const defaultLayout = {
  leftCollapsed: true,
  leftWidth: 300,
  rightWidth: 390,
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function readLayout() {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE);
    if (!raw) {
      return { ...defaultLayout };
    }

    const parsed = JSON.parse(raw);
    return {
      leftCollapsed: Boolean(parsed.leftCollapsed),
      leftWidth: Number(parsed.leftWidth) || defaultLayout.leftWidth,
      rightWidth: Number(parsed.rightWidth) || defaultLayout.rightWidth,
    };
  } catch (error) {
    return { ...defaultLayout };
  }
}

function saveLayout(layout) {
  try {
    localStorage.setItem(LAYOUT_STORAGE, JSON.stringify(layout));
  } catch (error) {
    // ignore persistence errors
  }
}

export function setupResizableLayout({
  appShellEl,
  leftResizerEl,
  rightResizerEl,
  leftPanelHandleBtn,
}) {
  const layout = readLayout();

  function computeBounds() {
    const shellWidth = appShellEl?.getBoundingClientRect()?.width || window.innerWidth;
    const minCenter = window.innerWidth <= 1160 ? 240 : 420;

    const minLeft = 220;
    const minRight = 300;

    const maxLeft = Math.max(minLeft, shellWidth - layout.rightWidth - minCenter - 28);

    layout.leftWidth = clamp(layout.leftWidth, minLeft, maxLeft);

    const effectiveLeftWidth = layout.leftCollapsed ? 0 : layout.leftWidth;
    const maxRight = Math.max(minRight, shellWidth - effectiveLeftWidth - minCenter - 28);
    layout.rightWidth = clamp(layout.rightWidth, minRight, maxRight);
  }

  function applyLayout() {
    computeBounds();

    if (appShellEl) {
      const effectiveLeftWidth = layout.leftCollapsed ? 0 : layout.leftWidth;
      appShellEl.style.setProperty("--left-width", `${effectiveLeftWidth}px`);
      appShellEl.style.setProperty("--right-width", `${layout.rightWidth}px`);
    }

    document.body.classList.toggle("left-collapsed", layout.leftCollapsed);

    if (leftPanelHandleBtn) {
      leftPanelHandleBtn.textContent = layout.leftCollapsed ? ">" : "<";
      leftPanelHandleBtn.setAttribute("aria-label", layout.leftCollapsed ? "展开歌单栏" : "收起歌单栏");
    }
  }

  function persistAndApply() {
    applyLayout();
    saveLayout(layout);
  }

  function setCollapsed(collapsed) {
    layout.leftCollapsed = Boolean(collapsed);
    persistAndApply();
  }

  function startDrag(side, event) {
    if (window.innerWidth <= 1160) {
      return;
    }

    if (side === "left" && layout.leftCollapsed) {
      setCollapsed(false);
    }

    const startX = event.clientX;
    const startLeft = layout.leftWidth;
    const startRight = layout.rightWidth;
    const activeResizer = side === "left" ? leftResizerEl : rightResizerEl;

    activeResizer?.classList.add("dragging");
    document.body.style.userSelect = "none";

    const onMove = (moveEvent) => {
      const delta = moveEvent.clientX - startX;
      if (side === "left") {
        layout.leftWidth = startLeft + delta;
      } else {
        layout.rightWidth = startRight - delta;
      }
      applyLayout();
    };

    const onUp = () => {
      activeResizer?.classList.remove("dragging");
      document.body.style.removeProperty("user-select");
      saveLayout(layout);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  leftPanelHandleBtn?.addEventListener("click", () => {
    setCollapsed(!layout.leftCollapsed);
  });

  leftResizerEl?.addEventListener("mousedown", (event) => {
    startDrag("left", event);
  });

  rightResizerEl?.addEventListener("mousedown", (event) => {
    startDrag("right", event);
  });

  window.addEventListener("resize", () => {
    applyLayout();
  });

  applyLayout();

  return {
    setCollapsed,
  };
}
