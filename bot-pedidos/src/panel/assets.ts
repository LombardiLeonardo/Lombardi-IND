/** CSS y JS del panel. Van como archivos aparte para poder usar una CSP estricta (sin código en línea). */

export const CSS = `
:root { --bg:#f6f4f0; --card:#fff; --ink:#1d1b18; --muted:#6b665e; --line:#e3ded5; --accent:#c2410c; --ok:#15803d; --bad:#b91c1c; --on-color:#fff; }
@media (prefers-color-scheme: dark) { :root { --bg:#17150f; --card:#221f19; --ink:#f3efe7; --muted:#a8a194; --line:#3a352c; --accent:#fb923c; --ok:#4ade80; --bad:#f87171; --on-color:#17150f; } }
* { box-sizing: border-box; }
body { margin:0; font:16px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background:var(--bg); color:var(--ink); }
main { max-width:640px; margin:0 auto; padding:16px; }
header { position:sticky; top:0; background:var(--card); border-bottom:1px solid var(--line); z-index:1; }
header .top { display:flex; justify-content:space-between; align-items:center; padding:10px 16px 0; max-width:640px; margin:0 auto; }
header nav { display:flex; max-width:640px; margin:0 auto; }
header nav a { flex:1; text-align:center; padding:12px 0; color:var(--muted); text-decoration:none; border-bottom:3px solid transparent; font-weight:600; }
header nav a.on { color:var(--ink); border-color:var(--accent); }
h1 { font-size:1.5rem; margin:8px 0; } h2 { font-size:1.1rem; margin:20px 0 8px; }
a { color:var(--accent); }
.card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:14px; margin:10px 0; }
.row { display:flex; justify-content:space-between; align-items:center; gap:8px; }
.muted { color:var(--muted); font-size:.92rem; }
.badge { font-size:.8rem; padding:2px 8px; border-radius:99px; background:var(--accent); color:var(--on-color); }
.order ul { margin:8px 0; padding-left:20px; }
.order.st-preparando .badge { background:#b45309; } .order.st-listo .badge { background:var(--ok); }
.order.st-entregado { opacity:.6; } .order.st-entregado .badge { background:var(--muted); }
.order.st-cancelado { opacity:.55; } .order.st-cancelado .badge { background:#9b4a4a; color:#fff; } .order.st-cancelado ul { text-decoration:line-through; }
.order form > button:last-child { width:100%; margin-top:10px; }
.msg.warn { background:transparent; border:2px solid var(--accent); margin:10px 0; } .msg.warn .button { margin-top:8px; }
.order.new { animation: flash 2s ease-out; }
@keyframes flash { from { box-shadow:0 0 0 4px var(--accent); } to { box-shadow:none; } }
.product { display:flex; align-items:center; gap:12px; }
.product .grow { flex:1; color:inherit; text-decoration:none; }
.product.off .grow { opacity:.5; text-decoration:line-through; }
label { display:block; margin:10px 0; font-weight:600; }
label.check { display:flex; gap:10px; align-items:center; }
input, textarea { display:block; width:100%; margin-top:4px; padding:12px; font:inherit; border:1px solid var(--line); border-radius:10px; background:var(--bg); color:var(--ink); }
input[type=checkbox] { width:24px; height:24px; margin:0; }
table.hours { width:100%; border-collapse:collapse; } table.hours th { text-align:left; font-weight:600; padding-right:6px; }
table.hours td { padding:4px 0; white-space:nowrap; } table.hours input { display:inline-block; width:auto; padding:8px; }
@media (max-width:480px) { table.hours tr { display:block; padding:6px 0; border-bottom:1px solid var(--line); } table.hours th, table.hours td { display:block; } }
button, .button { display:inline-block; min-height:44px; padding:10px 18px; font:inherit; font-weight:600; border:0; border-radius:10px; background:var(--accent); color:var(--on-color); cursor:pointer; text-decoration:none; }
button.secondary { background:transparent; color:var(--ok); border:2px solid var(--ok); }
button.danger { background:var(--bad); }
button.secondary.cancel { color:var(--bad); border-color:var(--bad); }
button.link { background:none; color:var(--muted); padding:0; min-height:0; text-decoration:underline; }
form > button:last-child { width:100%; margin-top:8px; }
.product form > button, .row button { width:auto; margin:0; min-width:96px; }
.msg { padding:10px 14px; border-radius:10px; } .msg.error { background:var(--bad); color:var(--on-color); } .msg.ok { background:var(--ok); color:var(--on-color); }
`;

/** Pedidos en vivo (consulta cada 10 s), aviso sonoro y confirmación antes de borrar. */
export const JS = `
"use strict";
document.addEventListener("submit", function (e) {
  var msg = e.target.getAttribute("data-confirm");
  if (msg && !window.confirm(msg)) e.preventDefault();
});

(function () {
  var list = document.getElementById("orders");
  if (!list) return;
  var last = Number(list.dataset.last) || 0;
  var audio = null;
  var pending = 0;
  var btn = document.getElementById("sound");
  var offline = document.getElementById("offline");
  var title = document.title;

  function beep() {
    if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
    if (!audio) return;
    [0, 0.35, 0.7].forEach(function (t) {
      var o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(audio.destination);
      var s = audio.currentTime + t;
      g.gain.setValueAtTime(0.4, s); g.gain.exponentialRampToValueAtTime(0.001, s + 0.3);
      o.start(s); o.stop(s + 0.3);
    });
  }

  btn.addEventListener("click", function () {
    // El celular solo deja sonar después de que la persona toca algo.
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) { btn.textContent = "Este navegador no permite sonido"; return; }
    audio = audio || new Ctx();
    audio.resume();
    btn.textContent = "🔔 Sonido activado";
    btn.disabled = true;
    beep();
  });

  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) { pending = 0; document.title = title; }
  });

  function check() {
    fetch("/panel/pedidos.json?desde=" + last, { credentials: "same-origin", cache: "no-store" })
      .then(function (r) {
        if (r.status === 401) { location.href = "/panel/login"; throw new Error("sesion"); }
        if (!r.ok) throw new Error("http " + r.status);
        return r.json();
      })
      .then(function (data) {
        offline.hidden = true;
        if (!data.orders.length) return;
        var empty = document.getElementById("empty");
        if (empty) empty.remove();
        data.orders.slice().reverse().forEach(function (o) {
          list.insertAdjacentHTML("afterbegin", o.html);
          list.firstElementChild.classList.add("new");
        });
        last = data.last;
        if (document.hidden) { pending += data.orders.length; document.title = "(" + pending + ") " + title; }
        beep();
      })
      .catch(function () { offline.hidden = false; })
      .finally(function () { setTimeout(check, 10000); });
  }
  setTimeout(check, 10000);
})();
`;
