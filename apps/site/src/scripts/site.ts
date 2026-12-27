const root = document.documentElement;

/* ── Theme toggle ─────────────────────────────────────────────────────────── */

const themeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-theme-toggle]'));

function syncThemeLabels(): void {
  const next = root.dataset.theme === 'light' ? 'dark' : 'light';
  for (const button of themeButtons) {
    const label = `Switch to ${next} theme`;
    button.setAttribute('aria-label', label);
    button.title = label;
  }
}

for (const button of themeButtons) {
  button.addEventListener('click', () => {
    const next = root.dataset.theme === 'light' ? 'dark' : 'light';
    root.dataset.theme = next;
    try {
      localStorage.setItem('omnihilbras-theme', next);
    } catch {
      // The theme still applies for this page when storage is unavailable.
    }
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      root.classList.add('theme-anim');
      window.setTimeout(() => root.classList.remove('theme-anim'), 450);
    }
    syncThemeLabels();
  });
}

syncThemeLabels();

/* ── Mobile navigation ────────────────────────────────────────────────────── */

const menuToggle = document.querySelector<HTMLButtonElement>('[data-menu-toggle]');
const menuPanel = document.querySelector<HTMLElement>('[data-menu-panel]');
const menuBackdrop = document.querySelector<HTMLElement>('[data-menu-backdrop]');

function setMenu(open: boolean): void {
  if (!menuToggle || !menuPanel || !menuBackdrop) return;
  menuPanel.hidden = !open;
  menuBackdrop.hidden = !open;
  menuToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  menuToggle.setAttribute('aria-label', open ? 'Close navigation menu' : 'Open navigation menu');
}

if (menuToggle && menuPanel && menuBackdrop) {
  menuToggle.addEventListener('click', () => setMenu(menuPanel.hidden));
  menuBackdrop.addEventListener('click', () => setMenu(false));
  for (const link of menuPanel.querySelectorAll('a')) {
    link.addEventListener('click', () => setMenu(false));
  }
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setMenu(false);
  });
}

/* ── Scroll progress ──────────────────────────────────────────────────────── */

const progress = document.querySelector<HTMLElement>('.scroll-progress');
if (progress) {
  let scheduled = false;
  const updateProgress = (): void => {
    const max = root.scrollHeight - window.innerHeight;
    const ratio = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
    progress.style.transform = `scaleX(${ratio})`;
  };
  window.addEventListener(
    'scroll',
    () => {
      if (scheduled) return;
      scheduled = true;
      window.requestAnimationFrame(() => {
        scheduled = false;
        updateProgress();
      });
    },
    { passive: true },
  );
  window.addEventListener('resize', updateProgress);
  updateProgress();
}

/* ── Route preview ────────────────────────────────────────────────────────── */

const routeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-route-button]'));
const routePanels = Array.from(document.querySelectorAll<HTMLElement>('[data-route-panel]'));
const activeModel = document.querySelector<HTMLElement>('[data-active-model]');

if (routeButtons.length > 0) {
  const activateRoute = (id: string, model?: string): void => {
    for (const button of routeButtons) {
      button.setAttribute('aria-pressed', button.dataset.routeButton === id ? 'true' : 'false');
    }
    for (const panel of routePanels) {
      panel.hidden = panel.dataset.routePanel !== id;
    }
    if (activeModel && model) activeModel.textContent = model;
  };
  for (const button of routeButtons) {
    button.addEventListener('click', () => {
      activateRoute(button.dataset.routeButton ?? 'auto', button.dataset.modelLabel);
    });
  }
}

/* ── Docs code tabs and copy button ───────────────────────────────────────── */

const codeTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-code-tab]'));
const codePanels = Array.from(document.querySelectorAll<HTMLElement>('[data-code-panel]'));
const copyButton = document.querySelector<HTMLButtonElement>('[data-copy-code]');

if (codeTabs.length > 0) {
  const activateCode = (language: string): void => {
    for (const tab of codeTabs) {
      tab.setAttribute('aria-selected', tab.dataset.codeTab === language ? 'true' : 'false');
    }
    for (const panel of codePanels) {
      panel.hidden = panel.dataset.codePanel !== language;
    }
  };
  for (const tab of codeTabs) {
    tab.addEventListener('click', () => activateCode(tab.dataset.codeTab ?? 'curl'));
  }
}

let copyTimer: number | undefined;
if (copyButton) {
  copyButton.addEventListener('click', async () => {
    const panel = codePanels.find((item) => !item.hidden);
    const code = panel?.dataset.rawCode ?? '';
    if (!code) return;
    let copied = false;
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(code);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      const textarea = document.createElement('textarea');
      textarea.value = code;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
      textarea.remove();
    }
    if (!copied) return;
    copyButton.setAttribute('aria-label', 'Code copied');
    const idle = copyButton.querySelector<HTMLElement>('.copy-idle');
    const done = copyButton.querySelector<HTMLElement>('.copy-done');
    if (idle && done) {
      idle.classList.add('hidden');
      done.classList.remove('hidden');
    }
    window.clearTimeout(copyTimer);
    copyTimer = window.setTimeout(() => {
      copyButton.setAttribute('aria-label', 'Copy code');
      if (idle && done) {
        idle.classList.remove('hidden');
        done.classList.add('hidden');
      }
    }, 1800);
  });
}

/* ── Download page platform hint ──────────────────────────────────────────── */

const platformCards = Array.from(document.querySelectorAll<HTMLElement>('[data-platform-card]'));
if (platformCards.length > 0) {
  const agent = navigator.userAgent;
  const detected = /Windows/i.test(agent)
    ? 'windows'
    : /Mac OS X|Macintosh/i.test(agent)
      ? 'macos'
      : /Linux/i.test(agent) && !/Android/i.test(agent)
        ? 'linux'
        : undefined;
  if (detected) {
    for (const card of platformCards) {
      if (card.dataset.platformCard !== detected) continue;
      card.classList.add('is-detected');
      const badge = card.querySelector<HTMLElement>('[data-platform-badge]');
      if (badge) badge.hidden = false;
    }
  }
}

/* ── Particle background ──────────────────────────────────────────────────── */

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
};

const LINK_DISTANCE = 118;
const FRAME_INTERVAL_MS = 1000 / 60;
const canvas = document.querySelector<HTMLCanvasElement>('.particle-canvas');

if (canvas) {
  const context = canvas.getContext('2d');
  if (context) {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    let width = 0;
    let height = 0;
    let gold = '#e2bd52';
    let particles: Particle[] = [];
    let lastDrawAt = 0;
    const visible = { current: true };

    const readThemeColor = (): void => {
      const value = getComputedStyle(root).getPropertyValue('--gold').trim();
      if (value) gold = value;
    };

    const resize = (): void => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      context.setTransform(dpr, 0, 0, dpr, 0, 0);

      const count = Math.min(72, Math.max(24, Math.round((width * height) / 28000)));
      particles = Array.from({ length: count }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 0.2,
        vy: (Math.random() - 0.5) * 0.2,
        radius: Math.random() * 1.4 + 0.55,
      }));
    };

    const draw = (): void => {
      context.clearRect(0, 0, width, height);
      context.lineWidth = 1;
      context.strokeStyle = gold;

      for (let i = 0; i < particles.length; i += 1) {
        for (let j = i + 1; j < particles.length; j += 1) {
          const first = particles[i];
          const second = particles[j];
          if (!first || !second) continue;
          const distance = Math.hypot(first.x - second.x, first.y - second.y);
          if (distance >= LINK_DISTANCE) continue;
          context.globalAlpha = (1 - distance / LINK_DISTANCE) * 0.25;
          context.beginPath();
          context.moveTo(first.x, first.y);
          context.lineTo(second.x, second.y);
          context.stroke();
        }
      }

      context.fillStyle = gold;
      context.globalAlpha = 0.62;
      for (const particle of particles) {
        context.beginPath();
        context.arc(particle.x, particle.y, particle.radius, 0, Math.PI * 2);
        context.fill();
      }
      context.globalAlpha = 1;
    };

    const step = (timestamp: number): void => {
      frame = window.requestAnimationFrame(step);
      if (document.hidden || !visible.current) return;
      if (timestamp - lastDrawAt < FRAME_INTERVAL_MS) return;
      lastDrawAt = timestamp;

      for (const particle of particles) {
        particle.x += particle.vx;
        particle.y += particle.vy;
        if (particle.x < 0 || particle.x > width) particle.vx *= -1;
        if (particle.y < 0 || particle.y > height) particle.vy *= -1;
      }
      draw();
    };

    const start = (): void => {
      if (reducedMotion || frame) return;
      frame = window.requestAnimationFrame(step);
    };
    const stop = (): void => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
    };

    readThemeColor();
    resize();
    if (reducedMotion) draw();
    else start();

    const intersection = new IntersectionObserver(
      (entries) => {
        visible.current = entries.some((entry) => entry.isIntersecting);
        if (visible.current) start();
        else stop();
      },
      { threshold: 0 },
    );
    intersection.observe(canvas);

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stop();
      else if (visible.current) start();
    });

    window.addEventListener('resize', () => {
      resize();
      if (reducedMotion) draw();
    });

    const themeObserver = new MutationObserver(() => {
      readThemeColor();
      if (reducedMotion) draw();
    });
    themeObserver.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  }
}
