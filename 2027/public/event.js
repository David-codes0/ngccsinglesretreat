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
export const naira = amount => new Intl.NumberFormat('en-NG', {
  style: 'currency', currency: 'NGN', maximumFractionDigits: 0,
}).format(amount / 100);
