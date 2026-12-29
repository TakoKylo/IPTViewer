// Virtualised list / grid with a keyboard "cursor". Only the visible rows exist
// in the DOM, so playlists with tens of thousands of entries stay fast.

export class VGrid {
  /**
   * @param {object} o
   * @param {HTMLElement} o.el      scroll container
   * @param {() => HTMLElement} o.create
   * @param {(i: number, node: HTMLElement) => void} o.render
   * @param {number|((itemWidth:number, rem:number)=>number)} o.itemHeight  rem, or px via function
   * @param {number} [o.minWidth]   rem; > 0 turns the list into a multi-column grid
   * @param {number} [o.gap]        rem
   */
  constructor(o) {
    this.o = { overscan: 3, gap: 0, minWidth: 0, ...o };
    this.el = o.el;
    this.el.classList.add('vg', 'cursor-dim');
    this.space = document.createElement('div');
    this.space.className = 'vg-space';
    this.emptyEl = document.createElement('div');
    this.emptyEl.className = 'vg-empty hidden';
    this.el.append(this.space, this.emptyEl);
    this.count = 0;
    this.cursor = 0;
    this.nodes = new Map();
    this.pool = [];
    this.raf = 0;
    this.el.addEventListener('scroll', () => this._schedule(), { passive: true });
    this.el.addEventListener('click', (e) => this._click(e, false));
    this.el.addEventListener('dblclick', (e) => this._click(e, true));
    this.el.addEventListener('contextmenu', (e) => {
      const i = this._indexOf(e);
      if (i >= 0 && this.o.onContext) {
        e.preventDefault();
        this.o.onContext(i, e);
      }
    });
    this.ro = new ResizeObserver(() => this.layout());
    this.ro.observe(this.el);
    this.layout();
  }

  destroy() {
    this.ro.disconnect();
    cancelAnimationFrame(this.raf);
  }

  setFocused(on) {
    this.el.classList.toggle('focused', on);
    this.el.classList.toggle('cursor-dim', !on);
  }

  get rows() {
    return Math.ceil(this.count / this.cols);
  }

  layout() {
    const cs = getComputedStyle(this.el);
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const width = Math.max(0, this.el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
    const gap = this.o.gap * rem;
    this.padT = parseFloat(cs.paddingTop) || 0;
    this.cols = this.o.minWidth ? Math.max(1, Math.floor((width + gap) / (this.o.minWidth * rem + gap))) : 1;
    this.itemW = this.cols > 1 ? (width - gap * (this.cols - 1)) / this.cols : width;
    this.rowH = typeof this.o.itemHeight === 'function' ? this.o.itemHeight(this.itemW, rem) : this.o.itemHeight * rem;
    this.gapPx = gap;
    this.stride = this.rowH + gap;
    this._size();
    this.render(true);
  }

  _size() {
    this.space.style.height = `${Math.max(0, this.rows * this.stride - this.gapPx)}px`;
  }

  _schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.render(false);
      this.o.onScroll?.();
    });
  }

  render(force = false) {
    if (!this.cols) return;
    const st = this.el.scrollTop;
    const vh = this.el.clientHeight || 600;
    const r0 = Math.max(0, Math.floor((st - this.padT) / this.stride) - this.o.overscan);
    const r1 = Math.min(this.rows - 1, Math.ceil((st + vh - this.padT) / this.stride) + this.o.overscan);
    const i0 = r0 * this.cols;
    const i1 = Math.min(this.count - 1, (r1 + 1) * this.cols - 1);

    for (const [i, n] of this.nodes) {
      if (i < i0 || i > i1) {
        this.nodes.delete(i);
        n.style.display = 'none';
        this.pool.push(n);
      }
    }
    for (let i = i0; i <= i1; i++) {
      let n = this.nodes.get(i);
      let fresh = false;
      if (!n) {
        n = this.pool.pop() || this._create();
        n.style.display = '';
        this.nodes.set(i, n);
        fresh = true;
      }
      if (fresh || force) {
        const r = Math.floor(i / this.cols);
        const c = i % this.cols;
        n.style.transform = `translate(${c * (this.itemW + this.gapPx)}px, ${r * this.stride}px)`;
        n.style.width = `${this.itemW}px`;
        n.style.height = `${this.rowH}px`;
        n.dataset.index = i;
        this.o.render(i, n);
      }
      n.classList.toggle('cursor', i === this.cursor);
    }
  }

  _create() {
    const n = this.o.create();
    n.classList.add('vg-item');
    this.space.append(n);
    return n;
  }

  refresh() {
    this.render(true);
  }

  /** Redraw one entry, if it is in view. */
  refreshItem(i) {
    const n = this.nodes.get(i);
    if (n) this.o.render(i, n);
  }

  setCount(n, { cursor = 0, center = false, empty = '' } = {}) {
    this.count = n;
    this._size();
    this.emptyEl.textContent = empty;
    this.emptyEl.classList.toggle('hidden', n > 0 || !empty);
    this.cursor = Math.max(0, Math.min(cursor, n - 1));
    this.el.scrollTop = 0;
    this.render(true);
    if (n) this.scrollTo(this.cursor, center);
  }

  setCursor(i, { center = false, silent = false } = {}) {
    if (!this.count) return;
    i = Math.max(0, Math.min(i, this.count - 1));
    const prev = this.cursor;
    this.cursor = i;
    this.nodes.get(prev)?.classList.remove('cursor');
    this.scrollTo(i, center);
    this.nodes.get(i)?.classList.add('cursor');
    if (!silent && prev !== i) this.o.onCursor?.(i, prev);
  }

  scrollTo(i, center = false) {
    const row = Math.floor(i / this.cols);
    const top = this.padT + row * this.stride;
    const vh = this.el.clientHeight;
    const st = this.el.scrollTop;
    let next = st;
    if (center) next = top - (vh - this.rowH) / 2;
    else if (top - this.padT < st) next = top - this.padT;
    else if (top + this.rowH + this.padT > st + vh) next = top + this.rowH + this.padT - vh;
    if (next !== st) {
      this.el.scrollTop = Math.max(0, next);
      this.render(false);
    }
  }

  /** Move the cursor. Returns false when already at that edge (so focus can leave). */
  move(dx, dy) {
    if (!this.count) return false;
    const c = this.cursor;
    const cols = this.cols;
    if (dx) {
      const col = (c % cols) + dx;
      if (col < 0 || col >= cols || c + dx >= this.count || c + dx < 0) return false;
      this.setCursor(c + dx);
      return true;
    }
    if (dy) {
      let n = c + dy * cols;
      if (n < 0) return false;
      if (n >= this.count) {
        if (Math.floor(c / cols) >= this.rows - 1) return false;
        n = this.count - 1;
      }
      this.setCursor(n);
      return true;
    }
    return false;
  }

  page(dir) {
    const rows = Math.max(1, Math.floor(this.el.clientHeight / this.stride) - 1);
    this.setCursor(this.cursor + dir * rows * this.cols);
  }

  _indexOf(e) {
    const n = e.target.closest('.vg-item');
    return n && this.space.contains(n) ? Number(n.dataset.index) : -1;
  }

  _click(e, dbl) {
    const i = this._indexOf(e);
    if (i >= 0) this.o.onClick?.(i, e, dbl);
  }
}
