import StockProduct from '../models/StockProduct.js';
import StockMove from '../models/StockMove.js';
import ProductSale from '../models/ProductSale.js';
import { AppError } from '../utils/AppError.js';
import { toCount } from '../utils/validate.js';

export const PLATFORMS = ['amazon', 'flipkart', 'meesho', 'snapdeal', 'kiranaclub'];
const COLORS = ['Black', 'White'];
/** Your containers: round 300/500/750/1000 ml and rectangle 500/1000 ml, each in black and white. 1000ml rectangle is 15 pcs per pack on Meesho. */
export const DEFAULT_PRODUCTS = [
  ...[300, 500, 750, 1000].flatMap((ml) => COLORS.map((c) => ({ shape: 'Round', sizeMl: ml, color: c }))),
  ...[500, 1000].flatMap((ml) => COLORS.map((c) => ({ shape: 'Rectangle', sizeMl: ml, color: c, ...(ml === 1000 ? { platformPack: { meesho: 15 } } : {}) }))),
];
export const productName = (p) => `${p.shape} ${p.sizeMl ? `${p.sizeMl}ml ` : ''}${p.color}`.replace(/\s+/g, ' ').trim();

/** Pieces in one order of this product on this platform. */
export const packFor = (p, platform) => { const v = p.platformPack?.[platform]; return v > 0 ? v : p.packSize; };

/** Turns a piece count into cartons / loose pieces / packs and works out the warning state. */
export function describe(p, pcs, tracked = true) {
  const per = p.pcsPerCarton; const pos = Math.max(0, pcs);
  const cartons = Math.floor(pos / per); const reorderAtPcs = Math.round((p.reorderCartons || 0) * per);
  // A container with no stock history yet is "not stocked", not "out" (otherwise every new product would raise an alarm).
  return { pcs, cartons, loosePcs: pos - cartons * per, packs: Math.floor(pos / p.packSize), reorderAtPcs, noStock: !tracked, out: tracked && pcs <= 0, low: tracked && pcs > 0 && reorderAtPcs > 0 && pcs <= reorderAtPcs };
}

/** Pieces sold on a platform for a set of orders (pure). */
export const pcsFor = (p, platform, orders) => orders * packFor(p, platform);

export async function levelsMap() {
  const [mv, sl] = await Promise.all([StockMove.aggregate([{ $group: { _id: '$product', pcs: { $sum: '$pcs' } } }]), ProductSale.aggregate([{ $group: { _id: '$product', pcs: { $sum: '$pcs' } } }])]);
  const m = new Map(); m.tracked = new Set([...mv, ...sl].map((x) => String(x._id)));
  mv.forEach((x) => m.set(String(x._id), (m.get(String(x._id)) || 0) + x.pcs));
  sl.forEach((x) => m.set(String(x._id), (m.get(String(x._id)) || 0) - x.pcs));
  return m;
}

export async function stockLevels() {
  const [products, map] = await Promise.all([StockProduct.find().sort({ shape: 1, sizeMl: 1, color: 1 }), levelsMap()]);
  return { products: products.map((p) => ({ ...p.toJSON(), id: String(p._id), ...describe(p, map.get(String(p._id)) || 0, map.tracked.has(String(p._id))) })), map };
}

/** Products that are low / out after a change; `newly` = they were fine before. */
export function alertsFor(products, before, after, touched = new Set()) {
  const low = [];
  for (const p of products.filter((x) => x.active)) {
    const id = String(p._id);
    const d = describe(p, after.get(id) || 0, after.tracked.has(id)); if (!d.low && !d.out) continue;
    const was = describe(p, before.get(id) || 0, before.tracked.has(id));
    low.push({ id, name: p.name, pcs: d.pcs, cartons: d.cartons, loosePcs: d.loosePcs, out: d.out, newly: !(was.low || was.out), touched: touched.has(id) });
  }
  return low;
}

/** Replaces the product sales of one date (so editing a day never double-counts) and reports products that are low. */
export async function applyDailySales(date, productOrders) {
  if (typeof productOrders !== 'object' || productOrders === null || Array.isArray(productOrders)) throw new AppError('Product orders must be an object.');
  const products = await StockProduct.find(); const byId = new Map(products.map((p) => [String(p._id), p]));
  const before = await levelsMap(); const docs = []; const touched = new Set();
  const locked = new Set(await ProductSale.distinct('platform', { date, source: 'labels' })); // platforms counted from label PDFs are not edited by hand
  for (const [pid, cells] of Object.entries(productOrders)) {
    const p = byId.get(pid); if (!p) throw new AppError('One of the products no longer exists. Reload the page.');
    for (const pl of PLATFORMS) {
      if (locked.has(pl)) continue;
      const n = toCount(cells?.[pl] ?? 0, `${p.name} orders on ${pl}`);
      if (n > 0) { docs.push({ date, product: p._id, platform: pl, orders: n, pcs: pcsFor(p, pl, n), source: 'manual', packPcs: packFor(p, pl) }); touched.add(pid); }
    }
  }
  await ProductSale.deleteMany({ date, source: { $ne: 'labels' } });
  if (docs.length) await ProductSale.insertMany(docs);
  const after = await levelsMap();
  const low = alertsFor(products, before, after, touched);
  return { low, soldPcs: docs.reduce((n, x) => n + x.pcs, 0), lines: docs.length };
}

export async function lowStockList() {
  const { products } = await stockLevels();
  return products.filter((p) => p.active && (p.low || p.out)).map((p) => ({ id: p.id, name: p.name, pcs: p.pcs, cartons: p.cartons, loosePcs: p.loosePcs, out: p.out }));
}
