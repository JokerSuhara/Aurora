const rootEl = document.getElementById("modalRoot");
const backdropEl = document.getElementById("modalBackdrop");
const titleEl = document.getElementById("modalTitle");
const messageEl = document.getElementById("modalMessage");
const fieldsEl = document.getElementById("modalFields");
const errorEl = document.getElementById("modalError");
const actionsEl = document.getElementById("modalActions");

let activeResolver = null;
let activeCleanup = null;

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function closeActive(action = "cancel", values = {}) {
  if (typeof activeCleanup === "function") {
    activeCleanup();
    activeCleanup = null;
  }
  if (typeof activeResolver === "function") {
    const resolver = activeResolver;
    activeResolver = null;
    resolver({ action, values });
  }
}

export function openModal({
  title = "提示",
  message = "",
  fields = [],
  confirmText = "确认",
  cancelText = "取消",
  danger = false,
  showCancel = true,
  extraActions = [],
} = {}) {
  if (!rootEl || !titleEl || !messageEl || !fieldsEl || !actionsEl || !backdropEl) {
    return Promise.resolve({ action: "cancel", values: {} });
  }

  closeActive("cancel", {});

  titleEl.textContent = title;
  messageEl.textContent = message || "";
  messageEl.hidden = !message;

  if (errorEl) {
    errorEl.hidden = true;
    errorEl.textContent = "";
  }

  fieldsEl.innerHTML = (fields || [])
    .map((field) => {
      const type = field.type === "textarea" ? "textarea" : field.type || "text";
      const placeholder = escapeHtml(field.placeholder || "");
      const label = escapeHtml(field.label || "");
      const value = escapeHtml(field.value || "");
      const name = escapeHtml(field.name || "");
      const required = field.required ? ' data-required="1"' : "";

      if (type === "textarea") {
        return `
          <label class="modal-field">
            <span>${label}</span>
            <textarea data-modal-field="${name}"${required} placeholder="${placeholder}">${value}</textarea>
          </label>
        `;
      }

      return `
        <label class="modal-field">
          <span>${label}</span>
          <input data-modal-field="${name}"${required} type="${escapeHtml(type)}" value="${value}" placeholder="${placeholder}" autocomplete="off" />
        </label>
      `;
    })
    .join("");

  const actionButtons = [];

  if (showCancel) {
    actionButtons.push(`<button class="modal-btn" data-modal-action="cancel" type="button">${escapeHtml(cancelText)}</button>`);
  }

  for (const action of extraActions || []) {
    if (!action || !action.id) {
      continue;
    }
    actionButtons.push(
      `<button class="modal-btn" data-modal-action="extra:${escapeHtml(action.id)}" type="button">${escapeHtml(
        action.text || action.id
      )}</button>`
    );
  }

  actionButtons.push(
    `<button class="modal-btn ${danger ? "danger" : "primary"}" data-modal-action="confirm" type="button">${escapeHtml(
      confirmText
    )}</button>`
  );

  actionsEl.innerHTML = actionButtons.join("");

  rootEl.hidden = false;
  document.body.classList.add("modal-open");

  const inputNodes = fieldsEl.querySelectorAll("[data-modal-field]");
  const firstInput = inputNodes[0];
  if (firstInput) {
    requestAnimationFrame(() => {
      firstInput.focus();
      if (typeof firstInput.select === "function" && firstInput.tagName === "INPUT") {
        firstInput.select();
      }
    });
  }

  function readValues() {
    const values = {};
    inputNodes.forEach((node) => {
      const key = node.getAttribute("data-modal-field") || "";
      if (!key) {
        return;
      }
      const raw = "value" in node ? node.value : "";
      values[key] = String(raw || "").trim();
    });
    return values;
  }

  function setError(messageText) {
    if (!errorEl) {
      return;
    }
    if (!messageText) {
      errorEl.hidden = true;
      errorEl.textContent = "";
      return;
    }
    errorEl.hidden = false;
    errorEl.textContent = messageText;
  }

  function validateRequired(values) {
    for (const node of inputNodes) {
      const required = node.getAttribute("data-required") === "1";
      if (!required) {
        continue;
      }
      const key = node.getAttribute("data-modal-field") || "";
      const labelNode = node.parentElement?.querySelector("span");
      const labelText = labelNode?.textContent || key || "该字段";
      if (!values[key]) {
        setError(`${labelText}不能为空`);
        node.focus();
        return false;
      }
    }
    setError("");
    return true;
  }

  function handleAction(action) {
    const values = readValues();
    if (action === "confirm") {
      if (!validateRequired(values)) {
        return;
      }
      closeActive("confirm", values);
      return;
    }
    closeActive(action, values);
  }

  const onBackdropClick = (event) => {
    if (event.target === backdropEl) {
      handleAction("cancel");
    }
  };

  const onActionsClick = (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) {
      return;
    }
    const action = target.getAttribute("data-modal-action");
    if (!action) {
      return;
    }
    handleAction(action);
  };

  const onKeyDown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      handleAction("cancel");
      return;
    }
    if (event.key === "Enter") {
      const target = event.target;
      if (target instanceof HTMLElement && target.tagName === "TEXTAREA") {
        return;
      }
      event.preventDefault();
      handleAction("confirm");
    }
  };

  backdropEl.addEventListener("click", onBackdropClick);
  actionsEl.addEventListener("click", onActionsClick);
  document.addEventListener("keydown", onKeyDown);

  activeCleanup = () => {
    backdropEl.removeEventListener("click", onBackdropClick);
    actionsEl.removeEventListener("click", onActionsClick);
    document.removeEventListener("keydown", onKeyDown);
    rootEl.hidden = true;
    document.body.classList.remove("modal-open");
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = "";
    }
    fieldsEl.innerHTML = "";
    actionsEl.innerHTML = "";
  };

  return new Promise((resolve) => {
    activeResolver = resolve;
  });
}
