import StockProduct from '../models/StockProduct.js';
import ProductSale from '../models/ProductSale.js';
import ImportedLabel from '../models/ImportedLabel.js';
import DailyBusiness from '../models/DailyBusiness.js';
import { AppError, asyncHandler } from '../utils/AppError.js';
import { parseDate, toDateStr } from '../utils/dates.js';
import { logActivity } from '../services/activity.js';
import { resolveItems } from '../services/skuParser.js';
import { alertsFor, levelsMap, packFor, PLATFORMS } from '../services/stockService.js';
import { notifyLowStock } from '../services/summaryService.js';

const plain = (p) => ({ ...p.toObject(), id: String(p._id) });

function cleanItems(items) {
  if (!Array.isArray(items) || !items.length) throw new AppError('No labels were read. Choose the label PDFs first.');
  if (items.length > 4000) throw new AppError('Too many labels at once. Upload up to 4000 pages at a time.');
  return items.map((it) => ({
    platform: PLATFORMS.includes(it.platform) ? it.platform : null,
    ref: String(it.ref ?? '').slice(0, 120), awb: String(it.awb ?? '').slice(0, 60), qty: it.qty, file: String(it.file ?? '').slice(0, 120), page: Number(it.page) || 0,
    candidates: (Array.isArray(it.candidates) ? it.candidates : []).slice(0, 40).map((c) => String(c).slice(0, 60)),
  })).filter((it) => it.ref);
}

/** Works out what each label means, and which ones can be added (not already imported, not repeated). */
export async function buildPlan(rawItems, products) {
  const rows = resolveItems(cleanItems(rawItems), products);
  const refs = [...new Set(rows.map((r) => r.ref))];
  const existing = new Set((await ImportedLabel.find({ ref: { $in: refs } }).select('platform ref sku').lean()).map((x) => `${x.platform}|${x.ref}|${x.sku}`));
  const seen = new Set(); const counts = { unmatched: 0, already: 0, duplicate: 0, noPlatform: 0 }; const accepted = [];
  for (const r of rows) {
    if (r.status === 'unmatched') { counts.unmatched += 1; continue; }
    if (!r.platform) { r.status = 'noPlatform'; counts.noPlatform += 1; continue; }
    const key = `${r.platform}|${r.ref}|${r.sku}`;
    if (existing.has(key)) { r.status = 'already'; counts.already += 1; continue; }
    if (seen.has(key)) { r.status = 'duplicate'; counts.duplicate += 1; continue; }
    seen.add(key); r.pcsPerOrder = r.skuPcs || packFor(r.product, r.platform); accepted.push(r);
  }
  const byProduct = new Map(); const platforms = {};
  for (const r of accepted) {
    const o = byProduct.get(r.product.id) || { id: r.product.id, name: r.product.name, cells: {} };
    const c = o.cells[r.platform] || { orders: 0, pcs: 0 }; c.orders += r.qty; c.pcs += r.qty * r.pcsPerOrder; o.cells[r.platform] = c; byProduct.set(r.product.id, o);
    const pl = platforms[r.platform] || (platforms[r.platform] = { refs: new Set(), packs: 0, pcs: 0 }); pl.refs.add(r.ref); pl.packs += r.qty; pl.pcs += r.qty * r.pcsPerOrder;
  }
  return { rows, accepted, counts, summary: { products: [...byProduct.values()], platforms: Object.fromEntries(Object.entries(platforms).map(([k, v]) => [k, { labels: v.refs.size, packs: v.packs, pcs: v.pcs }])) } };
}

export const preview = asyncHandler(async (req, res) => {
  const products = (await StockProduct.find({ active: true })).map(plain);
  if (!products.length) throw new AppError('Set up your containers on the Stock page first.', 409);
  const plan = await buildPlan(req.body?.items, products);
  res.json({ summary: plan.summary, counts: plan.counts, unmatched: plan.rows.filter((r) => r.status === 'unmatched').slice(0, 40).map((r) => ({ file: r.file, page: r.page, platform: r.platform, sample: r.sample })), total: plan.rows.length });
});

/** Rebuilds the "from labels" product sales of one day/platform from the label records. */
async function rebuild(date, platform) {
  const groups = await ImportedLabel.aggregate([{ $match: { date, platform } }, { $group: { _id: { product: '$product', pcsPerOrder: '$pcsPerOrder' }, orders: { $sum: '$qty' } } }]);
  await ProductSale.deleteMany({ date, platform }); // label counts replace anything typed by hand for this platform/day
  if (groups.length) await ProductSale.insertMany(groups.map((g) => ({ date, platform, product: g._id.product, orders: g.orders, pcs: g.orders * g._id.pcsPerOrder, source: 'labels', packPcs: g._id.pcsPerOrder })));
}

export const apply = asyncHandler(async (req, res) => {
  const date = parseDate(req.body?.date); const setOrders = req.body?.setOrders !== false;
  const all = await StockProduct.find(); const products = all.filter((p) => p.active).map(plain);
  const plan = await buildPlan(req.body?.items, products);
  if (!plan.accepted.length) throw new AppError(plan.counts.already ? 'All of these labels were already added before.' : 'None of the labels could be matched to a container.', 422);
  const before = await levelsMap();
  try {
    await ImportedLabel.insertMany(plan.accepted.map((r) => ({ platform: r.platform, ref: r.ref, awb: r.awb, sku: r.sku, date, product: r.product._id, qty: r.qty, pcsPerOrder: r.pcsPerOrder, file: r.file })), { ordered: false });
  } catch (e) { if (e.code !== 11000 && !e.writeErrors) throw e; } // a label inserted at the same moment by another upload is simply skipped
  const platforms = [...new Set(plan.accepted.map((r) => r.platform))];
  const orderTotals = {};
  for (const pl of platforms) {
    await rebuild(date, pl);
    const n = (await ImportedLabel.aggregate([{ $match: { date, platform: pl } }, { $group: { _id: '$ref' } }, { $count: 'n' }]))[0]?.n || 0; orderTotals[pl] = n;
  }
  if (setOrders) await DailyBusiness.findOneAndUpdate({ date }, { $set: Object.fromEntries(platforms.map((pl) => [`${pl}Orders`, orderTotals[pl]])) }, { upsert: true, new: true, setDefaultsOnInsert: true });
  const after = await levelsMap(); const touched = new Set(plan.accepted.map((r) => r.product.id));
  const low = alertsFor(all, before, after, touched);
  const fresh = low.filter((x) => x.newly); if (fresh.length) notifyLowStock(fresh).catch((e) => console.warn('Low-stock email skipped:', e.message));
  const pcs = plan.accepted.reduce((n, r) => n + r.qty * r.pcsPerOrder, 0);
  logActivity('stock.labels', `Read ${plan.accepted.length} label line(s) for ${toDateStr(date)}: stock reduced by ${pcs} pcs`);
  res.status(201).json({ added: plan.accepted.length, soldPcs: pcs, skipped: plan.counts, orderTotals: setOrders ? orderTotals : null, low });
});

export const remove = asyncHandler(async (req, res) => {
  const date = parseDate(req.query.date); const platform = String(req.query.platform || '');
  if (!PLATFORMS.includes(platform)) throw new AppError('Choose a platform.');
  const r = await ImportedLabel.deleteMany({ date, platform });
  await ProductSale.deleteMany({ date, platform, source: 'labels' });
  logActivity('stock.labels', `Removed the label import for ${platform} on ${toDateStr(date)} (${r.deletedCount} lines)`);
  res.json({ removed: r.deletedCount });
});
