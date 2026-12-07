// Synthetic Sheet data (made up; no real accounts). Shapes match get_values output:
// a header row followed by value rows, every cell a string.
export const NW = [
  ["snapshot_id", "snapshot_date", "asset_class", "invested", "current_value", "source", "updated_at"],
  ["nw1", "2026-11-07", "MF", "100000", "110000", "indmoney", "t"],
  ["nw2", "2026-11-07", "IND_STOCK", "50000", "45000", "indmoney", "t"],
  ["nw3", "2026-12-07", "MF", "120000", "130000", "indmoney", "t"],
  ["nw4", "2026-12-07", "IND_STOCK", "50000", "48000", "indmoney", "t"],
  ["nw5", "2026-12-07", "EPF", "", "200000", "indmoney"],
];

export const LI = [
  ["snapshot_id", "snapshot_date", "account_id", "kind", "name", "outstanding", "emi", "source", "updated_at"],
  ["li1", "2026-11-07", "card_a", "credit_card", "HDFC •• 3160", "30000", "", "indmoney", "t"],
  ["li2", "2026-11-07", "loan_x", "loan", "Car loan", "100000", "5000", "indmoney", "t"],
  ["li3", "2026-12-07", "card_a", "credit_card", "HDFC •• 3160", "36205", "", "indmoney", "t"],
  ["li4", "2026-12-07", "card_b", "credit_card", "UPI RuPay •• 4256", "5392", "", "indmoney", "t"],
  ["li5", "2026-12-07", "loan_x", "loan", "Car loan", "95000", "5000", "indmoney", "t"],
];

export const ACCOUNTS = [
  ["account_id", "type", "name", "issuer", "last4", "indmoney_name", "credit_limit", "statement_day",
   "due_day", "annual_fee", "fee_waiver_spend", "reward_type", "active", "updated_at"],
  ["card_a", "card", "HDFC •• 3160", "HDFC", "3160", "HDFC •• 3160", "100000", "", "", "", "", "", "yes", "t"],
  ["card_b", "card", "UPI RuPay •• 4256", "UPI RuPay", "4256", "UPI RuPay •• 4256", "", "", "", "", "", "", "yes", "t"],
  ["card_c", "card", "ICICI •• 8003", "ICICI", "8003", "ICICI •• 8003", "200000", "", "", "", "", "", "yes", "t"],
  ["card_d", "card", "Old card •• 0001", "Old", "0001", "", "50000", "", "", "", "", "", "no", "t"],
];

export const STATEMENTS = [
  ["statement_id", "card_id", "due_month", "statement_amount", "min_due", "due_date", "paid_amount",
   "paid_date", "status", "calendar_event_id", "todoist_task_id", "payment_refs", "updated_at"],
  ["cs_a", "card_a", "2026-12", "36205", "1810", "2026-12-05", "", "", "due", "", "", "", "t"],
  ["cs_c", "card_c", "2026-12", "16215", "", "2026-12-08", "16215", "2026-12-07", "paid", "", "", "2026-12-07:16215.00", "t"],
];

export const BILLS = [
  ["bill_id", "name", "amount", "frequency", "due_day", "account_id", "calendar_event_id", "todoist_task_id", "active", "updated_at"],
  ["bill_rent", "Rent", "20000", "monthly", "31", "", "", "", "yes", "t"],
  ["bill_gym", "Gym", "1500", "monthly", "5", "", "", "", "no", "t"],
];
