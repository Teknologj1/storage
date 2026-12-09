import { categoryLabel, confidenceLabel, formatNumber, statusLabel } from "@espaco/estimation";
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
class SpaceEstimatorElement extends HTMLElement {
  private readonly root: ShadowRoot;
  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });
  }

  connectedCallback(): void {
    this.root.innerHTML =
      '<style>' +
      ':host{font:14px/1.45 system-ui,sans-serif;color:#18221f}*{box-sizing:border-box}' +
      '.launch{border:0;border-radius:9px;background:#185c46;color:#fff;padding:12px 16px;font:700 14px system-ui;cursor:pointer}' +
      '.panel{display:none;position:fixed;z-index:2147483000;right:20px;bottom:20px;width:min(440px,calc(100vw - 32px));height:min(680px,calc(100vh - 40px));border:1px solid #dce5de;border-radius:16px;background:#fff;box-shadow:0 20px 60px #1233;overflow:hidden}' +
      '.panel.open{display:flex;flex-direction:column}.head{display:flex;justify-content:space-between;align-items:center;padding:12px 16px;border-bottom:1px solid #e4eae5;font-weight:700}' +
      '.close{border:0;background:transparent;font-size:22px;cursor:pointer;color:#65736d}.body{padding:18px;overflow:auto}h2{font-size:21px;margin:0 0 6px}.muted{color:#65736d;font-size:13px}' +
      '.drop{margin:16px 0;border:1px dashed #a9c1b0;border-radius:12px;padding:22px;text-align:center;background:#f8faf7}.files{font-size:12px;color:#65736d;margin:8px 0}' +
      '.pick{display:inline-block;border:1px solid #185c46;border-radius:8px;padding:9px 13px;color:#185c46;font-weight:700;cursor:pointer;background:#fff}.pick:focus-within{outline:2px solid #185c46;outline-offset:2px}' +
      '.pick input{position:absolute;width:1px;height:1px;opacity:0;overflow:hidden}.consentline{display:block;margin:10px 0 14px}' +
      '.primary{border:0;border-radius:8px;padding:10px 13px;background:#185c46;color:white;font-weight:700;cursor:pointer}.notice{margin:12px 0;padding:10px;border-radius:8px;background:#fff6e9;color:#76542e;font-size:12px}' +
      '.resultbox{margin:12px 0;padding:15px;border-radius:12px;background:#edf5ee}.resultbox strong{font-size:20px}.line{padding:5px 0}' +
      '</style>' +
      '<button class="launch">Calcular espaço pelos itens</button>' +
      '<section class="panel" aria-label="Estimativa de espaço">' +
      '<div class="head"><span>Encontre seu box ideal</span><button class="close" aria-label="Fechar">×</button></div>' +
      '<div class="body"><h2>Envie fotos dos itens</h2><div class="muted">Envie fotos ou vídeo curto (até 60 s). Do vídeo, extraímos até 8 quadros no seu navegador. Você revisará os itens antes da recomendação.</div>' +
      '<div class="drop"><label class="pick"><input type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm" multiple>Escolher fotos ou vídeo</label><div class="files">Nenhuma foto selecionada</div><label class="line consentline"><input class="consent" type="checkbox"> Autorizo o processamento temporário das fotos ou quadros extraídos dos vídeos para esta estimativa.</label><button class="primary analyze">Estimar meu espaço</button></div>' +
      '<div class="notice">As fotos ficam guardadas de forma privada e são excluídas automaticamente depois de 24 horas. Se um provedor externo de IA estiver habilitado, ele processará as imagens. O ambiente padrão usa análise demonstrativa.</div><div class="result"></div></div></section>';

    const panel = this.root.querySelector(".panel")!;
    this.root.querySelector(".launch")!.addEventListener("click", () => panel.classList.add("open"));
    this.root.querySelector(".close")!.addEventListener("click", () => panel.classList.remove("open"));
    const input = this.root.querySelector('input[type="file"]') as HTMLInputElement;
    input.addEventListener("change", () => {
      const selected = [...(input.files ?? [])];
      const videos = selected.filter((file) => file.type.startsWith("video/")).length;
      const photos = selected.length - videos;
      const parts = [photos ? photos + (photos === 1 ? " foto" : " fotos") : "", videos ? videos + (videos === 1 ? " vídeo" : " vídeos") : ""].filter(Boolean);
      this.root.querySelector(".files")!.textContent = parts.length ? (selected.length === 1 ? "Arquivo selecionado: " : "Arquivos selecionados: ") + parts.join(" e ") : "Nenhuma foto selecionada";
    });
    this.root.querySelector(".analyze")!.addEventListener("click", async () => {
      const files = [...(input.files ?? [])];
      const result = this.root.querySelector(".result")!;
      if (!this.getAttribute("tenant-id") || files.length < 1 || files.length > 8) {
        result.textContent = files.length > 8 ? "Selecione no máximo oito fotos." : "Selecione fotos ou um vídeo compatível.";
        return;
      }
      if (!(this.root.querySelector(".consent") as HTMLInputElement).checked) {
        result.textContent = "Marque a autorização de processamento para continuar.";
        return;
      }
      const apiBase = this.getAttribute("api-base");
      if (!apiBase) {
        result.textContent = "Configure o atributo api-base para conectar o serviço.";
        return;
      }
      result.textContent = "Preparando fotos e quadros do vídeo...";
      try {
        const frames: Blob[] = [];
        for (const file of files) {
          if (file.type.startsWith("video/")) frames.push(...await videoToFrames(file));
          else frames.push(await prepareImage(file));
          if (frames.length > 8) throw new Error("Envie no máximo oito fotos/quadros no total.");
        }
        if (frames.length < 2) throw new Error("Envie ao menos duas fotos de ângulos diferentes (ou um vídeo).");
        const photos: Array<{ assetId: string; sha256: string; view: "front" | "side" }> = [];
        const tenantId = this.getAttribute("tenant-id")!;
        for (const [index, frame] of frames.entries()) {
          result.textContent = "Enviando imagem " + (index + 1) + " de " + frames.length + "...";
          const form = new FormData();
          form.append("file", frame, "captura-" + index + (frame.type === "image/png" ? ".png" : frame.type === "image/webp" ? ".webp" : ".jpg"));
          const upload = await fetch(apiBase.replace(/\/$/, "") + "/v1/uploads?tenantId=" + encodeURIComponent(tenantId), { method: "POST", body: form });
          const asset = await readJson(upload);
          if (!upload.ok) throw new Error(asset.message || asset.error || "Não foi possível enviar uma imagem.");
          photos.push({ assetId: asset.assetId, sha256: asset.sha256, view: index % 2 ? "side" : "front" });
        }
        result.textContent = "Analisando as imagens...";
        const response = await fetch(apiBase.replace(/\/$/, "") + "/v1/estimates", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ tenantId: this.getAttribute("tenant-id"), consentAccepted: true, photos }),
        });
        const data = await readJson(response);
        if (!response.ok) throw new Error(data.message || data.error || "A API recusou a estimativa.");
        result.textContent = "";
        const heading = document.createElement("p");
        heading.className = "line";
        heading.textContent = "Revise o inventário sugerido. Quantidades e medidas podem ser corrigidas antes da recomendação.";
        const legend = document.createElement("p");
        legend.className = "muted";
        legend.textContent = "Em cada item: quantidade, comprimento, largura e altura (em metros).";
        result.append(heading, legend);
        const edits: Array<{ quantity: HTMLInputElement; length: HTMLInputElement; width: HTMLInputElement; height: HTMLInputElement }> = [];
        for (const item of data.items ?? []) {
          const row = document.createElement("div");
          row.className = "line";
          row.style.display = "flex";
          row.style.alignItems = "center";
          row.style.flexWrap = "wrap";
          row.style.gap = "7px";
          const label = document.createElement("strong");
          label.textContent = categoryLabel(item.category);
          const makeInput = (value: number, labelText: string, min: string, step: string) => {
            const input = document.createElement("input");
            input.type = "number"; input.min = min; input.step = step; input.value = String(value);
            input.setAttribute("aria-label", labelText + " de " + categoryLabel(item.category));
            input.title = labelText; input.style.width = "62px";
            return input;
          };
          const quantity = makeInput(item.quantity, "Quantidade", "0", "1");
          const length = makeInput(item.dimensionsM.length, "Comprimento em metros", "0.01", "0.01");
          const width = makeInput(item.dimensionsM.width, "Largura em metros", "0.01", "0.01");
          const height = makeInput(item.dimensionsM.height, "Altura em metros", "0.01", "0.01");
          edits.push({ quantity, length, width, height });
          row.append(label, quantity, length, width, height);
          result.append(row);
        }
        const confirm = document.createElement("button");
        confirm.className = "primary";
        confirm.textContent = "Confirmar itens e recomendar box";
        confirm.addEventListener("click", async () => {
          confirm.disabled = true;
          confirm.textContent = "Recalculando...";
          try {
            const items = data.items.map((item: any, index: number) => {
              const edit = edits[index]!;
              return { ...item, quantity: Number(edit.quantity.value), dimensionsM: { length: Number(edit.length.value), width: Number(edit.width.value), height: Number(edit.height.value) } };
            });
            const reviewed = await fetch(apiBase.replace(/\/$/, "") + "/v1/estimates/" + encodeURIComponent(data.estimateId) + "/review", {
              method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ items }),
            });
            const finalData = await readJson(reviewed);
            if (!reviewed.ok) throw new Error(finalData.message || finalData.error || "Não foi possível confirmar os itens.");
            result.textContent = "";
            const card = document.createElement("div");
            card.className = "resultbox";
            const title = document.createElement("strong");
            title.textContent = finalData.recommendation?.box.label ?? "Encaminhar para atendimento";
            const summary = document.createElement("div");
            summary.className = "line";
            summary.textContent = "Volume estimado: " + formatNumber(finalData.totalVolumeM3) + " m³ · Área de piso: " + formatNumber(finalData.estimatedFloorAreaM2) + " m²";
            const confidence = document.createElement("div");
            confidence.className = "line";
            confidence.textContent = "Confiança: " + confidenceLabel(finalData.confidence) + " · " + statusLabel(finalData.status);
            card.append(title, summary, confidence);
            result.append(card);
            for (const warning of finalData.warnings ?? []) {
              const note = document.createElement("div");
              note.className = "notice";
              note.textContent = warning;
              result.append(note);
            }
            this.dispatchEvent(new CustomEvent("space-estimate-created", { detail: finalData, bubbles: true, composed: true }));
          } catch (error) {
            confirm.disabled = false;
            confirm.textContent = "Tentar novamente";
            const note = document.createElement("div");
            note.className = "notice";
            note.textContent = error instanceof Error ? error.message : "Falha ao confirmar";
            result.append(note);
          }
        });
        result.append(confirm);
        for (const warning of data.warnings ?? []) {
          const note = document.createElement("div");
          note.className = "notice";
          note.textContent = warning;
          result.append(note);
        }
      } catch (error) {
        result.textContent = error instanceof Error ? error.message : "Não foi possível calcular.";
      }
    });
  }
}
if (!customElements.get("space-estimator")) customElements.define("space-estimator", SpaceEstimatorElement);
