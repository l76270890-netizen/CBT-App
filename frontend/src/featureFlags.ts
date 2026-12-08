// Central feature flags for ExamCore.
//
// SUBSCRIPTIONS is temporarily disabled: the subscription pages, plans, pricing,
// payment/upgrade buttons, Paystack checkout and expiry blocking are all hidden
// and inactive for normal users. Nothing is deleted — every subscription
// component, page, helper and backend route still exists and is preserved.
//
// To reactivate the subscription system later, flip this single value to true
// (and set SUBSCRIPTIONS_ENABLED=1 on the backend). No other change is needed.
export const SUBSCRIPTIONS_ENABLED = false;

export const FEATURE_FLAGS = {
  subscriptions: SUBSCRIPTIONS_ENABLED,
} as const;