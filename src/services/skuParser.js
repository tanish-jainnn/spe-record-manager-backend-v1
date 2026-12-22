// Reads SKU codes printed on labels, e.g.  spe-500-b-20pc   1000-rect-b-15   spe-750-w-20pc
// size (ml) + optional shape word (rect / round) + colour (b / w / black / white) + optional pieces per order.
const SHAPE_WORDS = { rect: 'Rectangle', rectangle: 'Rectangle', rec: 'Rectangle', rd: 'Round', round: 'Round' };
const norm = (s) => String(s ?? '').toLowerCase().replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s*-\s*/g, '-').trim();

/** products: plain objects { id, shape, sizeMl, color, active, skus }. Returns { product, pcs, size, shape, color } or null. */
export function parseSku(raw, products) {
  const s = norm(raw);
  if (s.length < 5 || s.length > 60) return null;
  const tokens = s.split(/[-_/]+/).filter(Boolean);
  const sizeIdx = tokens.findIndex((t) => /^\d{3,4}(ml)?$/.test(t));
  let pcs = null; let pcsIdx = -1;
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const m = i === sizeIdx ? null : /^(\d{1,4})(pcs?|pieces?)?$/.exec(tokens[i]);
    if (m && Number(m[1]) >= 1) { pcs = Number(m[1]); pcsIdx = i; break; }
  }
  const alias = products.find((p) => p.active !== false && (p.skus || []).some((a) => norm(a) === s));
  if (alias) return { product: alias, pcs, size: alias.sizeMl, shape: alias.shape, color: alias.color };
  if (sizeIdx < 0) return null;
  const size = parseInt(tokens[sizeIdx], 10);
  const shape = tokens.map((t) => SHAPE_WORDS[t]).find(Boolean) || 'Round';
  const colors = [...new Set(products.map((p) => String(p.color || '').toLowerCase()).filter(Boolean))];
  let color = null;
  for (const [i, t] of tokens.entries()) {
    if (i === sizeIdx || i === pcsIdx || SHAPE_WORDS[t]) continue;
    const hit = colors.filter((c) => c === t || (t.length <= 3 && c.startsWith(t)));
    if (hit.length === 1) { color = hit[0]; break; }
  }
  if (!color) return null;
  const product = products.find((p) => p.active !== false && p.shape === shape && p.sizeMl === size && String(p.color).toLowerCase() === color);
  return product ? { product, pcs, size, shape, color } : null;
}

/** items: [{ platform, ref, awb, qty, candidates:[text tokens found on the label], file, page }] */
export function resolveItems(items, products) {
  const rows = [];
  for (const it of items) {
    const base = { platform: it.platform || null, ref: it.ref, awb: it.awb || '', qty: Math.min(999, Math.max(1, Number.parseInt(it.qty, 10) || 1)), file: it.file || '', page: it.page || 0 };
    const seen = new Set(); const hits = [];
    for (const c of it.candidates || []) {
      const r = parseSku(c, products);
      if (r && !seen.has(norm(c))) { seen.add(norm(c)); hits.push({ sku: norm(c), ...r }); }
    }
    if (!hits.length) rows.push({ ...base, status: 'unmatched', sample: (it.candidates || []).slice(0, 3) });
    else hits.forEach((h) => rows.push({ ...base, status: 'ok', sku: h.sku, product: h.product, skuPcs: h.pcs }));
  }
  return rows;
}
