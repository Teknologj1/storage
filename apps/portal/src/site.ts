// Sales page (/): header, scroll reveals, the illustrative phone demo, the steps rail and the size explorer.
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const $$ = <T extends Element = HTMLElement>(selector: string) => [...document.querySelectorAll<T>(selector)];

// Header turns solid once the page scrolls; on phones, a fixed button appears after the hero button.
const header = $("#top")!;
const onScroll = () => header.classList.toggle("solid", scrollY > 24);
addEventListener("scroll", onScroll, { passive: true });
onScroll();
const mobileCta = $("#mobileCta");
const heroCta = $("#heroCta");
if (mobileCta && heroCta) {
  new IntersectionObserver(([entry]) => {
    mobileCta.classList.toggle("show", !entry!.isIntersecting && entry!.boundingClientRect.top < 0);
  }).observe(heroCta);
}

// Reveal sections as they come into view.
const reveal = new IntersectionObserver((entries) => {
  for (const entry of entries) if (entry.isIntersecting) { entry.target.classList.add("in"); reveal.unobserve(entry.target); }
}, { threshold: 0.15, rootMargin: "0px 0px -40px 0px" });
$$(".reveal").forEach((el) => reveal.observe(el));

// Phone demo: capture, item list, recommended box; loops while visible.
const scenes = $$(".scene");
const dots = $$(".dots span");
const volume = $("#vol");
const DURATION = [4200, 3600, 4600];
let current = 0;
let timer: number | undefined;
let frame = 0;
function countVolume(): void {
  if (!volume) return;
  cancelAnimationFrame(frame);
  const target = 6.8, start = performance.now(), ms = 1400;
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / ms);
    volume.textContent = (target * (1 - Math.pow(1 - t, 3))).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    if (t < 1) frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
}
function show(index: number): void {
  current = index;
  scenes.forEach((scene, i) => scene.classList.toggle("on", i === index));
  dots.forEach((dot, i) => dot.classList.toggle("on", i === index));
  if (index === 2) countVolume();
}
function play(): void {
  clearTimeout(timer);
  timer = window.setTimeout(() => { show((current + 1) % scenes.length); play(); }, DURATION[current]);
}
const demo = $("#demo");
if (demo && scenes.length) {
  if (reduced) {
    show(2);
    if (volume) volume.textContent = "6,8";
  } else {
    new IntersectionObserver(([entry]) => {
      if (entry!.isIntersecting) play(); else clearTimeout(timer);
    }, { threshold: 0.3 }).observe(demo);
  }
}

// Steps rail fills as the section scrolls by.
const steps = $("#steps");
const rail = $(".steps .rail i");
if (steps && rail) {
  const fill = () => {
    const box = steps.getBoundingClientRect();
    const progress = Math.min(1, Math.max(0, (innerHeight * 0.85 - box.top) / (box.height + innerHeight * 0.3)));
    rail.style.setProperty("--p", String(progress));
  };
  addEventListener("scroll", fill, { passive: true });
  fill();
}

// Size explorer: approximate references only; the estimate gives the real size.
const SIZES = [
  { area: "1 a 2 m²", text: "Mais ou menos um armário grande.", scale: 0.45 },
  { area: "3 a 4 m²", text: "Cabe o conteúdo de um quarto.", scale: 0.65 },
  { area: "6 a 9 m²", text: "Cabe a mobília de um apartamento compacto.", scale: 0.85 },
  { area: "12 m² ou mais", text: "Do tamanho de uma garagem para um carro.", scale: 1 },
];
const cube = $<SVGGElement>("#cube");
const tabs = $$<HTMLButtonElement>(".tab");
function pick(index: number): void {
  const size = SIZES[index]!;
  tabs.forEach((tab, i) => tab.setAttribute("aria-selected", String(i === index)));
  $("#sizeArea")!.textContent = size.area;
  $("#sizeText")!.textContent = size.text;
  if (cube) cube.style.transform = `scale(${size.scale})`;
}
tabs.forEach((tab, i) => tab.addEventListener("click", () => pick(i)));
pick(0);
