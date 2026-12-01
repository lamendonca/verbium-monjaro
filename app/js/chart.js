// chart.js — barras de lucro por mês (SVG nativo, sem lib externa).
// O mês selecionado fica em destaque; tocar numa barra seleciona o mês.

import { el, MESES } from './ui.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// document.createElement() não serve pra SVG — precisa do namespace.
function elSVG(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null) node.append(c.nodeType ? c : document.createTextNode(String(c)));
  return node;
}

const rotuloValor = (v) => {
  const a = Math.abs(v);
  const s = a >= 1000 ? `${(a / 1000).toFixed(1).replace('.', ',')} mil` : String(Math.round(a));
  return v < 0 ? `−${s}` : s;
};

// pontos: [{ mes: 'YYYY-MM', lucro }], mais antigo primeiro.
export function graficoLucro(pontos, selecionado, onSelecionar) {
  const W = 320;
  const H = 140;
  const topo = 20;
  const base = H - 24;
  const max = Math.max(1, ...pontos.map((p) => p.lucro));
  const min = Math.min(0, ...pontos.map((p) => p.lucro));
  const escala = (base - topo) / (max - min || 1);
  const zeroY = topo + max * escala;
  const n = pontos.length;
  const bw = Math.min(34, (W / n) * 0.55);
  const passo = W / n;
  const barras = pontos.map((p, i) => {
    const x = passo * i + (passo - bw) / 2;
    const h = Math.max(2, Math.abs(p.lucro) * escala);
    const y = p.lucro >= 0 ? zeroY - h : zeroY;
    const sel = p.mes === selecionado;
    const cor = p.lucro < 0 ? 'var(--danger)' : 'var(--primary)';
    return elSVG('g', { style: 'cursor:pointer', onclick: () => onSelecionar?.(p.mes) },
      elSVG('rect', { x: passo * i, y: 0, width: passo, height: H, fill: 'transparent' }),
      elSVG('rect', { x, y, width: bw, height: h, rx: 6, fill: cor, opacity: sel ? '1' : '0.32' }),
      elSVG('text', {
        x: x + bw / 2, y: p.lucro >= 0 ? y - 6 : y + h + 12, 'text-anchor': 'middle', 'font-size': '10.5',
        'font-weight': sel ? '700' : '500', fill: sel ? 'var(--text)' : 'var(--text-muted)',
      }, rotuloValor(p.lucro)),
      elSVG('text', { x: x + bw / 2, y: H - 6, 'text-anchor': 'middle', 'font-size': '11', fill: 'var(--text-muted)', 'font-weight': sel ? '700' : '400' },
        MESES[Number(p.mes.slice(5, 7)) - 1].slice(0, 3)));
  });
  return el('div', { class: 'grafico' },
    elSVG('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Lucro por mês' },
      elSVG('line', { x1: 0, x2: W, y1: zeroY, y2: zeroY, stroke: 'var(--border)' }),
      ...barras));
}
