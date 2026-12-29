(() => {
  const dialog = document.querySelector("[data-quick-close-dialog]");
  if (!dialog || typeof dialog.showModal !== "function") {
    return;
  }

  const locale = dialog.dataset.locale || document.documentElement.lang || "pt-PT";
  const cashMethodId = String(dialog.dataset.cashMethodId || "");
  const title = dialog.querySelector("[data-quick-close-title]");
  const totalLabel = dialog.querySelector("[data-quick-close-total]");
  const method = dialog.querySelector("[data-quick-close-method]");
  const cashSection = dialog.querySelector("[data-quick-close-cash]");
  const received = dialog.querySelector("[data-quick-close-received]");
  const change = dialog.querySelector("[data-quick-close-change]");
  const errorBox = dialog.querySelector("[data-quick-close-error]");
  const confirmButton = dialog.querySelector("[data-quick-close-confirm]");
  const itemsBody = dialog.querySelector("[data-quick-close-items]");

  let orderId = null;
  let total = 0;
  let busy = false;

  const formatCurrency = (amount) => new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" }).format(amount);
  const parseAmount = (value) => parseFloat(String(value).replace(/[^\d,.-]/g, "").replace(",", ".")) || 0;
  const isCash = () => cashMethodId !== "" && method.value === cashMethodId;

  function showError(message) {
    errorBox.textContent = message || "";
    errorBox.hidden = !message;
  }

  function refresh() {
    cashSection.style.display = isCash() ? "block" : "none";
    if (isCash()) {
      const value = parseAmount(received.value);
      change.textContent = formatCurrency(Math.max(0, value - total));
      // Empty field = exact amount; otherwise it must cover the total.
      confirmButton.disabled = busy || (received.value !== "" && value < total);
    } else {
      confirmButton.disabled = busy;
    }
  }

  function renderItems(json) {
    let items = [];
    try {
      items = JSON.parse(json || "[]");
    } catch {
      items = [];
    }
    itemsBody.textContent = "";
    items.forEach((item) => {
      const row = document.createElement("tr");
      [item.name, `${item.quantity}×`, formatCurrency(item.total)].forEach((value, index) => {
        const cell = document.createElement("td");
        cell.textContent = value;
        if (index > 0) {
          cell.className = "num";
        }
        row.appendChild(cell);
      });
      itemsBody.appendChild(row);
    });
  }

  document.querySelectorAll("[data-quick-close]").forEach((button) => {
    button.addEventListener("click", () => {
      orderId = button.dataset.orderId;
      total = parseFloat(button.dataset.total) || 0;
      title.textContent = button.dataset.tableName || "";
      totalLabel.textContent = formatCurrency(total);
      renderItems(button.dataset.items);
      received.value = "";
      busy = false;
      showError("");
      refresh();
      dialog.showModal();
    });
  });

  dialog.querySelectorAll("[data-quick-close-cancel]").forEach((button) => {
    button.addEventListener("click", () => dialog.close());
  });

  dialog.querySelectorAll("[data-quick-close-key]").forEach((button) => {
    button.addEventListener("click", () => {
      const key = button.dataset.quickCloseKey;
      if (key === "clear") {
        received.value = received.value.slice(0, -1);
      } else if (key === ",") {
        if (!received.value.includes(",")) {
          received.value += ",";
        }
      } else {
        received.value += key;
      }
      refresh();
    });
  });

  method.addEventListener("change", refresh);
  received.addEventListener("input", refresh);

  confirmButton.addEventListener("click", async () => {
    if (!orderId || busy) {
      return;
    }

    const payload = { payment_method_id: method.value };
    if (isCash()) {
      const value = received.value === "" ? total : parseAmount(received.value);
      if (value < total) {
        showError("Valor recebido insuficiente para o total da conta.");
        return;
      }
      payload.cash_received = value;
    }

    busy = true;
    refresh();
    showError("");

    try {
      const response = await fetch(`/tables/orders/${orderId}/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok || !result.ok) {
        throw new Error(result.message || "Não foi possível fechar a conta.");
      }
      window.location.href = result.redirect;
    } catch (error) {
      busy = false;
      showError(error.message);
      refresh();
    }
  });
})();
