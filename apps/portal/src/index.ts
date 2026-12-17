import { STORAGE_MODES, TYPICAL_ITEMS, boxFloorAreaM2, boxVolumeM3, categoryLabel, confidenceLabel, estimateSpace, findTypicalItem, formatNumber, itemVolumeM3, statusLabel, storageFlags, storageLabel, storageMode, type StorageMode } from "@espaco/estimation";
async function videoToFrames(file: File): Promise<Blob[]> {
 const url=URL.createObjectURL(file);const video=document.createElement("video");video.muted=true;video.playsInline=true;try{await new Promise<void>((resolve,reject)=>{video.onloadedmetadata=()=>resolve();video.onerror=()=>reject(new Error("Este formato de vídeo não pôde ser lido neste navegador."));video.src=url});if(!Number.isFinite(video.duration)||video.duration>60)throw new Error("Use vídeos de até 60 segundos.");const count=Math.min(8,Math.max(2,Math.ceil(video.duration/5)));const canvas=document.createElement("canvas");const scale=Math.min(1,1280/video.videoWidth);canvas.width=Math.round(video.videoWidth*scale);canvas.height=Math.round(video.videoHeight*scale);const frames:Blob[]=[];for(let i=0;i<count;i++){const time=video.duration*(i+1)/(count+1);await new Promise<void>((resolve,reject)=>{video.onseeked=()=>resolve();video.onerror=()=>reject(new Error("Falha ao percorrer o vídeo."));video.currentTime=time});const context=canvas.getContext("2d");if(!context)throw new Error("Não foi possível ler quadros do vídeo.");context.drawImage(video,0,0,canvas.width,canvas.height);frames.push(await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error("Falha ao gerar quadro.")),"image/jpeg",0.86)))}return frames}finally{URL.revokeObjectURL(url);video.removeAttribute("src");video.load()}}
const UPLOAD_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
// Keeps each upload under the API limit (4 MB on Vercel): large or unsupported images are re-encoded as JPEG.
const MAX_DIRECT_UPLOAD_BYTES = 3 * 1024 * 1024;
async function prepareImage(file: File): Promise<Blob> {
  if (UPLOAD_TYPES.has(file.type) && file.size <= MAX_DIRECT_UPLOAD_BYTES) return file;
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error("Não foi possível ler a imagem " + file.name + ". Use JPEG, PNG ou WebP."); }
  try {
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Não foi possível preparar a imagem " + file.name + ".");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Falha ao preparar a imagem " + file.name + ".")), "image/jpeg", 0.85));
  } finally { bitmap.close(); }
}
/** Reads a JSON response; a non-JSON body (e.g. a platform error page) becomes a readable error. */
async function readJson(response: Response): Promise<any> {
  const text = await response.text();
  try { return text ? JSON.parse(text) : {}; }
  catch { return { error: "invalid_response", message: "A API respondeu de forma inesperada (HTTP " + response.status + "). Tente novamente em instantes." }; }
}
/**
 * Embed:
 * <script type="module" src="https://cdn.example.com/space-estimator.js"></script>
 * <space-estimator api-base="https://app.example.com/api" tenant-id="public-tenant-id"></space-estimator>
 * Never put provider secrets in page markup. The server must enforce origin allowlists and quotas.
 */
const m = (value: number) => Number(value).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
/** Items next to the recommended box (or the closest boxes): floor area and volume of each. */
function spaceComparison(result: any): HTMLElement {
  const wrap = document.createElement("div");
  const table = document.createElement("table");
  table.className = "compare";
  const row = (name: string, detail: string, area: number, volume: number, strong = false) => {
    const tr = document.createElement("tr");
    const cells = [name, formatNumber(area) + " m²", formatNumber(volume) + " m³"];
    cells.forEach((text, i) => {
      const td = document.createElement("td");
      const value = strong && i > 0 ? document.createElement("strong") : document.createTextNode(text);
      if (value instanceof HTMLElement) { value.textContent = text; value.style.fontSize = "14px"; }
      td.append(value);
      if (i === 0 && detail) { const small = document.createElement("small"); small.textContent = detail; td.append(small); }
      tr.append(td);
    });
    return tr;
  };
  const head = document.createElement("thead");
  head.innerHTML = "<tr><th></th><th>Área</th><th>Volume</th></tr>";
  const body = document.createElement("tbody");
  body.append(row("Seus itens", "área de piso necessária", result.estimatedFloorAreaM2, result.totalVolumeM3, true));
  const boxes: any[] = result.recommendation ? [result.recommendation.box] : (result.alternatives ?? []);
  for (const box of boxes) {
    body.append(row(box.label, m(box.usableLengthM) + " × " + m(box.usableWidthM) + " × " + m(box.usableHeightM) + " m", boxFloorAreaM2(box), boxVolumeM3(box)));
  }
  table.append(head, body);
  wrap.append(table);
  if (result.recommendation) {
    const box = result.recommendation.box;
    const used = Math.min(100, Math.round(result.estimatedFloorAreaM2 / boxFloorAreaM2(box) * 100));
    const meter = document.createElement("div");
    meter.className = "meter";
    meter.setAttribute("role", "img");
    meter.setAttribute("aria-label", "Ocupação do piso: " + used + "%");
    const bar = document.createElement("i");
    bar.style.width = used + "%";
    meter.append(bar);
    const caption = document.createElement("div");
    caption.className = "muted";
    caption.textContent = "Seus itens ocupam cerca de " + used + "% do piso deste box · sobram cerca de " + formatNumber(Math.max(0, boxVolumeM3(box) - result.totalVolumeM3)) + " m³ de volume.";
    wrap.append(meter, caption);
  } else if (boxes.length) {
    const caption = document.createElement("div");
    caption.className = "muted";
    caption.textContent = "Nenhum box disponível comporta todos os itens. Acima, os boxes disponíveis para comparar.";
    wrap.append(caption);
  }
  return wrap;
}

/** Read-only list of the confirmed items: quantity, A × L × P, how to store and volume. */
function itemsSummary(items: any[]): HTMLElement {
  const details = document.createElement("details");
  details.className = "items";
  const summary = document.createElement("summary");
  summary.textContent = "Itens considerados (" + items.length + ")";
  const table = document.createElement("table");
  table.className = "inventory";
  table.innerHTML = '<thead><tr><th>Item</th><th>Qtd.</th><th>A × L × P (m)</th><th>Guardar</th><th>Volume</th></tr></thead>';
  const body = document.createElement("tbody");
  for (const item of items) {
    const tr = document.createElement("tr");
    const cells = [categoryLabel(item.category), String(item.quantity),
      [item.dimensionsM.height, item.dimensionsM.length, item.dimensionsM.width].map(m).join(" × "),
      storageLabel(item), formatNumber(itemVolumeM3(item)) + " m³"];
    cells.forEach((text, i) => {
      const cell = document.createElement(i === 0 ? "th" : "td");
      cell.textContent = text;
      tr.append(cell);
    });
    body.append(tr);
  }
  table.append(body);
  const scroll = document.createElement("div");
  scroll.className = "invscroll";
  scroll.append(table);
  details.append(summary, scroll);
  return details;
}

/** Names of the AI providers, as shown to the customer. */
const PROVIDER_NAMES: Record<string, string> = { openai: "OpenAI", anthropic: "Anthropic (Claude)" };

/** One editable line of the review table. `name` is set only on lines the customer added. */
interface ReviewRow {
  base: any; name: HTMLInputElement | null;
  quantity: HTMLInputElement; height: HTMLInputElement; length: HTMLInputElement; width: HTMLInputElement;
  storage: HTMLSelectElement; volume: HTMLElement; row: HTMLTableRowElement;
}
type Photo = { assetId: string; sha256: string; view: "front" | "side" };

class SpaceEstimatorElement extends HTMLElement {
  private readonly root: ShadowRoot;
  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });
  }

  private privacyUrl(): string {
    return this.getAttribute("privacy-url") ?? "/privacidade/";
  }

  // The page can set privacy-url after the links are drawn (another operation's policy).
  static get observedAttributes(): string[] { return ["privacy-url"]; }
  attributeChangedCallback(name: string): void {
    if (name !== "privacy-url") return;
    for (const link of this.root.querySelectorAll<HTMLAnchorElement>(".privacylink")) link.href = this.privacyUrl();
  }

  private api(path: string): string {
    return (this.getAttribute("api-base") ?? "").replace(/\/$/, "") + path;
  }

  connectedCallback(): void {
    this.root.innerHTML =
      '<style>' +
      ':host{font:14px/1.45 system-ui,sans-serif;color:#18221f}*{box-sizing:border-box}' +
      '.launch{border:0;border-radius:9px;background:var(--brand,#185c46);color:var(--brand-on,#fff);padding:12px 16px;font:700 14px system-ui;cursor:pointer}' +
      '.panel{display:none;position:fixed;z-index:2147483000;right:20px;bottom:20px;width:min(600px,calc(100vw - 32px));height:min(680px,calc(100vh - 40px));border:1px solid #dce5de;border-radius:16px;background:#fff;box-shadow:0 20px 60px #1233;overflow:hidden}' +
      // inline (the customer page inside another company's site): the estimator is part of the page, no pop-up.
      ':host([inline]) .panel{display:flex;flex-direction:column;position:static;width:100%;height:auto;border-radius:12px;box-shadow:none}:host([inline]) .launch,:host([inline]) .close{display:none}' +
      '.panel.open{display:flex;flex-direction:column}.head{display:flex;justify-content:space-between;align-items:center;padding:12px 16px;border-bottom:1px solid #e4eae5;font-weight:700}' +
      '.close{border:0;background:transparent;font-size:22px;cursor:pointer;color:#65736d}.body{padding:18px;overflow:auto;container-type:inline-size}h2{font-size:21px;margin:0 0 6px}.muted{color:#65736d;font-size:13px}' +
      '.drop{margin:16px 0;border:1px dashed #a9c1b0;border-radius:12px;padding:22px;text-align:center;background:#f8faf7}.files{font-size:12px;color:#65736d;margin:8px 0}' +
      '.pick{display:inline-block;border:1px solid var(--brand-text,#185c46);border-radius:8px;padding:9px 13px;color:var(--brand-text,#185c46);font-weight:700;cursor:pointer;background:#fff}.pick:focus-within{outline:2px solid var(--brand-text,#185c46);outline-offset:2px}' +
      '.pick input{position:absolute;width:1px;height:1px;opacity:0;overflow:hidden}.picks{display:flex;flex-wrap:wrap;gap:8px;justify-content:center}.pick.camera{display:none;background:var(--brand,#185c46);color:var(--brand-on,#fff)}@media (pointer:coarse){.pick.camera{display:inline-block}}' +
      '.thumbs{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin:4px 0 6px}.thumb{position:relative;width:64px;height:64px;border-radius:9px;overflow:hidden;border:1px solid #d5e2d9;background:var(--brand-soft,#edf5ee);display:flex;align-items:center;justify-content:center;font-size:11px;color:#3d4a45;font-weight:700}.thumb img{width:100%;height:100%;object-fit:cover}.thumb button{position:absolute;top:2px;right:2px;width:22px;height:22px;border:0;border-radius:50%;background:#18221fcc;color:#fff;font-size:14px;line-height:1;cursor:pointer;padding:0}.consentline{display:block;margin:10px 0 14px}' +
      '.primary{border:0;border-radius:8px;padding:10px 13px;background:var(--brand,#185c46);color:var(--brand-on,#fff);font-weight:700;cursor:pointer}.notice{margin:12px 0;padding:10px;border-radius:8px;background:#fff6e9;color:#76542e;font-size:12px}' +
      '.resultbox{margin:12px 0;padding:15px;border-radius:12px;background:var(--brand-soft,#edf5ee)}.resultbox strong{font-size:20px}.line{padding:5px 0}' +
      '.itemvol{font-size:12px;color:var(--brand-text,#185c46);font-weight:800;white-space:nowrap}.invwrap{overflow-x:auto;margin:10px -4px 4px;padding:0 4px}.inventory{width:100%;border-collapse:collapse;font-size:13px}.inventory th,.inventory td{padding:6px 4px;border-bottom:1px solid #e4eae5;text-align:center;vertical-align:middle}.inventory thead th{font-size:10px;letter-spacing:.05em;text-transform:uppercase;color:#65736d;font-weight:800;white-space:nowrap;border-bottom:2px solid #dce5de}.inventory tbody th{text-align:left;font-weight:700;min-width:84px}.invwrap .inventory tbody th,.invwrap .inventory thead th:first-child{position:sticky;left:0;z-index:1;background:#fff;box-shadow:6px 0 6px -6px #1232}.items .inventory td:nth-child(3){white-space:nowrap;font-variant-numeric:tabular-nums}.items .inventory td:last-child{white-space:nowrap}@container (max-width:470px){.inventory .nameinput{min-width:0}.invwrap .inventory thead{display:none}.invwrap .inventory tr{display:grid;grid-template-columns:repeat(4,minmax(0,1fr)) 84px;gap:4px 6px;align-items:end;padding:10px 0;border-bottom:1px solid #e4eae5}.invwrap .inventory tbody th{grid-column:1/4;grid-row:1;position:static;box-shadow:none;border:0;padding:0;min-width:0;font-size:14px}.invwrap .inventory td{border:0;padding:0;text-align:left}.invwrap .inventory td.vol{grid-column:4;grid-row:1;text-align:right;align-self:center}.invwrap .inventory td.del{grid-column:5;grid-row:1;text-align:right;align-self:center}.invwrap .inventory td.vol::before,.invwrap .inventory td.del::before{display:none}.invwrap .inventory td::before{content:attr(data-label);display:block;font-size:10px;letter-spacing:.04em;text-transform:uppercase;color:#65736d;font-weight:800;margin-bottom:2px}.invwrap .inventory input[type=number],.invwrap .inventory select{width:100%}.items .inventory{font-size:12px}.items .inventory th,.items .inventory td{padding:6px 2px}.items .inventory thead th{white-space:normal;letter-spacing:.02em}.items .inventory tbody th{min-width:0}}.inventory input[type=number]{width:52px;padding:6px 4px;border:1px solid #c9d6cd;border-radius:7px;font:inherit;text-align:center;background:#fff}.inventory input[type=number]:focus{outline:2px solid var(--brand-text,#185c46);outline-offset:1px;border-color:var(--brand-text,#185c46)}.inventory select{padding:6px 4px;border:1px solid #c9d6cd;border-radius:7px;font:inherit;background:#fff;color:#18221f;cursor:pointer}.inventory select:focus{outline:2px solid var(--brand-text,#185c46);outline-offset:1px;border-color:var(--brand-text,#185c46)}.legend{margin:6px 0 0;font-size:12px}.totals{display:flex;flex-direction:column;gap:2px;margin:12px 0;padding:10px 12px;border-radius:10px;background:var(--brand-soft,#f1f6f2);border:1px solid #d5e2d9;border-left:4px solid var(--brand-text,#185c46);color:#18221f;font-size:13px}.totlabel{font-size:10px;letter-spacing:.08em;text-transform:uppercase;font-weight:800;color:#65736d}.totvalues{display:flex;flex-wrap:wrap;gap:4px 16px}.totvalues b{font-size:16px}.primary.wide{display:block;width:100%;padding:13px 16px;font-size:15px;box-shadow:0 6px 16px rgba(24,92,70,.25)}.primary:hover{background:var(--brand-dark,#0f4433)}.primary:disabled{opacity:.6;cursor:wait}.items{margin-top:10px}.invscroll{overflow-x:auto}.items summary{cursor:pointer;font-weight:700;color:var(--brand-text,#185c46);padding:4px 0}' +
      '.compare{width:100%;border-collapse:collapse;margin:10px 0 6px;font-size:13px;background:#fff;border-radius:10px;overflow:hidden}.compare th,.compare td{padding:8px 10px;text-align:right;border-bottom:1px solid #e4eae5}.compare th:first-child,.compare td:first-child{text-align:left}.compare td:not(:first-child),.compare th{white-space:nowrap}.compare td:first-child{width:100%}' +
      '.compare thead th{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#65736d;background:#f6f8f5}.compare tr:last-child td{border-bottom:0}.compare small{display:block;color:#65736d;font-weight:400}' +
      '.meter{height:8px;border-radius:8px;background:#d5e2d9;overflow:hidden;margin:6px 0 2px}.meter i{display:block;height:100%;background:var(--brand,#185c46);border-radius:8px}' +
      '.tips{margin:12px 0 0;padding:9px 12px;border-radius:10px;background:#f6f8f5;border:1px solid #e4eae5;font-size:12.5px;color:#3d4a45}.tips b{color:#18221f}.tips ul{margin:3px 0 0;padding-left:18px}.tips li{margin:1px 0}' +
      '.inventory .nameinput{width:100%;min-width:150px;padding:6px 7px;border:1px solid #c9d6cd;border-radius:7px;font:inherit;font-weight:700;background:#fff}.inventory .nameinput:focus{outline:2px solid var(--brand-text,#185c46);outline-offset:1px;border-color:var(--brand-text,#185c46)}.inventory input[aria-invalid=true]{border-color:#c9874a;background:#fff6e9}' +
      '.inventory td.del{width:30px;padding-left:0;padding-right:0}.del button{border:0;background:transparent;color:#76542e;font-size:19px;line-height:1;width:28px;height:28px;border-radius:7px;cursor:pointer}.del button:hover,.del button:focus-visible{background:#fff6e9;outline:none}' +
      '.secondary{border:1px solid var(--brand-text,#185c46);border-radius:8px;padding:9px 13px;background:#fff;color:var(--brand-text,#185c46);font-weight:700;cursor:pointer}.secondary:hover{background:var(--brand-soft,#edf5ee)}.addrow{display:block;width:100%;margin:8px 0 2px;border-style:dashed}' +
      '.failbox{margin:12px 0;padding:14px;border-radius:12px;background:#fff6e9;border:1px solid #f0dcc0;color:#76542e}.failbox strong{display:block;font-size:15px;margin-bottom:4px}.failbox .actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}' +
      '.formerror{margin:8px 0;padding:8px 10px;border-radius:8px;background:#fff1e8;color:#76542e;font-size:13px;font-weight:700}' +
      '.network{margin:14px 0;padding:14px;border:1px solid var(--brand,#185c46);border-radius:12px;background:#fff}.network h3{margin:0 0 2px;font-size:16px}.netlist{display:grid;gap:8px;margin-top:10px}' +
      '.netopt{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border:1px solid #d5e2d9;border-radius:10px;cursor:pointer}.netopt:has(input:checked){border-color:var(--brand,#185c46);background:var(--brand-soft,#edf5ee)}.netopt input{margin-top:3px;accent-color:var(--brand,#185c46)}.netopt b{display:block;font-size:14px}.netopt small{color:#65736d;font-size:12.5px}' +
      '.quote{margin:14px 0;padding:14px;border:1px solid #d5e2d9;border-radius:12px;background:#fff}.quote h3{margin:0 0 2px;font-size:16px}.field{display:block;margin:10px 0 0;font-weight:700;font-size:13px}.field small{font-weight:400;color:#65736d}' +
      '.field input{display:block;width:100%;margin-top:4px;padding:10px;border:1px solid #c9d6cd;border-radius:8px;font:inherit;font-size:15px;font-weight:400;background:#fff}.field input:focus{outline:2px solid var(--brand-text,#185c46);outline-offset:1px;border-color:var(--brand-text,#185c46)}.field input[aria-invalid=true]{border-color:#c9874a;background:#fff6e9}' +
      '.privacylink{color:var(--brand-text,#185c46);font-weight:700;white-space:nowrap}.quote .consentline{margin:12px 0 8px;font-size:12.5px;color:#3d4a45}.quote.done{background:var(--brand-soft,#edf5ee);border-color:#cfe0d4}.qcode{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:4px 0 8px}.qcode b{font:800 26px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.06em;color:var(--brand-text,#185c46)}' +
      'a.primary{display:block;text-align:center;text-decoration:none}' +
      '</style>' +
      '<button class="launch">Calcular espaço pelos itens</button>' +
      '<section class="panel" aria-label="Estimativa de espaço">' +
      '<div class="head"><span>Encontre seu box ideal</span><button class="close" aria-label="Fechar">×</button></div>' +
      '<div class="body"><h2>Envie fotos dos itens</h2><div class="muted">Envie fotos ou vídeo curto (até 60 s). Do vídeo, extraímos até 8 quadros no seu navegador. Você revisa os itens antes da recomendação.</div>' +
      '<div class="tips"><b>Para uma boa análise</b><ul><li>Fotografe o cômodo inteiro, de 2 a 8 ângulos diferentes.</li><li>Deixe uma porta ou um móvel conhecido aparecer: ajuda a medir.</li><li>Use boa luz. O que está dentro de armários você inclui depois, na lista.</li><li>No vídeo, ande devagar (até 60 s).</li></ul></div>' +
      '<div class="drop"><div class="picks"><label class="pick camera"><input class="camerainput" type="file" accept="image/*" capture="environment">Tirar foto</label><label class="pick"><input class="galleryinput" type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm" multiple><span class="picklabel">Escolher fotos ou vídeo</span></label></div><div class="files" aria-live="polite">Nenhuma foto selecionada</div><div class="thumbs"></div><label class="line consentline"><input class="consent" type="checkbox"> <span class="consenttext">Autorizo o uso temporário das fotos ou dos quadros do vídeo para esta estimativa.</span> <a class="privacylink" target="_blank" rel="noopener">Política de privacidade</a></label><button class="primary analyze">Estimar meu espaço</button></div>' +
      '<div class="notice privacy">As fotos ficam guardadas de forma privada e são excluídas automaticamente depois de 24 horas.</div><div class="result"></div></div></section>' +
      '<datalist id="typical-items">' + TYPICAL_ITEMS.map((typical) => '<option value="' + typical.name + '"></option>').join("") + '</datalist>';

    // Embeds on other sites can point to their own policy (privacy-url attribute).
    for (const link of this.root.querySelectorAll<HTMLAnchorElement>(".privacylink")) link.href = this.privacyUrl();
    const panel = this.root.querySelector(".panel")!;
    this.root.querySelector(".launch")!.addEventListener("click", () => panel.classList.add("open"));
    this.root.querySelector(".close")!.addEventListener("click", () => panel.classList.remove("open"));
    void this.showProvider();
    // Each photo taken or chosen is added to the list (the phone camera returns one photo at a time), until 8.
    const selected: Array<{ file: File; url: string | null }> = [];
    const renderSelection = () => {
      const videos = selected.filter(({ file }) => file.type.startsWith("video/")).length;
      const photos = selected.length - videos;
      const parts = [photos ? photos + (photos === 1 ? " foto" : " fotos") : "", videos ? videos + (videos === 1 ? " vídeo" : " vídeos") : ""].filter(Boolean);
      this.root.querySelector(".files")!.textContent = parts.length
        ? parts.join(" e ") + (selected.length < 8 ? ". Pode tirar ou escolher mais (até 8)." : ". Limite de 8 atingido.")
        : "Nenhuma foto selecionada";
      this.root.querySelector(".picklabel")!.textContent = selected.length ? "Adicionar da galeria" : "Escolher fotos ou vídeo";
      const thumbs = this.root.querySelector(".thumbs")!;
      thumbs.replaceChildren(...selected.map((entry, index) => {
        const tile = document.createElement("div");
        tile.className = "thumb";
        if (entry.url) {
          const img = document.createElement("img");
          img.src = entry.url; img.alt = "Foto " + (index + 1);
          tile.append(img);
        } else tile.append(entry.file.type.startsWith("video/") ? "Vídeo" : "Foto");
        const remove = document.createElement("button");
        remove.type = "button"; remove.textContent = "×";
        remove.setAttribute("aria-label", "Remover " + (entry.file.type.startsWith("video/") ? "vídeo " : "foto ") + (index + 1));
        remove.addEventListener("click", () => {
          if (entry.url) URL.revokeObjectURL(entry.url);
          selected.splice(selected.indexOf(entry), 1);
          renderSelection();
        });
        tile.append(remove);
        return tile;
      }));
    };
    for (const input of this.root.querySelectorAll<HTMLInputElement>(".camerainput, .galleryinput")) {
      input.addEventListener("change", () => {
        const result = this.root.querySelector(".result")!;
        result.textContent = "";
        for (const file of [...(input.files ?? [])]) {
          if (selected.length >= 8) { result.textContent = "Use no máximo 8 fotos. Remova uma para trocar."; break; }
          if (selected.some(({ file: f }) => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified)) continue;
          selected.push({ file, url: file.type.startsWith("image/") ? URL.createObjectURL(file) : null });
        }
        input.value = ""; // the same input can be used again for the next photo
        renderSelection();
      });
    }
    const analyze = this.root.querySelector(".analyze") as HTMLButtonElement;
    analyze.addEventListener("click", async () => {
      const files = selected.map(({ file }) => file);
      const result = this.root.querySelector(".result")!;
      if (!this.getAttribute("tenant-id") || files.length < 1 || files.length > 8) {
        result.textContent = files.length > 8 ? "Selecione no máximo oito fotos." : "Selecione fotos ou um vídeo compatível.";
        return;
      }
      if (!(this.root.querySelector(".consent") as HTMLInputElement).checked) {
        result.textContent = "Marque a autorização de processamento para continuar.";
        return;
      }
      if (!this.getAttribute("api-base")) {
        result.textContent = "Configure o atributo api-base para conectar o serviço.";
        return;
      }
      analyze.disabled = true;
      result.textContent = "Preparando fotos e quadros do vídeo...";
      try {
        const frames: Blob[] = [];
        for (const file of files) {
          if (file.type.startsWith("video/")) frames.push(...await videoToFrames(file));
          else frames.push(await prepareImage(file));
          if (frames.length > 8) throw new Error("Envie no máximo oito fotos/quadros no total.");
        }
        if (frames.length < 2) throw new Error("Envie ao menos duas fotos de ângulos diferentes (ou um vídeo).");
        const photos: Photo[] = [];
        const tenantId = this.getAttribute("tenant-id")!;
        for (const [index, frame] of frames.entries()) {
          result.textContent = "Enviando imagem " + (index + 1) + " de " + frames.length + "...";
          const form = new FormData();
          form.append("file", frame, "captura-" + index + (frame.type === "image/png" ? ".png" : frame.type === "image/webp" ? ".webp" : ".jpg"));
          const upload = await fetch(this.api("/v1/uploads?tenantId=" + encodeURIComponent(tenantId)), { method: "POST", body: form });
          const asset = await readJson(upload);
          if (!upload.ok) throw new Error(asset.message || asset.error || "Não foi possível enviar uma imagem.");
          photos.push({ assetId: asset.assetId, sha256: asset.sha256, view: index % 2 ? "side" : "front" });
        }
        await this.runAnalysis(result, photos);
      } catch (error) {
        result.textContent = error instanceof Error ? error.message : "Não foi possível calcular.";
      } finally {
        analyze.disabled = false;
      }
    });
  }

  /** Says who analyzes the photos: the demo (sample items) or the external AI provider. */
  private async showProvider(): Promise<void> {
    if (!this.getAttribute("api-base")) return;
    try {
      const response = await fetch(this.api("/v1/meta"));
      if (!response.ok) return;
      const meta = await response.json();
      const hours = Number(meta.photoRetentionHours) || 24;
      const kept = "As fotos ficam guardadas de forma privada e são excluídas automaticamente depois de " + hours + " horas.";
      const provider = PROVIDER_NAMES[meta.visionProvider];
      this.root.querySelector(".privacy")!.textContent = provider
        ? "As imagens são analisadas por inteligência artificial (" + provider + ") só para esta estimativa. " + kept
        : "Ambiente de demonstração: a análise mostra itens de exemplo, não os das suas fotos. " + kept;
      // The consent names the external AI that will receive the photos.
      if (provider) this.root.querySelector(".consenttext")!.textContent = "Autorizo o uso temporário das fotos ou dos quadros do vídeo para esta estimativa, inclusive a análise por inteligência artificial (" + provider + ").";
    } catch {
      // Keep the generic notice.
    }
  }

  /** Sends the uploaded photos for analysis. A failure keeps the photos so the customer can retry or list the items by hand. */
  private async runAnalysis(result: Element, photos: Photo[]): Promise<void> {
    result.textContent = "Analisando as imagens... pode levar até 1 minuto.";
    let status = 0;
    let data: any;
    try {
      const response = await fetch(this.api("/v1/estimates"), {
        method: "POST", headers: { "content-type": "application/json" },
        // unit-id: the unit (matriz or filial) whose catalog the team estimates against; customers' sessions already carry theirs.
        body: JSON.stringify({ tenantId: this.getAttribute("tenant-id"), ...(this.getAttribute("unit-id") ? { unitId: this.getAttribute("unit-id") } : {}), consentAccepted: true, photos }),
      });
      status = response.status;
      data = await readJson(response);
    } catch {
      data = { message: "Sem conexão com o serviço. Confira a internet e tente de novo." };
    }
    if (status >= 200 && status < 300) return this.showReview(result, data, "ai");
    // Requests the customer must fix (expired photos, limits, session) are not retried.
    if (status >= 400 && status < 500) throw new Error(data.message || data.error || "A API recusou a estimativa.");
    this.showFailure(result, photos, data);
  }

  private showFailure(result: Element, photos: Photo[], data: any): void {
    result.replaceChildren();
    const box = document.createElement("div");
    box.className = "failbox";
    box.setAttribute("role", "alert");
    const title = document.createElement("strong");
    title.textContent = "Não conseguimos analisar as fotos agora.";
    const text = document.createElement("div");
    text.textContent = data.estimateId
      ? "Você pode tentar de novo ou montar a lista à mão: o cálculo do box funciona do mesmo jeito."
      : (data.message || "O serviço não respondeu a tempo.") + " Suas fotos continuam enviadas; tente de novo.";
    const actions = document.createElement("div");
    actions.className = "actions";
    const retry = document.createElement("button");
    retry.className = "primary";
    retry.textContent = "Tentar de novo";
    retry.addEventListener("click", async () => {
      retry.disabled = true;
      try { await this.runAnalysis(result, photos); }
      catch (error) { result.textContent = error instanceof Error ? error.message : "Não foi possível calcular."; }
    });
    actions.append(retry);
    if (data.estimateId) {
      const manual = document.createElement("button");
      manual.className = "secondary";
      manual.textContent = "Preencher a lista à mão";
      manual.addEventListener("click", () => this.showReview(result, { estimateId: data.estimateId, items: [], warnings: [] }, "manual"));
      actions.append(manual);
    }
    box.append(title, text, actions);
    result.append(box);
    box.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  /** Review table: the customer corrects, adds and removes items, then confirms to get the recommended box. */
  private showReview(result: Element, data: any, mode: "ai" | "manual"): void {
    result.replaceChildren();
    const found: any[] = data.items ?? [];
    const heading = document.createElement("p");
    heading.className = "line";
    heading.textContent = mode === "manual"
      ? "Monte a lista do que vai guardar, começando pelos itens maiores. Ao escolher um nome sugerido, preenchemos as medidas típicas."
      : found.length
        ? "Confira a lista sugerida. Corrija quantidades e medidas, diga como guardar cada item e inclua o que não apareceu nas fotos."
        : "Não identificamos itens para guardar nas fotos. Adicione os itens abaixo ou tente novas fotos, com mais luz e o cômodo inteiro.";
    result.append(heading);
    heading.scrollIntoView({ block: "start", behavior: "smooth" });
    const rows: ReviewRow[] = [];
    const totals = document.createElement("div");
    totals.className = "totals";
    totals.setAttribute("role", "status");
    totals.setAttribute("aria-live", "polite");
    const editedItems = () => rows.map((row) => ({
      ...row.base,
      category: row.name ? row.name.value.trim().replace(/\s+/g, " ") : row.base.category,
      quantity: Number(row.quantity.value) || 0, ...storageFlags(row.storage.value as StorageMode),
      dimensionsM: { length: Number(row.length.value) || 0, width: Number(row.width.value) || 0, height: Number(row.height.value) || 0 },
    }));
    const refreshTotals = () => {
      const items = editedItems();
      items.forEach((item: any, index: number) => { rows[index]!.volume.textContent = formatNumber(itemVolumeM3(item)) + " m³"; });
      const space = estimateSpace(items);
      totals.replaceChildren();
      const label = document.createElement("span");
      label.className = "totlabel";
      label.textContent = "Total dos seus itens";
      const values = document.createElement("span");
      values.className = "totvalues";
      for (const [value, unit] of [[space.totalVolumeM3, "m³ de volume"], [space.estimatedFloorAreaM2, "m² de área de piso"]] as const) {
        const part = document.createElement("span");
        const strong = document.createElement("b");
        strong.textContent = formatNumber(value);
        part.append(strong, " " + unit);
        values.append(part);
      }
      totals.append(label, values);
    };
    // Inventory table: quantity, height × width × depth (A × L × P), how to store and volume of each line.
    const wrap = document.createElement("div");
    wrap.className = "invwrap";
    const table = document.createElement("table");
    table.className = "inventory";
    table.innerHTML = '<thead><tr><th>Item</th><th>Qtd.</th><th title="Altura">A (m)</th><th title="Largura">L (m)</th><th title="Profundidade">P (m)</th><th title="Em pé: apoiado na lateral, para caber num box menor">Guardar</th><th>Volume</th><th aria-label="Remover"></th></tr></thead>';
    const body = document.createElement("tbody");
    const addRow = (item: any | null): ReviewRow => {
      const added = !item;
      const base = item ?? { category: "", quantity: 1, dimensionsM: { length: 0, width: 0, height: 0 }, confidence: 1, stackable: false, evidence: "adicionado pelo cliente" };
      const label = added ? "item novo" : categoryLabel(base.category);
      const tr = document.createElement("tr");
      const makeInput = (value: number, labelText: string, min: string, step: string) => {
        const input = document.createElement("input");
        input.type = "number"; input.inputMode = "decimal"; input.min = min; input.step = step; input.value = value ? String(value) : "";
        input.setAttribute("aria-label", labelText + " de " + label);
        return input;
      };
      const quantity = makeInput(base.quantity, "Quantidade", "0", "1");
      quantity.inputMode = "numeric";
      // Largura = longest side on the floor, profundidade = the other one, altura = height.
      const height = makeInput(base.dimensionsM.height, "Altura em metros", "0.01", "0.01");
      const length = makeInput(base.dimensionsM.length, "Largura em metros", "0.01", "0.01");
      const width = makeInput(base.dimensionsM.width, "Profundidade em metros", "0.01", "0.01");
      // Normal, Em pé (sofás, colchões, mesas apoiados na lateral) or Empilha (caixas): standing lets a long item fit a smaller floor.
      const storage = document.createElement("select");
      for (const option of STORAGE_MODES) storage.add(new Option(option.label, option.value));
      storage.value = storageMode(base);
      storage.setAttribute("aria-label", "Como guardar " + label);
      const volume = document.createElement("span");
      volume.className = "itemvol";
      const nameCell = document.createElement("th");
      nameCell.scope = "row";
      let name: HTMLInputElement | null = null;
      if (added) {
        name = document.createElement("input");
        name.type = "text"; name.className = "nameinput"; name.maxLength = 80; name.placeholder = "Nome do item";
        name.setAttribute("list", "typical-items");
        name.setAttribute("aria-label", "Nome do item novo");
        // Choosing a suggested name fills its typical measures until the customer types their own.
        let measured = false;
        for (const field of [height, length, width]) field.addEventListener("input", () => { measured = true; });
        name.addEventListener("input", () => {
          const typical = findTypicalItem(name!.value);
          if (!typical || measured) return;
          height.value = String(typical.height); length.value = String(typical.length); width.value = String(typical.width);
          storage.value = storageMode(typical);
          refreshTotals();
        });
        nameCell.append(name);
      } else {
        nameCell.textContent = label;
      }
      const remove = document.createElement("button");
      remove.type = "button"; remove.textContent = "×"; remove.title = "Remover";
      remove.setAttribute("aria-label", "Remover " + label);
      const row: ReviewRow = { base, name, quantity, height, length, width, storage, volume, row: tr };
      remove.addEventListener("click", () => {
        rows.splice(rows.indexOf(row), 1);
        tr.remove();
        refreshTotals();
        recheck();
        addButton.focus();
      });
      for (const field of [quantity, length, width, height]) field.addEventListener("input", refreshTotals);
      storage.addEventListener("change", refreshTotals);
      for (const field of [name, quantity, height, length, width]) field?.addEventListener("input", recheck);
      tr.append(nameCell);
      const labels = ["Qtd.", "A (m)", "L (m)", "P (m)", "Guardar", "Volume", ""];
      const classes = ["num", "num", "num", "num", "store", "vol", "del"];
      [quantity, height, length, width, storage, volume, remove].forEach((element, i) => {
        const td = document.createElement("td");
        td.dataset.label = labels[i];
        td.className = classes[i]!;
        td.append(element);
        tr.append(td);
      });
      body.append(tr);
      rows.push(row);
      return row;
    };
    for (const item of found) addRow(item);
    if (!found.length) addRow(null);
    table.append(body);
    wrap.append(table);
    const addButton = document.createElement("button");
    addButton.type = "button";
    addButton.className = "secondary addrow";
    addButton.textContent = "+ Adicionar item";
    addButton.addEventListener("click", () => {
      const row = addRow(null);
      refreshTotals();
      row.name!.focus();
    });
    const legend = document.createElement("p");
    legend.className = "muted legend";
    legend.textContent = "A = altura · L = largura · P = profundidade, em metros. Volume = quantidade × A × L × P. A área de piso vem do volume: os itens são arrumados até a altura do box. Guardar em pé (sofá, colchão, mesa apoiados na lateral) ajuda o item maior a caber num box menor.";
    result.append(wrap, addButton, legend);
    refreshTotals();
    result.append(totals);
    const problem = document.createElement("div");
    problem.className = "formerror";
    problem.setAttribute("role", "alert");
    problem.hidden = true;
    // Same rules as the API: a name, a whole quantity and measures between 0 and 20 m on every line.
    const validate = (): string | null => {
      for (const row of rows) for (const field of [row.name, row.quantity, row.height, row.length, row.width]) field?.removeAttribute("aria-invalid");
      if (!rows.length) return "Adicione ao menos um item.";
      const mark = (fields: Array<HTMLInputElement | null>) => { for (const field of fields) field?.setAttribute("aria-invalid", "true"); };
      const unnamed = rows.filter((row) => row.name && !row.name.value.trim());
      if (unnamed.length) { mark(unnamed.map((row) => row.name)); return "Dê um nome a cada item novo ou remova a linha."; }
      const badQuantity = rows.filter((row) => { const q = Number(row.quantity.value); return !Number.isInteger(q) || q < 0 || q > 1000; });
      if (badQuantity.length) { mark(badQuantity.map((row) => row.quantity)); return "As quantidades devem ser números inteiros."; }
      const badSize = rows.flatMap((row) => [row.height, row.length, row.width]).filter((field) => { const v = Number(field.value); return !(v > 0 && v <= 20); });
      if (badSize.length) { mark(badSize); return "Preencha A, L e P de cada item, em metros (por exemplo 0,8)."; }
      if (rows.every((row) => Number(row.quantity.value) === 0)) { mark(rows.map((row) => row.quantity)); return "Informe a quantidade de ao menos um item."; }
      return null;
    };
    // After a failed confirmation, the message and the marks follow the customer's corrections.
    function recheck(): void {
      if (problem.hidden) return;
      const message = validate();
      problem.hidden = !message;
      problem.textContent = message ?? "";
    }
    const confirm = document.createElement("button");
    confirm.className = "primary wide";
    confirm.textContent = "Confirmar itens e ver o box ideal →";
    confirm.addEventListener("click", async () => {
      const message = validate();
      problem.hidden = !message;
      problem.textContent = message ?? "";
      if (message) return;
      confirm.disabled = true;
      confirm.textContent = "Recalculando...";
      try {
        const items = editedItems();
        const reviewed = await fetch(this.api("/v1/estimates/" + encodeURIComponent(data.estimateId) + "/review"), {
          method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ items }),
        });
        const finalData = await readJson(reviewed);
        if (!reviewed.ok) throw new Error(finalData.message || finalData.error || "Não foi possível confirmar os itens.");
        this.showResult(result, finalData);
      } catch (error) {
        confirm.disabled = false;
        confirm.textContent = "Tentar novamente";
        problem.hidden = false;
        problem.textContent = error instanceof Error ? error.message : "Falha ao confirmar";
      }
    });
    result.append(problem, confirm);
    for (const warning of data.warnings ?? []) {
      const note = document.createElement("div");
      note.className = "notice";
      note.textContent = warning;
      result.append(note);
    }
  }

  private showResult(result: Element, finalData: any): void {
    result.textContent = "";
    const card = document.createElement("div");
    card.className = "resultbox";
    const title = document.createElement("strong");
    title.textContent = finalData.recommendation?.box.label ?? "Encaminhar para atendimento";
    const confidence = document.createElement("div");
    confidence.className = "line";
    confidence.textContent = "Confiança: " + confidenceLabel(finalData.confidence) + " · " + statusLabel(finalData.status);
    card.append(title, spaceComparison(finalData), confidence, itemsSummary(finalData.items ?? []));
    result.append(card);
    // Notes (how to store, what to check) come right after the box, before the quote form.
    for (const warning of finalData.warnings ?? []) {
      const note = document.createElement("div");
      note.className = "notice";
      note.textContent = warning;
      result.append(note);
    }
    // Public page: the customer can ask for a quote (<space-estimator quote-request>), here or in another unit of the network.
    if (this.hasAttribute("quote-request")) {
      const network = this.networkChoice(finalData);
      if (network) result.append(network);
      result.append(this.quoteForm(finalData, network));
    }
    this.dispatchEvent(new CustomEvent("space-estimate-created", { detail: finalData, bubbles: true, composed: true }));
  }

  /**
   * A network with a smaller box free in another unit (or none that fits here): the units to choose from for the quote.
   * The box shown for each unit is the one that holds the items there; prices are never shown here.
   */
  private networkChoice(finalData: any): HTMLElement | null {
    const others: any[] = finalData.network ?? [];
    if (!others.length) return null;
    const here = this.getAttribute("customer-unit") ?? "";
    const section = document.createElement("section");
    section.className = "network";
    const title = document.createElement("h3");
    title.textContent = finalData.recommendation ? "Também temos na rede" : "Temos box livre em outra unidade";
    const intro = document.createElement("div");
    intro.className = "muted";
    intro.textContent = finalData.recommendation
      ? "Nestas unidades há um box menor livre agora, que também comporta os seus itens. Escolha onde quer guardar:"
      : "Nesta unidade nenhum box livre comporta todos os itens, mas nestas há. Escolha onde quer guardar:";
    const list = document.createElement("div");
    list.className = "netlist";
    list.setAttribute("role", "radiogroup");
    const option = (unitId: string, name: string, address: string | null | undefined, box: any, checked: boolean, note: string) => {
      const label = document.createElement("label");
      label.className = "netopt";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "quoteunit";
      input.value = unitId;
      input.checked = checked;
      const text = document.createElement("span");
      const strong = document.createElement("b");
      strong.textContent = name + (note ? " " + note : "");
      const detail = document.createElement("small");
      detail.textContent = [box ? box.label + " · " + formatNumber(boxFloorAreaM2(box), 1) + " m²" : "Sem box livre que comporte", address].filter(Boolean).join(" · ");
      text.append(strong, detail);
      label.append(input, text);
      return label;
    };
    const herePick = Boolean(finalData.recommendation);
    if (here) list.append(option(here, this.getAttribute("customer-unit-name") ?? "Esta unidade", null, finalData.recommendation?.box, herePick, "(a escolhida)"));
    others.forEach((o, i) => list.append(option(o.unit.id, o.unit.name, o.unit.address, o.box, !herePick && i === 0, "")));
    section.append(title, intro, list);
    return section;
  }

  /** Name and WhatsApp (e-mail optional) for the team to send the quote; then the code and the operation's WhatsApp. */
  private quoteForm(finalData: any, network: HTMLElement | null = null): HTMLElement {
    const form = document.createElement("form");
    form.className = "quote";
    form.noValidate = true;
    form.innerHTML =
      '<h3>Gostou? Peça sua cotação</h3><div class="muted">A equipe confere a sua lista e responde com preço e disponibilidade.</div>' +
      '<label class="field">Nome<input name="name" autocomplete="name" maxlength="80"></label>' +
      '<label class="field">WhatsApp<input name="whatsapp" type="tel" inputmode="tel" autocomplete="tel" maxlength="40" placeholder="(11) 98765-4321"></label>' +
      '<label class="field">E-mail <small>(opcional)</small><input name="email" type="email" autocomplete="email" maxlength="120"></label>' +
      '<label class="line consentline"><input name="consent" type="checkbox"> Autorizo o contato da equipe por WhatsApp ou e-mail sobre esta cotação. As fotos desta estimativa ficam guardadas por 30 dias para a equipe conferir os itens. <a class="privacylink" target="_blank" rel="noopener">Política de privacidade</a></label>' +
      '<div class="formerror" role="alert" hidden></div><button class="primary wide" type="submit">Solicitar cotação</button>';
    (form.querySelector(".privacylink") as HTMLAnchorElement).href = this.privacyUrl();
    const field = (name: string) => form.querySelector('[name="' + name + '"]') as HTMLInputElement;
    /** Another unit picked in "Também temos na rede": the quote (and the estimate) go there. */
    const chosenUnit = () => {
      const picked = network?.querySelector<HTMLInputElement>('input[name="quoteunit"]:checked')?.value;
      return picked && picked !== this.getAttribute("customer-unit") ? picked : "";
    };
    const problem = form.querySelector(".formerror") as HTMLElement;
    const submit = form.querySelector("button") as HTMLButtonElement;
    const show = (message: string, invalid?: HTMLInputElement) => {
      problem.hidden = false;
      problem.textContent = message;
      if (invalid) { invalid.setAttribute("aria-invalid", "true"); invalid.focus(); }
    };
    form.addEventListener("input", (event) => (event.target as HTMLElement).removeAttribute("aria-invalid"));
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      problem.hidden = true;
      const name = field("name").value.trim();
      const whatsapp = field("whatsapp").value.trim();
      const email = field("email").value.trim();
      if (name.length < 2) return show("Informe seu nome.", field("name"));
      if (whatsapp.replace(/\D/g, "").length < 10) return show("Informe seu WhatsApp com DDD, por exemplo (11) 98765-4321.", field("whatsapp"));
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return show("Confira o e-mail ou deixe o campo em branco.", field("email"));
      if (!field("consent").checked) return show("Marque a autorização de contato para enviar o pedido.");
      submit.disabled = true;
      submit.textContent = "Enviando...";
      try {
        const response = await fetch(this.api("/v1/estimates/" + encodeURIComponent(finalData.estimateId) + "/quote"), {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ name, whatsapp, ...(email ? { email } : {}), contactConsent: true, ...(chosenUnit() ? { unitId: chosenUnit() } : {}) }),
        });
        const data = await readJson(response);
        if (!response.ok) throw new Error(data.message || data.error || "Não foi possível enviar o pedido.");
        network?.remove();
        form.replaceWith(this.quoteDone(data));
        this.dispatchEvent(new CustomEvent("space-quote-requested", { detail: { estimateId: finalData.estimateId, code: data.code }, bubbles: true, composed: true }));
      } catch (error) {
        submit.disabled = false;
        submit.textContent = "Solicitar cotação";
        show(error instanceof Error ? error.message : "Não foi possível enviar o pedido.");
      }
    });
    return form;
  }

  private quoteDone(data: any): HTMLElement {
    const done = document.createElement("section");
    done.className = "quote done";
    done.setAttribute("role", "status");
    const label = document.createElement("div");
    label.className = "totlabel";
    label.textContent = "Pedido enviado · seu código";
    const codeLine = document.createElement("div");
    codeLine.className = "qcode";
    const code = document.createElement("b");
    code.textContent = data.code;
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "secondary";
    copy.textContent = "Copiar código";
    copy.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(data.code); copy.textContent = "Copiado"; }
      catch { copy.textContent = "Copie: " + data.code; }
    });
    codeLine.append(code, copy);
    const text = document.createElement("p");
    text.className = "line";
    text.textContent = data.whatsappUrl
      ? "Para agilizar, chame a equipe no WhatsApp: a mensagem já vai com o código e o box indicado."
      : "A equipe" + (data.tenantName ? " de " + data.tenantName : "") + " vai falar com você pelo WhatsApp informado. Guarde o código.";
    done.append(label, codeLine, text);
    if (data.whatsappUrl) {
      const link = document.createElement("a");
      link.className = "primary wide";
      link.href = data.whatsappUrl;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = "Abrir WhatsApp";
      done.append(link);
    }
    const kept = document.createElement("div");
    kept.className = "muted";
    kept.style.marginTop = "8px";
    kept.textContent = "As fotos desta estimativa ficam guardadas por " + (data.photoRetentionDays ?? 30) + " dias para a equipe conferir os itens.";
    done.append(kept);
    return done;
  }
}
if (!customElements.get("space-estimator")) customElements.define("space-estimator", SpaceEstimatorElement);
