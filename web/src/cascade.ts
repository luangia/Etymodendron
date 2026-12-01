import * as d3 from "d3";
import { EDGE_LABEL, langName, type VNode } from "./data";

interface Callbacks {
  onWord(v: VNode): void;
  onCenter(): void;
}

const BOX_H = 40;          // px, an older form's box
const ROW = 104;           // px from one row of boxes to the next
const GAP = 28;            // px between neighbouring columns
const LINE = 21;           // px per word in a stack
const STACK_SHOW = 5;      // words shown before a stack folds into "+N more"
const RAIL_DX = 8;         // px from a stack column's left edge to its rail
const OPEN_BUDGET = 14;    // boxes opened by default, breadth first
const PAD = 40;            // px of empty space kept around the drawing
const FONT = "13px system-ui, -apple-system, 'Segoe UI', sans-serif";
const BOLD = "600 13px system-ui, -apple-system, 'Segoe UI', sans-serif";
const SMALL = "11.5px system-ui, -apple-system, 'Segoe UI', sans-serif";

/** As on the radial tree: an older form with one child is a step on a straight chain, drawn as its end. */
const drawn = (v: VNode): VNode => {
  let n = v;
  while (!n.english && n.children.length === 1) n = n.children[0];
  return n;
};
/** The steps between a node and its drawn end, top first (empty for a node drawn as itself). */
const chainTo = (top: VNode, end: VNode): VNode[] => {
  const out: VNode[] = [];
  for (let n: VNode | null = end; n && n !== top; n = n.parent) out.push(n);
  out.push(top);
  return out.reverse();
};
const isWord = (v: VNode) => v.english && !v.children.length;

let ctx: CanvasRenderingContext2D | null = null;
function textWidth(s: string, font: string) {
  ctx ??= document.createElement("canvas").getContext("2d");
  if (!ctx) return s.length * 7.5;
  ctx.font = font;
  return ctx.measureText(s).width;
}

/** A word in a stack: the chain from the child of its form down to the English word. */
interface Item { top: VNode; end: VNode }

/** A drawn box: an older form (or the center) with the forms and words under it. */
interface Box {
  top: VNode;                 // first node of the collapsed chain
  end: VNode;                 // the node drawn
  depth: number;
  forms: Box[];
  items: Item[];
  open: boolean;
  stackOpen: boolean;
  // layout
  boxW: number;
  stackW: number;
  w: number;                  // width of the column the box and everything under it takes
  x: number;                  // left edge of the column
  y: number;                  // top of the box
  stackX: number;             // left edge of the stack column, when there is one
}

export class CascadeTree {
  private svg: d3.Selection<SVGSVGElement, unknown, null, undefined>;
  private layer: d3.Selection<SVGGElement, unknown, null, undefined>;
  private zoom: d3.ZoomBehavior<SVGSVGElement, unknown>;
  private view: VNode | null = null;
  private root: Box | null = null;
  private opened = new Set<string>();       // ids of drawn forms whose children show
  private stacks = new Set<string>();       // ids of drawn forms whose whole word stack shows
  private highlighted: VNode[] = [];
  /** comparing cognates: only the nodes on their routes are drawn */
  private prune: Set<VNode> | null = null;
  private mode: "selected" | "cognates" = "selected";
  private bounds = { x0: 0, x1: 0, y1: 0 };
  private insets = { top: 0, right: 0, bottom: 0 };

  constructor(svgEl: SVGSVGElement, private tooltip: HTMLElement, private cb: Callbacks) {
    this.svg = d3.select(svgEl);
    this.layer = this.svg.append("g").attr("class", "zoom-layer");
    this.zoom = d3.zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.2, 3])
      .constrain((t, extent) => this.keepInView(t, extent))
      .on("zoom", (ev: d3.D3ZoomEvent<SVGSVGElement, unknown>) => {
        this.layer.attr("transform", ev.transform.toString());
        this.hideTooltip();
      });
    this.svg.call(this.zoom).on("dblclick.zoom", null);
    this.svg.on("dblclick", (ev: MouseEvent) => {
      if (!(ev.target as Element).closest(".cnode, .cword, .cmore")) this.fit();
    });
    this.svg.on("click", () => this.cb.onCenter());
    new ResizeObserver(() => this.size()).observe(svgEl);
  }

  setInsets(top: number, right: number, bottom: number) {
    this.insets = { top, right, bottom };
  }

  private size() {
    const { width, height } = (this.svg.node() as SVGSVGElement).getBoundingClientRect();
    this.svg.attr("viewBox", `0 0 ${Math.max(1, width)} ${Math.max(1, height)}`);
  }

  private viewport() {
    const { width, height } = (this.svg.node() as SVGSVGElement).getBoundingClientRect();
    return {
      w: Math.max(1, width - this.insets.right),
      h: Math.max(1, height - this.insets.top - this.insets.bottom),
      top: this.insets.top,
    };
  }

  /** Panning limit: some of the drawing always stays on screen. */
  private keepInView(t: d3.ZoomTransform, [[x0, y0], [x1, y1]]: [[number, number], [number, number]]) {
    y0 += this.insets.top;
    y1 -= this.insets.bottom;
    const keep = 120;
    const b = this.bounds;
    const left = t.applyX(b.x0), right = t.applyX(b.x1), top = t.applyY(-PAD / 2), bottom = t.applyY(b.y1);
    let dx = 0, dy = 0;
    if (right < x0 + keep) dx = x0 + keep - right;
    else if (left > x1 - keep) dx = x1 - keep - left;
    if (bottom < y0 + keep) dy = y0 + keep - bottom;
    else if (top > y1 - keep) dy = y1 - keep - top;
    return dx || dy ? t.translate(dx / t.k, dy / t.k) : t;
  }

  // ---------------------------------------------------------------- model

  render(view: VNode) {
    this.view = view;
    this.opened.clear();
    this.stacks.clear();
    this.highlighted = [];
    this.prune = null;
    this.openByDefault(view);
    this.layout();
    this.draw();
    this.fit(false);
  }

  /** Open boxes breadth first until about OPEN_BUDGET are showing. */
  private openByDefault(view: VNode) {
    this.opened.add(view.id);
    this.opened.add(drawn(view).id);
    let shown = 1;
    let level = [drawn(view)];
    while (level.length) {
      const next: VNode[] = [];
      for (const v of level) {
        if (!this.opened.has(v.id)) continue;
        for (const c of v.children) {
          const d = drawn(c);
          if (isWord(d)) continue;
          shown++;
          next.push(d);
        }
      }
      for (const v of next) {
        const kids = v.children.filter((c) => !isWord(drawn(c))).length;
        if (shown + kids > OPEN_BUDGET) continue;
        this.opened.add(v.id);
        shown += kids;
      }
      level = next;
    }
  }

  private build(top: VNode, depth: number): Box {
    const end = depth === 0 ? top : drawn(top);
    const box: Box = {
      top, end, depth, forms: [], items: [], open: this.opened.has(end.id), stackOpen: this.stacks.has(end.id),
      boxW: 0, stackW: 0, w: 0, x: 0, y: depth * ROW, stackX: 0,
    };
    const term = end.term, lang = langName(end.lang);
    const sub = box.open ? lang : `${lang} · ${end.words.toLocaleString()} word${end.words === 1 ? "" : "s"}`;
    box.boxW = Math.min(220, Math.max(84, textWidth(term, BOLD), textWidth(sub, SMALL)) + 30);
    if (!box.open) return box;
    for (const c of end.children) {
      const d = drawn(c);
      if (this.prune && !chainTo(c, d).some((n) => this.prune!.has(n))) continue;
      if (isWord(d)) box.items.push({ top: c, end: d });
      else box.forms.push(this.build(c, depth + 1));
    }
    if (this.prune) box.stackOpen = true; // only the compared words are left: show them all
    return box;
  }

  private shownItems(b: Box) {
    return b.stackOpen || b.items.length <= STACK_SHOW + 1 ? b.items : b.items.slice(0, STACK_SHOW);
  }

  private measure(b: Box) {
    for (const f of b.forms) this.measure(f);
    if (b.items.length) {
      const widest = d3.max(this.shownItems(b), (it) => textWidth(this.wordLabel(it.end), FONT)) ?? 0;
      b.stackW = RAIL_DX + 14 + Math.max(widest, 86);
    }
    const cols = (b.items.length ? b.stackW + GAP : 0) + d3.sum(b.forms, (f) => f.w + GAP) - GAP;
    b.w = Math.max(b.boxW, cols, 0);
  }

  private place(b: Box, x: number) {
    b.x = x;
    const cols = (b.items.length ? b.stackW + GAP : 0) + d3.sum(b.forms, (f) => f.w + GAP) - GAP;
    let cx = x + (b.w - Math.max(cols, 0)) / 2;
    if (b.items.length) {
      b.stackX = cx;
      cx += b.stackW + GAP;
    }
    for (const f of b.forms) {
      this.place(f, cx);
      cx += f.w + GAP;
    }
  }

  private layout() {
    if (!this.view) return;
    this.root = this.build(this.view, 0);
    this.measure(this.root);
    this.place(this.root, -this.root.w / 2);
    let y1 = BOX_H;
    this.each((b) => {
      y1 = Math.max(y1, b.y + BOX_H);
      if (b.items.length) y1 = Math.max(y1, this.stackTop(b) + (this.shownItems(b).length + 1) * LINE);
    });
    this.bounds = { x0: -this.root.w / 2 - PAD, x1: this.root.w / 2 + PAD, y1: y1 + PAD };
  }

  private each(fn: (b: Box) => void, b = this.root) {
    if (!b) return;
    fn(b);
    for (const f of b.forms) this.each(fn, f);
  }

  private cx = (b: Box) => b.x + b.w / 2;
  private stackTop = (b: Box) => b.y + BOX_H + (ROW - BOX_H) / 2 + 16;
  private wordLabel = (v: VNode) => v.term + (v.derivatives.length ? " +" : "");

  // ---------------------------------------------------------------- drawing

  private draw() {
    const root = this.root;
    if (!root) return;
    this.layer.selectAll("*").remove();
    const links = this.layer.append("g").attr("class", "clinks");
    const nodes = this.layer.append("g").attr("class", "cnodes");
    const onPath = this.pathSet();

    const elbow = (x1: number, y1: number, x2: number, y2: number) => {
      const my = y1 + (ROW - BOX_H) / 2;
      return `M${x1},${y1}V${my}H${x2}V${y2}`;
    };
    const uncertain = (chain: VNode[]) => chain.some((n) => n.edge?.uncertain);

    this.each((b) => {
      const bx = this.cx(b);
      // edges to the forms below
      for (const f of b.forms) {
        const chain = chainTo(f.top, f.end);
        links.append("path")
          .attr("class", `clink b-${f.end.branch ?? "pie"}${uncertain(chain) ? " uncertain" : ""}` +
            (chain.some((n) => onPath.has(n)) ? " on" : ""))
          .attr("d", elbow(bx, b.y + BOX_H, this.cx(f), f.y));
      }
      // the word stack: one rail from the box, a short tick to each word
      if (b.items.length) {
        const shown = this.shownItems(b);
        const rail = b.stackX + RAIL_DX;
        const top = this.stackTop(b);
        const last = top + (shown.length - 1) * LINE + (shown.length < b.items.length ? LINE : 0);
        const branch = b.items[0].end.branch ?? "pie";
        const stackOn = b.items.some((it) => onPath.has(it.end));
        links.append("path")
          .attr("class", `clink rail b-${branch}${stackOn ? " on" : ""}`)
          .attr("d", `M${bx},${b.y + BOX_H}V${b.y + BOX_H + (ROW - BOX_H) / 2}H${rail}V${last}`);
        shown.forEach((it, i) => {
          const y = top + i * LINE;
          const on = onPath.has(it.end);
          const chain = chainTo(it.top, it.end);
          const g = nodes.append("g")
            .attr("class", `cword b-${it.end.branch ?? "pie"}${on ? " on" : ""}` +
              (this.highlighted.includes(it.end) ? " target" : "") + (uncertain(chain) ? " unc" : ""))
            .attr("transform", `translate(${rail},${y})`)
            .attr("tabindex", 0)
            .attr("role", "button")
            .attr("aria-label", `${it.end.term}, English`);
          g.append("rect").attr("class", "hit").attr("x", -6).attr("y", -LINE / 2)
            .attr("width", b.stackW).attr("height", LINE);
          g.append("circle").attr("class", "dot").attr("r", 3.4);
          g.append("text").attr("x", 11).attr("dy", "0.34em").text(this.wordLabel(it.end));
          g.on("click", (ev: MouseEvent) => {
            ev.stopPropagation();
            this.cb.onWord(it.end);
          })
            .on("keydown", (ev: KeyboardEvent) => {
              if (ev.key === "Enter" || ev.key === " ") {
                ev.preventDefault();
                this.cb.onWord(it.end);
              }
            })
            .on("pointerenter", (ev: PointerEvent) => this.showTooltip(ev, it.top, it.end))
            .on("pointermove", (ev: PointerEvent) => this.moveTooltip(ev))
            .on("pointerleave", () => this.hideTooltip());
        });
        // folded stack: "+N more" / "Show fewer"
        if (b.items.length > STACK_SHOW + 1) {
          const y = top + shown.length * LINE;
          const label = b.stackOpen ? "Show fewer" : `+${(b.items.length - shown.length).toLocaleString()} more`;
          const w = textWidth(label, SMALL) + 22;
          const g = nodes.append("g").attr("class", `cmore b-${branch}`)
            .attr("transform", `translate(${rail - 4},${y})`)
            .attr("tabindex", 0).attr("role", "button")
            .attr("aria-label", b.stackOpen ? "Show fewer words" : `Show ${b.items.length - shown.length} more words`);
          g.append("rect").attr("x", 0).attr("y", -10).attr("width", w).attr("height", 20).attr("rx", 10);
          g.append("text").attr("x", w / 2).attr("dy", "0.34em").attr("text-anchor", "middle").text(label);
          const toggle = (ev: Event) => {
            ev.stopPropagation();
            ev.preventDefault();
            if (b.stackOpen) this.stacks.delete(b.end.id);
            else this.stacks.add(b.end.id);
            this.relayout(b.end, y);
          };
          g.on("click", toggle).on("keydown", (ev: KeyboardEvent) => {
            if (ev.key === "Enter" || ev.key === " ") toggle(ev);
          });
        }
      }

      // the box itself
      const chain = chainTo(b.top, b.end);
      const canOpen = b.depth > 0 && b.end.children.length > 0;
      const g = nodes.append("g")
        .attr("class", `cnode b-${b.end.branch ?? "pie"}${b.depth === 0 ? " center" : ""}` +
          (chain.some((n) => onPath.has(n)) ? " on" : "") + (canOpen ? (b.open ? " open" : " closed") : ""))
        .attr("transform", `translate(${bx - b.boxW / 2},${b.y})`);
      if (canOpen) {
        g.attr("tabindex", 0).attr("role", "button").attr("aria-expanded", String(b.open))
          .attr("aria-label", `${langName(b.end.lang)} ${b.end.term}, ${b.end.words} English words`);
      }
      g.append("rect").attr("width", b.boxW).attr("height", BOX_H).attr("rx", 8);
      g.append("text").attr("class", "term").attr("x", 12).attr("y", 16).text(b.end.term);
      g.append("text").attr("class", "lang").attr("x", 12).attr("y", 31)
        .text(b.open ? langName(b.end.lang) :
          `${langName(b.end.lang)} · ${b.end.words.toLocaleString()} word${b.end.words === 1 ? "" : "s"}`);
      if (canOpen) {
        g.append("path").attr("class", "chev")
          .attr("d", b.open ? "M-4,-2L0,2L4,-2" : "M-2,-4L2,0L-2,4")
          .attr("transform", `translate(${b.boxW - 13},${BOX_H / 2})`);
      }
      const toggle = (ev: Event) => {
        ev.stopPropagation();
        ev.preventDefault();
        if (b.depth === 0) return this.cb.onCenter();
        if (!canOpen) return;
        if (b.open) this.opened.delete(b.end.id);
        else this.opened.add(b.end.id);
        this.relayout(b.end, b.y);
      };
      g.on("click", toggle)
        .on("keydown", (ev: KeyboardEvent) => {
          if (ev.key === "Enter" || ev.key === " ") toggle(ev);
        })
        .on("pointerenter", (ev: PointerEvent) => this.showTooltip(ev, b.top, b.end, canOpen ? b.open : null))
        .on("pointermove", (ev: PointerEvent) => this.moveTooltip(ev))
        .on("pointerleave", () => this.hideTooltip());
    });
    this.svg.classed("has-focus", onPath.size > 0).classed("cognate-mode", onPath.size > 0 && this.mode === "cognates");
  }

  /** Re-lay out after opening or folding, keeping the clicked box where it was on screen. */
  private relayout(anchor: VNode, y: number) {
    const find = () => {
      let hit: Box | null = null;
      this.each((b) => { if (b.end === anchor) hit = b; });
      return hit as Box | null;
    };
    const before = find();
    const t = d3.zoomTransform(this.svg.node() as SVGSVGElement);
    const sx = before ? t.applyX(this.cx(before)) : 0;
    this.layout();
    this.draw();
    const after = find();
    if (!after) return;
    const nt = d3.zoomIdentity.translate(sx - this.cx(after) * t.k, t.applyY(y) - y * t.k).scale(t.k);
    this.svg.call(this.zoom.transform as never, nt);
  }

  private pathSet() {
    const on = new Set<VNode>();
    for (const w of this.highlighted) for (let n: VNode | null = w; n; n = n.parent) on.add(n);
    return on;
  }

  // ---------------------------------------------------------------- view

  fit(animate = true) {
    if (!this.root) return;
    const { w, h, top } = this.viewport();
    const width = this.bounds.x1 - this.bounds.x0;
    const height = this.bounds.y1 + PAD / 2;
    // readable first: never shrink so far that names can't be read, scroll instead
    const k = Math.max(0.85, Math.min(1.1, w / width, h / height));
    const t = d3.zoomIdentity.translate(w / 2, top + PAD / 2).scale(k); // top-aligned: it grows downward
    (animate ? this.svg.transition().duration(450) : this.svg).call(this.zoom.transform as never, t);
  }

  zoomBy(f: number) {
    this.svg.transition().duration(250).call(this.zoom.scaleBy as never, f);
  }

  /** Make every word in the list visible: open the boxes above each and their stacks. */
  private reveal(words: VNode[]) {
    if (!this.view) return;
    for (const w of words) {
      for (let n = w.parent; n; n = n.parent) {
        this.opened.add(drawn(n).id);
        if (n === this.view) break;
      }
    }
    this.layout();
    // a word past the fold of its stack: open that stack
    let again = false;
    this.each((b) => {
      if (b.stackOpen) return;
      const shown = new Set(this.shownItems(b).map((it) => it.end));
      if (b.items.some((it) => words.includes(it.end) && !shown.has(it.end))) {
        this.stacks.add(b.end.id);
        again = true;
      }
    });
    if (again) this.layout();
  }

  select(v: VNode | null) {
    this.spotlight(v ? [v] : null, "selected");
  }

  spotlight(words: VNode[] | null, mode: "selected" | "cognates" = "cognates") {
    const wasPruned = !!this.prune;
    this.highlighted = words ?? [];
    this.mode = mode;
    // comparing routes: draw only those routes, so they fit side by side at a readable size
    const compare = mode === "cognates" && !!words && words.length > 1;
    this.prune = compare ? this.pathSet() : null;
    if (words?.length) this.reveal(words);
    else if (wasPruned) this.layout();
    this.draw();
    if (compare) this.fitTo(words!);
    else if (wasPruned) this.fit();
  }

  private fitTo(words: VNode[]) {
    const pts = words.map((w) => this.position(w)).filter((p): p is [number, number] => !!p);
    if (!pts.length) return;
    const x0 = Math.min(0, ...pts.map((p) => p[0])) - 30, x1 = Math.max(0, ...pts.map((p) => p[0])) + 120;
    const y0 = 0, y1 = Math.max(...pts.map((p) => p[1])) + 30;
    const { w, h, top } = this.viewport();
    const k = Math.max(0.6, Math.min(1, (w - 24) / (x1 - x0), (h - 24) / (y1 - y0)));
    const t = d3.zoomIdentity.translate(w / 2 - ((x0 + x1) / 2) * k, top + 12 - y0 * k).scale(k);
    this.svg.transition().duration(550).call(this.zoom.transform as never, t);
  }

  /** Where a word (or the box it is drawn in) sits in layout coordinates. */
  private position(v: VNode): [number, number] | null {
    let pos = null as [number, number] | null; // set inside the callback below
    this.each((b) => {
      if (chainTo(b.top, b.end).includes(v)) pos = [this.cx(b), b.y + BOX_H / 2];
      if (b.items.length) {
        const i = this.shownItems(b).findIndex((it) => it.end === v || chainTo(it.top, it.end).includes(v));
        if (i >= 0) pos = [b.stackX + RAIL_DX + 40, this.stackTop(b) + i * LINE];
      }
    });
    return pos;
  }

  /** Pan to a word (or its box), keeping the current zoom unless it is too small to read. */
  focus(v: VNode) {
    const pos = this.position(v);
    if (!pos) return;
    const [x, y] = pos;
    const { w, h, top } = this.viewport();
    const t = d3.zoomTransform(this.svg.node() as SVGSVGElement);
    const k = Math.max(t.k, 0.9);
    const nt = d3.zoomIdentity.translate(w / 2 - x * k, top + h / 2 - y * k).scale(k);
    this.svg.transition().duration(550).call(this.zoom.transform as never, nt);
  }

  focusBranch(branch: string | null) {
    this.svg.attr("data-branch", branch ?? null);
  }

  // ---------------------------------------------------------------- tooltip

  private showTooltip(ev: PointerEvent, top: VNode, end: VNode, open: boolean | null = null) {
    if (ev.pointerType === "touch") return;
    const tip = this.tooltip;
    tip.replaceChildren();
    const strong = document.createElement("strong");
    strong.textContent = end.term;
    const lang = document.createElement("span");
    lang.className = "tip-lang";
    lang.textContent = langName(end.lang);
    tip.append(strong, lang);
    if (end.edge && end.parent && end !== this.view) {
      const e = document.createElement("div");
      e.className = "tip-edge";
      e.textContent = `${EDGE_LABEL[end.edge.type] ?? end.edge.type} ${langName(end.parent.lang)} ${end.parent.term}` +
        (end.edge.uncertain ? " (uncertain)" : "");
      tip.append(e);
      const via = chainTo(top, end).slice(0, -2); // the immediate parent is already named above
      if (via.length) {
        const p = document.createElement("div");
        p.className = "tip-via";
        p.textContent = `via ${via.map((n) => `${langName(n.lang)} ${n.term}`).join(" → ")}`;
        tip.append(p);
      }
    }
    if (end.english && end.data.gloss) {
      const g = document.createElement("div");
      g.className = "tip-gloss";
      g.textContent = end.data.gloss;
      tip.append(g);
    }
    if (open !== null) {
      const hint = document.createElement("div");
      hint.className = "tip-hint";
      hint.textContent = `${end.words.toLocaleString()} English word${end.words === 1 ? "" : "s"} · click to ${open ? "fold" : "open"}`;
      tip.append(hint);
    }
    tip.hidden = false;
    this.moveTooltip(ev);
  }

  private moveTooltip(ev: PointerEvent) {
    const tip = this.tooltip;
    if (tip.hidden) return;
    const host = tip.parentElement!.getBoundingClientRect();
    const x = ev.clientX - host.left, y = ev.clientY - host.top;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = `${Math.min(host.width - w - 8, x + 14)}px`;
    tip.style.top = `${y + h + 20 > host.height ? y - h - 12 : y + 16}px`;
  }

  private hideTooltip() {
    this.tooltip.hidden = true;
  }
}
