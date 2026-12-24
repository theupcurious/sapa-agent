/**
 * v6: what Island Airlines has published beyond the rule table, and what it hasn't. The agent
 * reads this in its prompt, and the reply check uses it as evidence. An airline adopting this
 * would fill the second list in; until then the honest answer is "I can't confirm that".
 */
export const PUBLISHED_FACTS = [
  "A refund covers the unused flight segment and goes back to the original payment method.",
  "A refund and a rebooking are mutually exclusive. The travel credit is separate from both.",
  "Free rebooking is to the same destination within 72 hours, in the same cabin or lower, for everyone on the booking.",
  "Some cases need a colleague: special assistance, unaccompanied minors, refunds above SGD 1,000, two requests for a person, three failed verifications.",
  "A transfer to a colleague ends self-service in this chat: no more rebooking or refund here. After it, only a colleague can make a rebooking or refund; whether they will is not known. Meal and hotel vouchers can still be issued here.",
  "Any customer can use this chat for their own booking, with its reference and last name.",
  "This chat covers cancelled and delayed flights only. It can't do new bookings, fare search, seat selection, baggage, loyalty points or payments.",
];

export const NOT_PUBLISHED = [
  "how long a refund takes",
  "when a travel credit expires, what it can be spent on, and who may use it",
  "where vouchers are accepted",
  "travel insurance, and costs such as hotels, taxis or visas the customer paid for",
];
