import { closesAt, startsAt } from './event.js';

const menu = document.querySelector('.menu-toggle');
const nav = document.querySelector('#site-nav');
function toggleMenu(open) {
  menu.setAttribute('aria-expanded', String(open));
  menu.setAttribute('aria-label', `${open ? 'Hide' : 'Show'} navigation`);
  nav.classList.toggle('open', open);
}
menu.addEventListener('click', () => toggleMenu(menu.getAttribute('aria-expanded') === 'false'));
nav.addEventListener('click', event => { if (event.target.closest('a')) toggleMenu(false); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && nav.classList.contains('open')) {
    toggleMenu(false);
    menu.focus();
  }
});

const clock = document.querySelector('.countdown');
const time = Object.fromEntries([...clock.querySelectorAll('[data-time]')].map(node => [node.dataset.time, node]));
const register = document.querySelectorAll('[data-registration]');
function tick() {
  const now = Date.now();
  const seconds = Math.max(0, Math.ceil((startsAt - now) / 1000));
  const parts = [Math.floor(seconds / 86400), Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60];
  for (const [index, node] of Object.values(time).entries()) node.textContent = String(parts[index]).padStart(2, '0');
  if (!seconds) {
    clock.hidden = true;
    document.querySelector('#countdown-label').textContent = 'RETREAT DATES · 12–13 FEBRUARY 2027';
  }
  if (now >= closesAt && !register[0].classList.contains('closed')) {
    for (const link of register) {
      link.classList.add('closed');
      link.textContent = 'Registration is closed';
      link.removeAttribute('href');
      link.setAttribute('aria-disabled', 'true');
    }
  }
}
tick();
setInterval(tick, 1000);

const track = document.querySelector('.gallery-track');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const pause = document.querySelector('[data-toggle]');
let playing = !motion.matches;
let hovered = false;
let visible = false;
function setPlaying(value) {
  playing = value;
  pause.setAttribute('aria-label', `${playing ? 'Pause' : 'Play'} slideshow`);
  pause.querySelector('use').setAttribute('href', `/icons.svg#${playing ? 'pause' : 'play'}`);
}
function move(direction) {
  const max = track.scrollWidth - track.clientWidth;
  const step = track.children[1].offsetLeft - track.children[0].offsetLeft;
  let left = track.scrollLeft + step * direction;
  if (direction > 0 && track.scrollLeft >= max - 3) left = 0;
  if (direction < 0 && track.scrollLeft <= 3) left = max;
  track.scrollTo({ left, behavior: motion.matches ? 'instant' : 'smooth' });
}
setPlaying(playing);
motion.addEventListener('change', event => setPlaying(!event.matches));
pause.addEventListener('click', () => setPlaying(!playing));
function manual(direction) { setPlaying(false); move(direction); }
document.querySelector('[data-previous]').addEventListener('click', () => manual(-1));
document.querySelector('[data-next]').addEventListener('click', () => manual(1));
track.addEventListener('keydown', event => {
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    manual(event.key === 'ArrowLeft' ? -1 : 1);
  }
});
track.addEventListener('pointerenter', () => { hovered = true; });
track.addEventListener('pointerleave', () => { hovered = false; });
track.addEventListener('touchstart', () => setPlaying(false), { passive: true });
new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; }, { threshold: .35 }).observe(track);
setInterval(() => {
  if (playing && visible && !hovered && !document.hidden && document.activeElement !== track) move(1);
}, 4200);
