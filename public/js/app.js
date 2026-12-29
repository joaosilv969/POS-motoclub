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
    sidebar.classList.toggle("open");
    sidebarOverlay.classList.toggle("active");
    burgerButton.classList.toggle("active");
  };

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
