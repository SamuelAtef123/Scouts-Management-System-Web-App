import mongoose from 'mongoose';

/**
 * One phone (or browser) that gets notifications for a member. The endpoint is the address the push
 * service gave that phone; signing in as someone else on the same phone moves it to them.
 */
const pushSubscriptionSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    endpoint: { type: String, required: true, unique: true, maxlength: 1000 },
    keys: {
      p256dh: { type: String, required: true, maxlength: 200 },
      auth: { type: String, required: true, maxlength: 100 },
    },
    // The notification language: the app's language on that phone.
    lang: { type: String, enum: ['en', 'ar'], default: 'en' },
  },
  { timestamps: true }
);

export const PushSubscription = mongoose.model('PushSubscription', pushSubscriptionSchema);
