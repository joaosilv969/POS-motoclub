document.querySelectorAll("[data-confirm]").forEach((form) => {
  form.addEventListener("submit", (event) => {
    const message = form.getAttribute("data-confirm");
    if (message && !window.confirm(message)) {
      event.preventDefault();
    }
  });
});

document.querySelectorAll("[data-image-input]").forEach((input) => {
  const preview = document.querySelector("[data-image-preview]");

  input.addEventListener("change", () => {
    const file = input.files && input.files[0];
    if (!file || !preview) {
      return;
    }

    const image = document.createElement("img");
    image.src = URL.createObjectURL(file);
    image.alt = file.name;
    image.onload = () => URL.revokeObjectURL(image.src);
    if (typeof preview.replaceChildren === "function") {
      preview.replaceChildren(image);
    } else {
      preview.textContent = "";
      preview.appendChild(image);
    }
  });
});

document.querySelectorAll("[data-multi-image-preview]").forEach((input) => {
  const preview = document.getElementById(input.getAttribute("data-multi-image-preview"));
  if (!preview) {
    return;
  }

  input.addEventListener("change", () => {
    preview.textContent = "";
    Array.from(input.files || []).forEach((file) => {
      const figure = document.createElement("figure");
      figure.className = "member-gallery-item";
      const image = document.createElement("img");
      image.src = URL.createObjectURL(file);
      image.alt = file.name;
      image.onload = () => URL.revokeObjectURL(image.src);
      figure.appendChild(image);
      preview.appendChild(figure);
    });
  });
});

document.querySelectorAll("[data-member-photo]").forEach((field) => {
  const preview = field.querySelector("[data-member-photo-preview]");
  const inputs = Array.from(field.querySelectorAll("[data-member-photo-input]"));

  inputs.forEach((input) => {
    input.addEventListener("change", () => {
      const file = input.files && input.files[0];
      if (!file) {
        return;
      }
      // Only one photo is kept: clear the other picker.
      inputs.filter((other) => other !== input).forEach((other) => {
        other.value = "";
      });
      const image = document.createElement("img");
      image.src = URL.createObjectURL(file);
      image.alt = file.name;
      image.onload = () => URL.revokeObjectURL(image.src);
      preview.textContent = "";
      preview.appendChild(image);
    });
  });
});

document.querySelectorAll("[data-print]").forEach((button) => {
  button.addEventListener("click", () => window.print());
});

// Mobile sidebar toggle
const burgerButton = document.querySelector(".burger-button");
const sidebar = document.querySelector(".sidebar");
const sidebarOverlay = document.querySelector(".sidebar-overlay");

if (burgerButton && sidebar && sidebarOverlay) {
  const toggleSidebar = () => {
    const isOpen = sidebar.classList.toggle("open");
    sidebarOverlay.classList.toggle("active", isOpen);
    burgerButton.classList.toggle("active", isOpen);
    burgerButton.setAttribute("aria-expanded", String(isOpen));
    document.body.classList.toggle("menu-open", isOpen);
  };

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && sidebar.classList.contains("open")) {
      toggleSidebar();
      burgerButton.focus();
    }
  });

  burgerButton.addEventListener("click", toggleSidebar);
  sidebarOverlay.addEventListener("click", toggleSidebar);

  // Close sidebar when clicking on a nav link (mobile)
  document.querySelectorAll(".nav-list a").forEach((link) => {
    link.addEventListener("click", () => {
      if (window.innerWidth <= 1080) {
        toggleSidebar();
      }
    });
  });
}

// Wide tables become a list of cards on phones: each cell carries its column title.
document.querySelectorAll(".table-wrap > table").forEach((table) => {
  const headers = Array.from(table.querySelectorAll("thead th")).map((th) => th.textContent.trim());
  if (headers.length <= 3 && !table.querySelector(".actions-cell")) {
    return;
  }

  table.classList.add("card-table");
  table.querySelectorAll("tbody tr").forEach((row) => {
    Array.from(row.cells).forEach((cell, index) => {
      if (cell.colSpan > 1) {
        return;
      }
      if (headers[index]) {
        cell.dataset.label = headers[index];
      }
      if (!cell.children.length && !cell.textContent.trim()) {
        cell.classList.add("is-empty");
      }
    });
  });
});

// Phone cart bar: mirrors the cart total and errors, and hides once the cart itself is on screen.
const cartBar = document.querySelector("[data-cart-bar]");
const cartPanel = document.querySelector(".cart-panel");
if (cartBar && cartPanel) {
  const total = cartPanel.querySelector(".cart-total strong");
  const error = cartPanel.querySelector(".form-error");
  const barTotal = cartBar.querySelector("[data-cart-bar-total]");
  const barError = cartBar.querySelector("[data-cart-bar-error]");
  const syncBar = () => {
    barTotal.textContent = total.textContent;
    barError.textContent = error.textContent;
    barError.hidden = error.hidden;
  };

  syncBar();
  const observer = new MutationObserver(syncBar);
  observer.observe(total, { childList: true, characterData: true, subtree: true });
  observer.observe(error, { childList: true, characterData: true, subtree: true, attributes: true });

  if ("IntersectionObserver" in window) {
    new IntersectionObserver(([entry]) => {
      cartBar.classList.toggle("is-hidden", entry.isIntersecting);
    }, { rootMargin: "0px 0px -120px 0px" }).observe(cartPanel);
  }
}

// Theme toggle (dark by default)
const themeToggle = document.querySelector("[data-theme-toggle]");
if (themeToggle) {
  const label = themeToggle.querySelector("[data-theme-label]");
  const syncLabel = () => {
    const isDark = document.documentElement.getAttribute("data-theme") !== "light";
    if (label) label.textContent = isDark ? "☀ Modo claro" : "☾ Modo escuro";
  };
  syncLabel();
  themeToggle.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem("theme", next);
    } catch (e) {}
    syncLabel();
  });
}

document.querySelectorAll("[data-captcha]").forEach((box) => {
  const checkbox = box.querySelector("[data-captcha-checkbox]");
  const input = box.querySelector("[data-captcha-input]");
  const token = box.getAttribute("data-captcha-token") || "";
  if (!checkbox || !input) {
    return;
  }

  checkbox.addEventListener("click", (event) => {
    // Só aceita cliques reais do utilizador e não permite desmarcar.
    if (!event.isTrusted || box.classList.contains("is-verifying") || box.classList.contains("is-verified")) {
      event.preventDefault();
      return;
    }

    event.preventDefault();
    box.classList.add("is-verifying");

    window.setTimeout(() => {
      box.classList.remove("is-verifying");
      box.classList.add("is-verified");
      checkbox.checked = true;
      input.value = token;
    }, 700);
  });
});
