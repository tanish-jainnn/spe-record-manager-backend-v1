import mongoose from 'mongoose';

// Orders entered on the Daily Entry screen, per product and platform. Stock goes down by `pcs`.
const schema = new mongoose.Schema(
  {
    date: { type: Date, required: true },
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'StockProduct', required: true },
    platform: { type: String, enum: ['amazon', 'flipkart', 'meesho', 'snapdeal', 'kiranaclub'], required: true },
    orders: { type: Number, required: true, min: 1 },
    source: { type: String, enum: ['manual', 'labels'], default: 'manual' }, // typed in the grid, or counted from label PDFs
    packPcs: { type: Number, default: 0 },
    pcs: { type: Number, required: true, min: 1 }, // fixed at the time of entry, so later pack-size changes do not rewrite history
  },
  { timestamps: true }
);
schema.index({ date: 1, product: 1, platform: 1, source: 1, packPcs: 1 }, { unique: true });
schema.index({ product: 1 });
export default mongoose.model('ProductSale', schema);
