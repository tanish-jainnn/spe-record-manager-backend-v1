import { logActivity } from '../services/activity.js';
import DailyBusiness, { PLATFORMS, NAMES } from '../models/DailyBusiness.js';
import { asyncHandler } from '../utils/AppError.js';
import { parseDate, parseRange, toDateStr } from '../utils/dates.js';
import { toCount } from '../utils/validate.js';
import ProductSale from '../models/ProductSale.js';
import { applyDailySales } from '../services/stockService.js';
import { notifyLowStock } from '../services/summaryService.js';

export const getDay = asyncHandler(async (req, res) => {
  const date = parseDate(req.query.date);
  const record = await DailyBusiness.findOne({ date });
  const sales = await ProductSale.find({ date }).lean();
  const productOrders = {}; const labelOrders = {};
  sales.forEach((s) => { const t = s.source === 'labels' ? labelOrders : productOrders; t[String(s.product)] = { ...(t[String(s.product)] || {}), [s.platform]: { orders: ((t[String(s.product)] || {})[s.platform]?.orders || 0) + s.orders, pcs: ((t[String(s.product)] || {})[s.platform]?.pcs || 0) + s.pcs } }; });
  const flat = Object.fromEntries(Object.entries(productOrders).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([p, x]) => [p, x.orders]))]));
  res.json({ date: toDateStr(date), record, productOrders: flat, labelOrders });
});

/** Create OR update: one record per calendar date, never a duplicate. */
export const saveDay = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const date = parseDate(b.date);
  const data = {};
  PLATFORMS.forEach((p) => { data[`${p}Orders`] = toCount(b[`${p}Orders`] ?? (p === 'kiranaclub' ? 0 : undefined), `${NAMES[p]} orders`); }); // Kirana Club is optional so older screens still save
  const split = PLATFORMS.some((p) => b[`${p}Returns`] !== undefined || b[`${p}Rto`] !== undefined);
  if (split) {
    let r = 0; let t = 0;
    PLATFORMS.forEach((p) => {
      const label = NAMES[p];
      data[`${p}Returns`] = toCount(b[`${p}Returns`] ?? 0, `${label} returns`); r += data[`${p}Returns`];
      data[`${p}Rto`] = toCount(b[`${p}Rto`] ?? 0, `${label} RTO`); t += data[`${p}Rto`];
    });
    data.returnsReceived = r; data.rtoReceived = t;
  } else {
    data.returnsReceived = toCount(b.returnsReceived, 'Returns received');
    data.rtoReceived = toCount(b.rtoReceived, 'RTO received');
  }
  const existed = await DailyBusiness.exists({ date });
  const record = await DailyBusiness.findOneAndUpdate({ date }, { $set: data }, { upsert: true, new: true, runValidators: true });
  logActivity('daily.save', `${existed ? 'Updated' : 'Added'} the daily record for ${toDateStr(date)} (${record.toJSON().totalOrders} orders)`);
  let stock = null;
  if (b.productOrders !== undefined) {
    stock = await applyDailySales(date, b.productOrders);
    logActivity('stock.sales', `Stock reduced by ${stock.soldPcs} pcs for ${toDateStr(date)}`);
    const fresh = stock.low.filter((x) => x.newly);
    if (fresh.length) notifyLowStock(fresh).catch((e) => console.warn('Low-stock email skipped:', e.message));
  }
  res.status(existed ? 200 : 201).json({ record, created: !existed, stock });
});

export const rangeDays = asyncHandler(async (req, res) => {
  const { from, to } = parseRange(req.query);
  const records = await DailyBusiness.find({ date: { $gte: from, $lte: to } }).sort({ date: -1 });
  res.json({ from: toDateStr(from), to: toDateStr(to), records });
});
