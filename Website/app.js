(() => {
  'use strict';
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canvas = document.getElementById('forge-canvas');
  if (canvas && !reduceMotion) {
    const context = canvas.getContext('2d', { alpha: true });
    if (context) {
      let width = 0;
      let height = 0;
      let points = [];
      let raf = 0;
      let lastFrame = 0;
      const maxDistance = 145;
      const resize = () => {
        const ratio = Math.min(window.devicePixelRatio || 1, 1.6);
        width = window.innerWidth;
        height = window.innerHeight;
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        const count = Math.min(66, Math.max(22, Math.round((width * height) / 22000)));
        points = Array.from({ length: count }, () => ({
          x: Math.random() * width,
          y: Math.random() * height,
          vx: (Math.random() - 0.5) * 0.28,
          vy: (Math.random() - 0.5) * 0.28,
          radius: 0.7 + Math.random() * 1.1,
        }));
      };
      const draw = (time) => {
        context.clearRect(0, 0, width, height);
        for (let i = 0; i < points.length; i += 1) {
          const point = points[i];
          point.x += point.vx;
          point.y += point.vy;
          if (point.x < -5 || point.x > width + 5) point.vx *= -1;
          if (point.y < -5 || point.y > height + 5) point.vy *= -1;
          for (let j = i + 1; j < points.length; j += 1) {
            const other = points[j];
            const distance = Math.hypot(point.x - other.x, point.y - other.y);
            if (distance < maxDistance) {
              const alpha = (1 - distance / maxDistance) * 0.16;
              context.strokeStyle = 'rgba(238, 153, 91, ' + alpha.toFixed(3) + ')';
              context.lineWidth = 0.7;
              context.beginPath();
              context.moveTo(point.x, point.y);
              context.lineTo(other.x, other.y);
              context.stroke();
            }
          }
          context.fillStyle = 'rgba(129, 220, 186, ' + (0.45 + Math.sin(time / 900 + i) * 0.16) + ')';
          context.beginPath();
          context.arc(point.x, point.y, point.radius, 0, Math.PI * 2);
          context.fill();
        }
      };
      const animate = (time) => {
        if (time - lastFrame > 32) {
          draw(time);
          lastFrame = time;
        }
        raf = window.requestAnimationFrame(animate);
      };
      resize();
      raf = window.requestAnimationFrame(animate);
      window.addEventListener('resize', resize, { passive: true });
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) window.cancelAnimationFrame(raf);
        else raf = window.requestAnimationFrame(animate);
      });
      window.addEventListener('pagehide', () => window.cancelAnimationFrame(raf), { once: true });
    }
  }

  const observer = 'IntersectionObserver' in window && !reduceMotion
    ? new IntersectionObserver((entries, current) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('visible');
            current.unobserve(entry.target);
          }
        });
      }, { threshold: 0.12 })
    : null;
  document.querySelectorAll('.feature-card, .principle-grid article, .band, .roadmap-item, .closing').forEach((element) => {
    element.classList.add('reveal');
    if (observer) observer.observe(element);
    else element.classList.add('visible');
  });

  const toggle = document.querySelector('.menu-toggle');
  const navigation = document.querySelector('.navlinks');
  if (toggle && navigation) {
    toggle.addEventListener('click', () => {
      const open = toggle.getAttribute('aria-expanded') !== 'true';
      toggle.setAttribute('aria-expanded', String(open));
      navigation.classList.toggle('open', open);
    });
    navigation.addEventListener('click', (event) => {
      if (event.target.closest('a')) {
        toggle.setAttribute('aria-expanded', 'false');
        navigation.classList.remove('open');
      }
    });
  }
})();
