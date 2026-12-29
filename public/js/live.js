// Keeps this page up to date when any user, on any device, saves something.
(() => {
  const body = document.body;
  if (!body.dataset.liveVersion || !window.EventSource) {
    return;
  }

  let version = body.dataset.liveVersion;
  let hash = body.dataset.liveHash;
  let latest = version;
  let source = null;
  let timer = null;
  let reconnectTimer = null;
  let reconnectDelay = 5000;
  let checking = false;
  let reloadNeeded = false;
  let pendingWrites = 0;
  let holdUntil = 0;
  let banner = null;

  // Refreshing while the browser is already leaving the page would cancel that navigation.
  const hold = (ms) => {
    holdUntil = Math.max(holdUntil, Date.now() + ms);
  };

  function schedule(delay) {
    clearTimeout(timer);
    timer = setTimeout(check, delay);
  }

  function isChanged(field) {
    if (field.type === "hidden" || field.type === "submit" || field.type === "button") {
      return false;
    }
    if (field.type === "checkbox" || field.type === "radio") {
      return field.checked !== field.defaultChecked;
    }
    if (field.tagName === "SELECT") {
      const options = Array.from(field.options);
      if (field.multiple) {
        return options.some((option) => option.selected !== option.defaultSelected);
      }
      const initial = options.map((option) => option.defaultSelected).lastIndexOf(true);
      return field.selectedIndex !== Math.max(0, initial) && options.length > 0;
    }
    return field.value !== field.defaultValue;
  }

  // Never throw away what someone is typing or a payment being taken.
  function isBusy() {
    if (document.querySelector("dialog[open]") || body.classList.contains("menu-open")) {
      return true;
    }
    const active = document.activeElement;
    if (active && active.matches("main input, main textarea, main select") && !active.matches("[data-cash-received]")) {
      return true;
    }
    return Array.from(document.querySelectorAll("main input, main select, main textarea"))
      .some((field) => !field.closest("dialog") && isChanged(field));
  }

  function showBanner() {
    if (banner) {
      return;
    }
    banner = document.createElement("div");
    banner.className = "live-banner";
    banner.setAttribute("role", "status");
    const text = document.createElement("span");
    text.textContent = body.dataset.liveMessage;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button primary";
    button.textContent = body.dataset.liveAction;
    button.addEventListener("click", () => window.location.reload());
    banner.append(text, button);
    body.appendChild(banner);
  }

  function hideBanner() {
    if (banner) {
      banner.remove();
      banner = null;
    }
  }

  // Sale screens keep their cart in memory, so only the products are replaced.
  function updateSaleScreen(root, page) {
    [".category-tabs", ".product-grid"].forEach((selector) => {
      const current = root.querySelector(selector);
      const next = page.querySelector(selector);
      if (current && next) {
        current.innerHTML = next.innerHTML;
      }
    });
    root.dispatchEvent(new CustomEvent("live:products"));
  }

  async function check() {
    if (document.hidden || checking) {
      return;
    }
    if (pendingWrites > 0 || Date.now() < holdUntil) {
      schedule(1000);
      return;
    }

    const saleScreen = document.querySelector("[data-pos], [data-merch]");
    if (reloadNeeded && !isBusy()) {
      window.location.reload();
      return;
    }
    if (latest === version) {
      if (reloadNeeded) {
        schedule(1500);
      }
      return;
    }

    checking = true;
    let retryDelay = 300;
    try {
      const response = await fetch(window.location.href, { headers: { "X-Live-Check": "1" }, cache: "no-store" });
      if (response.status >= 500) {
        throw new Error(`HTTP ${response.status}`);
      }
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      const next = page.body.dataset;

      if (pendingWrites > 0 || Date.now() < holdUntil) {
        retryDelay = 1000;
      } else if (response.redirected || !next.liveVersion) {
        // The account was closed, the record is gone or the session ended.
        version = latest;
        reloadNeeded = !saleScreen;
      } else {
        version = next.liveVersion;
        if (next.liveHash === hash) {
          reloadNeeded = false;
        } else if (saleScreen) {
          updateSaleScreen(saleScreen, page);
          hash = next.liveHash;
        } else {
          reloadNeeded = true;
        }
      }
    } catch (error) {
      retryDelay = 5000;
    } finally {
      checking = false;
    }

    if (reloadNeeded && isBusy()) {
      showBanner();
    } else if (!reloadNeeded) {
      hideBanner();
    }
    if (reloadNeeded || latest !== version) {
      schedule(reloadNeeded && !isBusy() ? 0 : retryDelay);
    }
  }

  function disconnect() {
    clearTimeout(reconnectTimer);
    if (source) {
      source.close();
      source = null;
    }
  }

  function connect() {
    if (source || document.hidden) {
      return;
    }
    source = new EventSource("/live/events");
    source.addEventListener("message", (event) => {
      reconnectDelay = 5000;
      latest = event.data;
      if (latest !== version) {
        schedule(200);
      }
    });
    source.addEventListener("error", () => {
      // The browser retries dropped connections by itself, but gives up on error responses.
      if (source && source.readyState === EventSource.CLOSED) {
        disconnect();
        reconnectTimer = setTimeout(connect, reconnectDelay);
        reconnectDelay = Math.min(reconnectDelay * 2, 60000);
      }
    });
  }

  // Our own saves already navigate or reload when they finish.
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (url, options) => {
    const method = String((options && options.method) || "GET").toUpperCase();
    if (method === "GET") {
      return originalFetch(url, options);
    }
    pendingWrites += 1;
    try {
      const response = await originalFetch(url, options);
      if (response.ok) {
        hold(8000);
      }
      return response;
    } finally {
      pendingWrites -= 1;
    }
  };

  window.addEventListener("submit", (event) => {
    if (!event.defaultPrevented && event.target.getAttribute("method") !== "dialog") {
      hold(120000);
    }
  });
  window.addEventListener("beforeunload", () => hold(8000));

  // Hidden tabs and sleeping phones disconnect, and catch up as soon as they are visible again.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      disconnect();
    } else {
      connect();
      schedule(200);
    }
  });
  window.addEventListener("pagehide", disconnect);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      holdUntil = 0;
      connect();
    }
  });

  connect();
})();
