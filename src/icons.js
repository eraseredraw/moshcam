// Minimal inline SVG icon set — no external fonts or icon packages.

const PATHS = {
  play: '<polygon points="7 4 20 12 7 20 7 4"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  stretch:
    '<path d="M3 8h6l3 8 3-8h6"/><path d="M3 4v16M21 4v16"/>',
  glide:
    '<path d="M4 7h16M4 12h16M4 17h16"/><path d="M9 4 6 7l3 3M15 14l3 3-3 3"/>',
  break:
    '<path d="m13 2-3 7 5 1-4 7 2 5"/><path d="M4 5l3 2M20 4l-3 3M3 17l4-1M20 16l-3 2"/>',
  clean:
    '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z"/><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z"/>',
  record: '<circle cx="12" cy="12" r="7"/>',
  snap:
    '<path d="M4 8h3l1.5-2h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="3.5"/>',
  settings:
    '<path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="10" cy="17" r="2"/>',
  swap:
    '<path d="M4 8a2 2 0 0 1 2-2h2l1.5-2h5L16 6h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8Z"/><path d="M9 13a3 3 0 0 0 6 0"/><path d="M12 9v1"/>',
  mirror:
    '<path d="M12 3v18"/><path d="m8 8-4 4 4 4M16 8l4 4-4 4"/>',
  fullscreen:
    '<path d="M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  download:
    '<path d="M12 3v12m0 0 4-4m-4 4-4-4"/><path d="M4 17v3h16v-3"/>',
  audio:
    '<path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4"/>',
  pin: '<path d="M9 3h6l-1 6 3 3v2H7v-2l3-3-1-6Z"/><path d="M12 14v7"/>',
  bolt: '<path d="M13 2 5 13h6l-1 9 9-12h-6l1-8Z"/>',
  grid: '<path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  trash:
    '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
};

export function icon(name, size = 18) {
  const body = PATHS[name] || PATHS.info;
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
