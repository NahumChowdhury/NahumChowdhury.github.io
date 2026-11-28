const menuToggle = document.querySelector(".menu-toggle");
const navMenu = document.querySelector(".nav-menu");
const navLinks = document.querySelectorAll(".nav-link");
const sections = document.querySelectorAll("main section[id]");
const year = document.querySelector("#current-year");

if (year) {
  year.textContent = new Date().getFullYear();
}

function closeMenu() {
  if (!menuToggle || !navMenu) return;
  menuToggle.setAttribute("aria-expanded", "false");
  menuToggle.setAttribute("aria-label", "Open navigation");
  navMenu.classList.remove("is-open");
}

if (menuToggle && navMenu) {
  menuToggle.addEventListener("click", () => {
    const isOpen = menuToggle.getAttribute("aria-expanded") === "true";
    menuToggle.setAttribute("aria-expanded", String(!isOpen));
    menuToggle.setAttribute("aria-label", isOpen ? "Open navigation" : "Close navigation");
    navMenu.classList.toggle("is-open", !isOpen);
  });

  navLinks.forEach((link) => link.addEventListener("click", closeMenu));

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeMenu();
  });

  window.addEventListener("resize", () => {
    if (window.innerWidth > 760) closeMenu();
  });
}

const revealItems = document.querySelectorAll(".reveal");
if ("IntersectionObserver" in window) {
  const revealObserver = new IntersectionObserver((entries, observer) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        entry.target.classList.add("is-visible");
        observer.unobserve(entry.target);
      }
    });
  }, { threshold: 0.12, rootMargin: "0px 0px -35px 0px" });

  revealItems.forEach((item) => revealObserver.observe(item));
} else {
  revealItems.forEach((item) => item.classList.add("is-visible"));
}

if ("IntersectionObserver" in window) {
  const sectionObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      const currentId = entry.target.id;
      navLinks.forEach((link) => {
        const isActive = link.getAttribute("href") === `#${currentId}`;
        link.classList.toggle("active", isActive);
        if (isActive) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
      });
    });
  }, { rootMargin: "-35% 0px -55% 0px", threshold: 0 });

  sections.forEach((section) => sectionObserver.observe(section));
}

/* ===== Kali Dragon Smooth Cursor Movement ===== */


/* ===== Living Kali Dragon Flight Physics ===== */

const kaliDragon = document.querySelector("#dragon-follower");

if (
  kaliDragon &&
  window.matchMedia("(hover: hover) and (pointer: fine)").matches &&
  !window.matchMedia("(prefers-reduced-motion: reduce)").matches
) {
  const bodyShadow = document.querySelector("#dragon-body-shadow");
  const body = document.querySelector("#dragon-body");
  const spine = document.querySelector("#dragon-spine");

  let targetX = 0;
  let targetY = 0;
  let currentX = 0;
  let currentY = 0;

  let targetAngle = 0;
  let currentAngle = 0;

  let lastPointerX = null;
  let lastPointerY = null;
  let lastMoveTime = 0;
  let animationFrame = null;
  let phase = 0;

  const smoothAngle = (current, target, amount) => {
    const difference = Math.atan2(
      Math.sin(target - current),
      Math.cos(target - current)
    );

    return current + difference * amount;
  };

  function createDragonBody(turnAmount) {
    const points = [];

    for (let i = 0; i <= 10; i++) {
      const progress = i / 10;

      const x = -25 - progress * 87;

      const wave =
        Math.sin(phase - progress * 2.8) *
        progress * 9;

      const turn =
        turnAmount * progress * progress * 18;

      const y = -8 + wave + turn;

      points.push([x, y]);
    }

    const path = points.map((point, index) => {
      return `${index === 0 ? "M" : "L"} ${point[0]} ${point[1]}`;
    }).join(" ");

    bodyShadow.setAttribute("d", path);
    body.setAttribute("d", path);
    spine.setAttribute("d", path);
  }

  document.addEventListener("pointermove", (event) => {
    const now = performance.now();

    targetX = event.clientX;
    targetY = event.clientY;

    if (lastPointerX !== null) {
      const dx = targetX - lastPointerX;
      const dy = targetY - lastPointerY;

      if (Math.hypot(dx, dy) > 1) {
        targetAngle = Math.atan2(dy, dx);
        lastMoveTime = now;
      }
    } else {
      currentX = targetX;
      currentY = targetY;
      targetAngle = 0;
      currentAngle = 0;
    }

    lastPointerX = targetX;
    lastPointerY = targetY;

    kaliDragon.classList.add("is-active");

    if (!animationFrame) {
      animationFrame = requestAnimationFrame(animateDragon);
    }
  });

  document.addEventListener("pointerleave", () => {
    kaliDragon.classList.remove("is-active");
  });

  function animateDragon() {
    currentX += (targetX - currentX) * 0.16;
    currentY += (targetY - currentY) * 0.16;

    const idle = performance.now() - lastMoveTime > 180;

    if (idle) {
      targetAngle = currentAngle;
    }

    currentAngle = smoothAngle(
      currentAngle,
      targetAngle,
      0.12
    );

    const turnAmount = Math.atan2(
      Math.sin(targetAngle - currentAngle),
      Math.cos(targetAngle - currentAngle)
    );

    phase += 0.10;

    createDragonBody(turnAmount);

    const degrees = currentAngle * (180 / Math.PI);

    kaliDragon.style.transform =
      `translate3d(${currentX - 115}px, ${currentY - 85}px, 0) rotate(${degrees}deg)`;

    const moving =
      Math.abs(targetX - currentX) > 0.2 ||
      Math.abs(targetY - currentY) > 0.2 ||
      Math.abs(targetAngle - currentAngle) > 0.002;

    if (moving) {
      animationFrame = requestAnimationFrame(animateDragon);
    } else {
      animationFrame = null;
    }
  }
}
