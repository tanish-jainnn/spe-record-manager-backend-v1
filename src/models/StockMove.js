import mongoose from 'mongoose';

const schema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'StockProduct', required: true, index: true },
    date: { type: Date, required: true },
    type: { type: String, enum: ['IN', 'ADJUST'], required: true },
    pcs: { type: Number, required: true, validate: { validator: (v) => Number.isInteger(v) && v !== 0, message: 'pcs must be a non-zero whole number' } }, // signed
    cartons: { type: Number, default: 0 },
    note: { type: String, default: '', maxlength: 200 },
  },
  { timestamps: true }
);
schema.set('toJSON', { transform: (_d, r) => { r.date = new Date(r.date).toISOString().slice(0, 10); delete r.__v; return r; } });
export default mongoose.model('StockMove', schema);
