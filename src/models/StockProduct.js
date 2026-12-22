import mongoose from 'mongoose';

const pack = { type: Number, min: 1, default: null }; // pieces per order on that platform; empty = use the normal pack size
const schema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    nameKey: { type: String, required: true, unique: true },
    shape: { type: String, enum: ['Round', 'Rectangle', 'Other'], default: 'Round' },
    sizeMl: { type: Number, min: 0, default: 0 },
    color: { type: String, trim: true, maxlength: 30, default: '' },
    pcsPerCarton: { type: Number, min: 1, default: 500 },
    packSize: { type: Number, min: 1, default: 20 }, // pieces in one order (one pack)
    platformPack: { amazon: pack, flipkart: pack, meesho: pack, snapdeal: pack, kiranaclub: pack },
    reorderCartons: { type: Number, min: 0, default: 1 }, // warn when stock is at or below this many cartons
    skus: { type: [String], default: [] }, // exact SKU codes printed on your labels (optional: codes like spe-500-b-20pc are understood automatically)
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);
schema.set('toJSON', { transform: (_d, r) => { delete r.__v; delete r.nameKey; return r; } });
export default mongoose.model('StockProduct', schema);
