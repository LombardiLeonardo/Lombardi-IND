// Tema claro u oscuro elegido por el visitante. Se carga en el <head> (sin defer)
// para aplicar el tema antes de pintar la página y evitar un parpadeo.
// Si el visitante nunca eligió, se usa el tema del sistema y se lo sigue si cambia.
(function () {
  var CLAVE = 'tema';
  var COLOR = { claro: '#f8f8f4', oscuro: '#0f0f0f' };
  var sistema = window.matchMedia('(prefers-color-scheme: dark)');

  function guardado() {
    try { return localStorage.getItem(CLAVE); } catch (e) { return null; }
  }

  function aplicar(tema) {
    var raiz = document.documentElement;
    raiz.setAttribute('data-tema', tema);
    document.querySelectorAll('meta[name="theme-color"]').forEach(function (m) {
      m.setAttribute('content', COLOR[tema]);
    });
    var btn = document.querySelector('.tema-btn');
    if (btn) {
      var otro = tema === 'oscuro' ? 'claro' : 'oscuro';
      btn.setAttribute('aria-label', 'Cambiar a tema ' + otro);
      btn.setAttribute('title', 'Cambiar a tema ' + otro);
    }
  }

  var inicial = guardado();
  aplicar(inicial === 'claro' || inicial === 'oscuro' ? inicial : (sistema.matches ? 'oscuro' : 'claro'));

  sistema.addEventListener('change', function (e) {
    if (!guardado()) aplicar(e.matches ? 'oscuro' : 'claro');
  });

  document.addEventListener('DOMContentLoaded', function () {
    var btn = document.querySelector('.tema-btn');
    if (!btn) return;
    aplicar(document.documentElement.getAttribute('data-tema'));
    btn.addEventListener('click', function () {
      var nuevo = document.documentElement.getAttribute('data-tema') === 'oscuro' ? 'claro' : 'oscuro';
      try { localStorage.setItem(CLAVE, nuevo); } catch (e) { /* modo privado: solo para esta visita */ }
      aplicar(nuevo);
    });
  });
})();
