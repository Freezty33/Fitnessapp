// Strive — thèmes (préférence par appareil, localStorage). Chargé en <head> pour éviter tout flash.
(function () {
  var THEMES = {
    sunset: { name: 'Sunset orange', bg: '#14100D', accent: '#FF8A3D', card: '#271F19', text: '#FFF4EA' },
    lime:   { name: 'Sombre lime',   bg: '#0B0B0D', accent: '#C8FF00', card: '#1B1B20', text: '#F4F4F5' },
    light:  { name: 'Clair épuré',   bg: '#F3F4F7', accent: '#FF4D2E', card: '#FFFFFF', text: '#12141C' },
    violet: { name: 'Premium violet', bg: '#050507', accent: '#7C5CFF', card: '#14141D', text: '#FFFFFF' },
    aurora: { name: 'Aurora menthe', bg: '#06131A', accent: '#2DE2C6', card: '#10303A', text: '#EAFBF8' }
  };
  var DEFAULT = 'sunset';
  function get() { try { var t = localStorage.getItem('mf_theme'); return THEMES[t] ? t : DEFAULT; } catch (e) { return DEFAULT; } }
  function photos() { try { return localStorage.getItem('mf_photos') !== '0'; } catch (e) { return true; } }
  function apply() {
    var t = get(), root = document.documentElement;
    root.setAttribute('data-theme', t);
    root.setAttribute('data-photo', photos() ? '1' : '0');
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', THEMES[t].bg);
  }
  function setTheme(t) {
    if (!THEMES[t]) return;
    try { localStorage.setItem('mf_theme', t); } catch (e) {}
    apply();
    if (typeof window.onThemeChange === 'function') window.onThemeChange(t);
  }
  function setPhotos(on) {
    try { localStorage.setItem('mf_photos', on ? '1' : '0'); } catch (e) {}
    apply();
  }
  window.StriveTheme = { THEMES: THEMES, get: get, photos: photos, set: setTheme, setPhotos: setPhotos, apply: apply };
  apply();
  document.addEventListener('DOMContentLoaded', apply);
})();
