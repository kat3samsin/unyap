(() => {
  const frame = document.querySelector('.illustration');
  const cat = frame.querySelector('.cat');
  const motion = matchMedia('(any-hover: hover) and (any-pointer: fine) and (prefers-reduced-motion: no-preference)');
  let blinkTimer;

  function scheduleBlink() {
    clearTimeout(blinkTimer);
    cat.classList.remove('blinking');
    if (!motion.matches || document.hidden) return;
    blinkTimer = setTimeout(() => cat.classList.add('blinking'), 3000 + Math.random() * 4000);
  }

  function reset() {
    cat.style.removeProperty('--x');
    cat.style.removeProperty('--y');
  }

  function follow(event) {
    if (event.pointerType !== 'mouse') return reset();
    // Measure the stationary frame so the head never chases its own movement.
    const { left, top, width, height } = frame.getBoundingClientRect();
    if (!width || top + height < 0 || top > innerHeight) return;
    const x = event.clientX - left - width / 2;
    const y = event.clientY - top - height * .467;
    const distance = Math.max(width / 2, Math.hypot(x, y));
    cat.style.setProperty('--x', x / distance);
    cat.style.setProperty('--y', y / distance);
  }

  function updateMotion() {
    reset();
    scheduleBlink();
    if (motion.matches) window.addEventListener('pointermove', follow);
    else window.removeEventListener('pointermove', follow);
  }

  motion.addEventListener('change', updateMotion);
  cat.addEventListener('animationend', event => {
    if (event.animationName === 'blink') scheduleBlink();
  });
  document.addEventListener('visibilitychange', scheduleBlink);
  document.documentElement.addEventListener('pointerleave', reset);
  window.addEventListener('blur', reset);
  updateMotion();
})();
