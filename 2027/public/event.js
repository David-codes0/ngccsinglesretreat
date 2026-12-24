// Countdown target: 8 a.m. WAT on the first day; update if the organiser supplies a start time.
export const startsAt = Date.parse('2027-02-12T08:00:00+01:00');
// Accept entries through the end of 15 January in Ibadan.
export const closesAt = Date.parse('2027-01-16T00:00:00+01:00');
export const fee = 2_500_000;
export const installments = Object.freeze([833_400, 833_300, 833_300]);
export const schedules = Object.freeze({
  1: Object.freeze([fee]),
  2: Object.freeze([1_250_000, 1_250_000]),
  3: installments,
});
export const scheduleFor = count => schedules[Number(count)] ?? null;
// Attendees pay Paystack's local fee on top: 1.5% + ₦100 (₦100 waived under ₦2,500), capped at ₦2,000.
// The fee is grossed up and rounded up to the naira so the church still receives the full installment.
export const processingFee = amount => {
  let total = Math.ceil(amount / 0.985);
  if (total >= 250_000) total = Math.ceil((amount + 10_000) / 0.985);
  return Math.min(Math.ceil((total - amount) / 100) * 100, 200_000);
};
export const naira = amount => new Intl.NumberFormat('en-NG', {
  style: 'currency', currency: 'NGN', maximumFractionDigits: 0,
}).format(amount / 100);
