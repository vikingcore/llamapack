import { h, icon } from './dom.js';
import { lsGet, lsSet, R } from './state.js';

const modes = { system: 'monitor', light: 'sun', dark: 'moon' };
const colors = ['amber', 'coral', 'rose', 'violet', 'ocean', 'mint'];
const skins = {
  aim: 'AIM 5.9',
  win98: 'Windows 98',
  winamp: 'Winamp Classic',
  geo: 'GeoCities',
  myspace: 'MySpace 2006',
  mirc: 'mIRC',
  ipb: 'Invision Power Board',
  y2k: 'Y2K cyber',
  lj: 'LiveJournal',
  bbs: 'BBS terminal',
  aero: 'Frutiger Aero',
  forum: '2000s forum',
  ezboard: 'ezboard',
  chan: 'Imageboard',
};
const title = (id) => id[0].toUpperCase() + id.slice(1);
const root = document.documentElement.dataset;
let countedVisit = false;
const colorName = h('span', { class: 'muted' });

// Keep the modern mode and color when switching to a retro theme. Picking a
// swatch from a retro theme restores the user's last modern mode.
function choose(key, value) {
  root[key] = value;
  lsSet(key, value);
  if (key !== 'skin' && root.skin) {
    root.skin = '';
    lsSet('skin', '');
  }
  sync();
  R.scrollBottom?.();
}

function option(key, value, label, ...content) {
  return h('label', { class: 'theme-option', title: label },
    h('input', { type: 'radio', name: key === 'color' ? 'color' : 'appearance', value, 'aria-label': label,
      onchange: () => choose(key, value) }), ...content);
}

export const themePicker = h('div', { id: 'themes', popover: 'auto', role: 'dialog', 'aria-label': 'Appearance' },
  h('div', { class: 'row' }, h('strong', { class: 'grow' }, 'Appearance'),
    h('button', { class: 'icon-btn sm', 'aria-label': 'Close', popovertarget: 'themes', popovertargetaction: 'hide' }, icon('x', 15))),
  h('div', { class: 'theme-modes' }, Object.entries(modes).map(([mode, glyph]) =>
    option('theme', mode, title(mode), icon(glyph, 15), title(mode)))),
  h('div', { class: 'theme-heading' }, 'Color', colorName),
  h('div', { class: 'theme-colors' }, colors.map((color) =>
    option('color', color, title(color), h('span', { 'data-color': color }, icon('check', 16))))),
  h('div', { class: 'theme-heading' }, 'Retro themes'),
  h('div', { class: 'theme-skins' }, Object.entries(skins).map(([skin, label]) =>
    option('skin', skin, label, h('span', { class: 'preview ' + skin }), label, icon('check', 16)))));

function sync() {
  const skin = Object.hasOwn(skins, root.skin) ? root.skin : '';
  const mode = Object.hasOwn(modes, root.theme) ? root.theme : 'system';
  const color = colors.includes(root.color) ? root.color : 'amber';
  // One visit per page that displays GeoCities, even if the user switches back and forth.
  if (skin === 'geo' && !countedVisit) {
    const visits = (Number(lsGet('geoVisits', 0)) || 0) + 1;
    countedVisit = true;
    lsSet('geoVisits', visits);
    document.documentElement.style.setProperty('--geo-visits', JSON.stringify(String(visits).padStart(6, '0')));
  }
  colorName.textContent = skin ? '' : title(color);
  for (const radio of themePicker.querySelectorAll('input')) {
    radio.checked = radio.name === 'color' ? !skin && radio.value === color : radio.value === (skin || mode);
  }
}
sync();
