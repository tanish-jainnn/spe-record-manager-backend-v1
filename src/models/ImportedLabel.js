import mongoose from 'mongoose';

// One row per label (order) read from an uploaded label PDF. Stops the same label being counted twice.
const schema = new mongoose.Schema(
  {
    platform: { type: String, enum: ['amazon', 'flipkart', 'meesho', 'snapdeal', 'kiranaclub'], required: true },
    ref: { type: String, required: true }, // AWB number, or file#page when the AWB could not be read
    awb: { type: String, default: '' },
    sku: { type: String, required: true },
    date: { type: Date, required: true },
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'StockProduct', required: true },
    qty: { type: Number, required: true, min: 1 }, // packs ordered
    pcsPerOrder: { type: Number, required: true, min: 1 },
    file: { type: String, default: '' },
  },
  { timestamps: true }
);
schema.index({ platform: 1, ref: 1, sku: 1 }, { unique: true });
schema.index({ date: 1, platform: 1 });
export default mongoose.model('ImportedLabel', schema);
