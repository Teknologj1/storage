/*
 * Boxly — estimativa de espaço no site da empresa.
 * Botão flutuante:  <script src="https://<boxly>/embed.js" data-empresa="sua-empresa" async></script>
 * Dentro da página: o mesmo, com data-modo="pagina" (o estimador aparece onde o código foi colado).
 * Opcionais: data-unidade="filial", data-texto="Qual box eu preciso?", data-posicao="esquerda".
 */
(function () {
  var script = document.currentScript || (function () {
    var all = document.querySelectorAll('script[src*="embed.js"]');
    return all[all.length - 1];
  })();
  if (!script) return;
  var origin = new URL(script.src, location.href).origin;
  var empresa = script.getAttribute("data-empresa") || "";
  var unidade = script.getAttribute("data-unidade") || "";
  var modo = (script.getAttribute("data-modo") || "botao").toLowerCase();
  var texto = script.getAttribute("data-texto") || "Estimar meu espaço";
  var esquerda = (script.getAttribute("data-posicao") || "").toLowerCase() === "esquerda";
  var page = origin + "/estimar/?embed=1" + (empresa ? "&empresa=" + encodeURIComponent(empresa) : "") + (unidade ? "&unidade=" + encodeURIComponent(unidade) : "");

  function frame(height) {
    var iframe = document.createElement("iframe");
    iframe.src = page;
    iframe.title = "Estimativa de espaço";
    iframe.setAttribute("allow", "camera; clipboard-write");
    iframe.setAttribute("loading", "lazy");
    iframe.style.cssText = "display:block;width:100%;border:0;background:#fff;height:" + height;
    return iframe;
  }
  // The page inside tells its height, so an inline estimator never shows its own scroll bar.
  function followHeight(iframe) {
    window.addEventListener("message", function (event) {
      if (event.origin !== origin || event.source !== iframe.contentWindow || !event.data || event.data.type !== "boxly:height") return;
      var h = Number(event.data.height);
      if (h > 0 && h < 20000) iframe.style.height = Math.ceil(h) + "px";
    });
  }

  if (modo === "pagina") {
    var inline = frame("720px");
    inline.style.borderRadius = "12px";
    followHeight(inline);
    script.parentNode.insertBefore(inline, script);
    return;
  }

  // Floating button + full-screen panel (a sheet on phones).
  function luminance(hex) {
    var c = [1, 3, 5].map(function (i) { var v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  var host = document.createElement("div");
  host.setAttribute("data-boxly", "");
  var root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
  root.innerHTML =
    "<style>" +
    ".open{position:fixed;z-index:2147483000;bottom:20px;" + (esquerda ? "left" : "right") + ":20px;border:0;border-radius:999px;padding:14px 20px;font:700 15px/1.2 system-ui,-apple-system,'Segoe UI',sans-serif;background:#185c46;color:#fff;box-shadow:0 8px 24px rgba(0,0,0,.22);cursor:pointer}" +
    ".open:focus-visible{outline:3px solid #fff;outline-offset:2px}" +
    ".back{position:fixed;inset:0;z-index:2147483001;background:rgba(15,20,18,.55);display:flex;align-items:center;justify-content:center}" +
    ".back[hidden]{display:none}" +
    ".box{position:relative;width:min(760px,100%);height:min(92vh,900px);background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.3)}" +
    ".close{position:absolute;top:8px;right:8px;z-index:1;width:38px;height:38px;border-radius:50%;border:0;background:rgba(255,255,255,.95);box-shadow:0 2px 8px rgba(0,0,0,.2);font:700 20px/1 system-ui;cursor:pointer;color:#18221f}" +
    "iframe{height:100%!important}" +
    "@media(max-width:640px){.back{align-items:flex-end}.box{width:100%;height:94vh;border-radius:16px 16px 0 0}.open{bottom:14px;" + (esquerda ? "left" : "right") + ":14px}}" +
    "</style>" +
    '<button class="open" type="button"></button><div class="back" hidden role="dialog" aria-modal="true" aria-label="Estimativa de espaço"><div class="box"><button class="close" type="button" aria-label="Fechar">×</button></div></div>';
  var open = root.querySelector(".open");
  var back = root.querySelector(".back");
  var box = root.querySelector(".box");
  open.textContent = texto;
  var iframe;
  var overflow = "";
  function show() {
    if (!iframe) { iframe = frame("100%"); iframe.removeAttribute("loading"); box.appendChild(iframe); }
    overflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    back.hidden = false;
    open.hidden = true;
    root.querySelector(".close").focus();
  }
  function hide() {
    back.hidden = true;
    open.hidden = false;
    document.documentElement.style.overflow = overflow;
    open.focus();
  }
  open.addEventListener("click", show);
  root.querySelector(".close").addEventListener("click", hide);
  back.addEventListener("click", function (event) { if (event.target === back) hide(); });
  document.addEventListener("keydown", function (event) { if (event.key === "Escape" && !back.hidden) hide(); });
  (document.body || document.documentElement).appendChild(host);

  // The company's color on the button (set in the panel: Operação → Aparência).
  if (empresa) {
    fetch(origin + "/api/public/v1/tenants/" + encodeURIComponent(empresa) + "/brand").then(function (r) { return r.ok ? r.json() : null; }).then(function (brand) {
      if (!brand || !/^#[0-9a-f]{6}$/i.test(brand.color || "")) return;
      open.style.background = brand.color;
      var l = luminance(brand.color);
      // White or dark text, whichever reads better on the company's color.
      open.style.color = 1.05 / (l + 0.05) >= (l + 0.05) / 0.066 ? "#fff" : "#18221f";
    }).catch(function () { /* default color */ });
  }
})();
