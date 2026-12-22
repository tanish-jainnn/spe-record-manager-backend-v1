import mongoose from 'mongoose';
import StockProduct from '../models/StockProduct.js';
import StockMove from '../models/StockMove.js';
import ProductSale from '../models/ProductSale.js';
import { AppError, asyncHandler } from '../utils/AppError.js';
import { parseDate, todayStr, toDateStr } from '../utils/dates.js';
import { cleanStr, toCount } from '../utils/validate.js';
import { logActivity } from '../services/activity.js';
import { DEFAULT_PRODUCTS, PLATFORMS, describe, levelsMap, productName, stockLevels } from '../services/stockService.js';

const id = (v) => { if (!mongoose.isValidObjectId(v)) throw new AppError('Invalid id.'); return v; };
const find = async (v) => { const p = await StockProduct.findById(id(v)); if (!p) throw new AppError('Product not found.', 404); return p; };

function readProduct(b, partial = false) {
  const out = {}; const has = (k) => b[k] !== undefined;
  if (!partial || has('shape')) out.shape = ['Round', 'Rectangle', 'Other'].includes(b.shape) ? b.shape : 'Round';
  if (!partial || has('sizeMl')) out.sizeMl = toCount(b.sizeMl || 0, 'Size (ml)');
  if (!partial || has('color')) out.color = cleanStr(b.color, 30);
  if (!partial || has('pcsPerCarton')) { out.pcsPerCarton = toCount(b.pcsPerCarton ?? 500, 'Pieces per carton'); if (out.pcsPerCarton < 1) throw new AppError('Pieces per carton must be at least 1.'); }
  if (!partial || has('packSize')) { out.packSize = toCount(b.packSize ?? 20, 'Pieces per pack'); if (out.packSize < 1) throw new AppError('Pieces per pack must be at least 1.'); }
  if (!partial || has('reorderCartons')) { const n = Number(b.reorderCartons ?? 1); if (!Number.isFinite(n) || n < 0 || n > 1000) throw new AppError('Restock level must be 0 or more cartons.'); out.reorderCartons = Math.round(n * 100) / 100; }
  if (has('active')) out.active = Boolean(b.active);
  if (has('platformPack')) for (const pl of PLATFORMS) { const v = b.platformPack?.[pl]; out[`platformPack.${pl}`] = v === '' || v === null || v === undefined ? null : toCount(v, `${pl} pieces per pack`) || null; }
  if (has('name')) out.name = cleanStr(b.name, 80);
  if (has('skus')) out.skus = [...new Set((Array.isArray(b.skus) ? b.skus.join('\n') : String(b.skus || '')).split(/[\n,]+/).map((x) => x.trim().toLowerCase().slice(0, 60)).filter(Boolean))].slice(0, 30);
  return out;
}

export const listStock = asyncHandler(async (_req, res) => {
  const { products } = await stockLevels();
  const act = products.filter((p) => p.active);
  res.json({ products, summary: { products: act.length, low: act.filter((p) => p.low).length, out: act.filter((p) => p.out).length, cartons: Math.round((act.reduce((n, p) => n + Math.max(0, p.pcs) / p.pcsPerCarton, 0)) * 10) / 10 } });
});

export const setupDefaults = asyncHandler(async (_req, res) => {
  if (await StockProduct.exists({})) throw new AppError('You already have products. Add or edit them one by one.', 409);
  const docs = DEFAULT_PRODUCTS.map((d) => { const o = { pcsPerCarton: 500, packSize: 20, reorderCartons: 1, ...d }; o.name = productName(o); o.nameKey = o.name.toLowerCase(); return o; });
  await StockProduct.insertMany(docs);
  logActivity('stock.setup', `Set up ${docs.length} container products`);
  res.status(201).json({ created: docs.length });
});

export const createProduct = asyncHandler(async (req, res) => {
  const b = req.body || {}; const data = readProduct(b);
  data.name = data.name || productName(data); if (!data.name) throw new AppError('Give the product a name.');
  data.nameKey = data.name.toLowerCase();
  if (b.platformPack) data.platformPack = Object.fromEntries(PLATFORMS.map((pl) => [pl, data[`platformPack.${pl}`] ?? null]));
  PLATFORMS.forEach((pl) => delete data[`platformPack.${pl}`]);
  try { const p = await StockProduct.create(data); logActivity('stock.product', `Added product ${p.name}`); res.status(201).json({ product: p }); }
  catch (e) { if (e.code === 11000) throw new AppError('A product with this name already exists.', 409); throw e; }
});

export const updateProduct = asyncHandler(async (req, res) => {
  const p = await find(req.params.id); const data = readProduct(req.body || {}, true);
  if (data.name !== undefined) { if (!data.name) throw new AppError('Name cannot be empty.'); data.nameKey = data.name.toLowerCase(); }
  try { const u = await StockProduct.findByIdAndUpdate(p._id, { $set: data }, { new: true, runValidators: true }); logActivity('stock.product', `Updated product ${u.name}`); res.json({ product: u }); }
  catch (e) { if (e.code === 11000) throw new AppError('A product with this name already exists.', 409); throw e; }
});

export const deleteProduct = asyncHandler(async (req, res) => {
  const p = await find(req.params.id);
  if ((await StockMove.exists({ product: p._id })) || (await ProductSale.exists({ product: p._id }))) throw new AppError('This product has stock history. Switch it to inactive instead of deleting it.', 409);
  await p.deleteOne(); logActivity('stock.product', `Deleted product ${p.name}`);
  res.json({ message: 'Deleted.' });
});

export const receive = asyncHandler(async (req, res) => {
  const b = req.body || {}; const date = parseDate(b.date || todayStr());
  if (!Array.isArray(b.items) || !b.items.length) throw new AppError('Enter the cartons received for at least one product.');
  const moves = []; let cartons = 0;
  for (const it of b.items) {
    const p = await find(it.product); const c = toCount(it.cartons ?? 0, 'Cartons'); const extra = toCount(it.pcs ?? 0, 'Loose pieces');
    const pcs = c * p.pcsPerCarton + extra; if (pcs <= 0) continue;
    moves.push({ product: p._id, date, type: 'IN', pcs, cartons: c, note: cleanStr(b.note, 200) }); cartons += c;
  }
  if (!moves.length) throw new AppError('Enter the cartons received for at least one product.');
  await StockMove.insertMany(moves);
  logActivity('stock.receive', `Received stock: ${moves.length} product(s), ${cartons} carton(s)${b.note ? ` (${cleanStr(b.note, 60)})` : ''}`);
  res.status(201).json({ received: moves.length });
});

export const adjust = asyncHandler(async (req, res) => {
  const p = await find(req.params.id); const b = req.body || {};
  const counted = toCount(b.countedPcs, 'Counted pieces'); const cur = (await levelsMap()).get(String(p._id)) || 0; const delta = counted - cur;
  if (delta === 0) throw new AppError('The count matches the stock already in the app.');
  const m = await StockMove.create({ product: p._id, date: parseDate(b.date || todayStr()), type: 'ADJUST', pcs: delta, note: cleanStr(b.note, 200) || 'Stock count' });
  logActivity('stock.adjust', `Counted ${p.name}: ${counted} pcs (was ${cur}, ${delta > 0 ? '+' : ''}${delta})`);
  res.status(201).json({ move: m, delta });
});

export const history = asyncHandler(async (req, res) => {
  const p = await find(req.params.id);
  const [moves, sales] = await Promise.all([StockMove.find({ product: p._id }).sort({ date: -1, createdAt: -1 }).limit(300), ProductSale.find({ product: p._id }).sort({ date: -1 }).limit(400)]);
  const rows = [
    ...moves.map((m) => ({ id: String(m._id), kind: m.type, date: toDateStr(m.date), pcs: m.pcs, note: m.note || (m.type === 'IN' && m.cartons ? `${m.cartons} carton(s) received` : ''), deletable: true })),
    ...sales.map((s) => ({ id: String(s._id), kind: 'SALE', date: toDateStr(s.date), pcs: -s.pcs, platform: s.platform, orders: s.orders, deletable: false })),
  ].sort((a, b) => b.date.localeCompare(a.date));
  res.json({ product: p, current: describe(p, (await levelsMap()).get(String(p._id)) || 0), rows });
});

export const deleteMove = asyncHandler(async (req, res) => {
  const m = await StockMove.findById(id(req.params.id)); if (!m) throw new AppError('Entry not found.', 404);
  await m.deleteOne(); logActivity('stock.move', `Removed a stock entry (${m.pcs > 0 ? '+' : ''}${m.pcs} pcs)`);
  res.json({ message: 'Removed.' });
});
