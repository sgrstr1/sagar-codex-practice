# Statement layouts by issuer

Read this before extracting a statement (SKILL.md section 7, step 4). It records how each issuer's
PDF reads as text and which line kinds to give its lines. Layout notes only: no account data.

## General

- Extract every line exactly as printed; the balance check catches misreads (tolerance ₹1).
- Where the PDF rounds the closing balance or total (e.g. "20,579" against lines that sum to
  20,578.83), use the figure the lines add up to and say so in the report.
- A file in a statement folder may not be a statement: loan letters (EMI schedule, interest
  rate, end date), card cancellation letters, offer letters. Log them `skipped` and note the
  facts the owner will need later (loans go to the debt tracker).
- One file may cover several months. Import the window the run needs, and write the reason in the
  Statement_Files `message`. A file marked `imported` is never read again, so the months left
  out of it cannot be imported later: say so to the owner.

## Credit cards

| Issuer | Payment line | EMI lines | Other |
|---|---|---|---|
| American Express | `DIRECT DEBIT PAYMENT` → `payment` | `INSTALLMENT PRINCIPAL AMOUNT (n/N)` → `emi_principal`; `FINANCE CHARGES (n/N)` → `emi_interest`; `GST/IGST@18%` → `tax` | |
| HDFC (Regalia, RuPay, …) | `AUTOPAY THANK YOU` → `payment` | `OFFUS EMI,PRIN …` → `emi_principal`; `OFFUS EMI,INT …` → `emi_interest`; `OFFUS EMI,PROCNG FEE` → `fee` | `AGGREGATOR EMI - OFFUS CREDIT` reverses a purchase that was turned into an EMI: `transfer`, not income. `IGST-VPS…` and `1.75% on all DCC` → `tax` / `fee`. `SmartBuy_Bonus…` → `cashback`. |
| ICICI (Coral, Amazon Pay) | `BBPS Payment received` → `payment` | `Principal Amount Amortization - <n/N>` → `emi_principal`; `Interest Amount Amortization` → `emi_interest`; `SGST-CI@9%`, `CGST-CI@9%` → `tax` | Overpayment shows a CR balance: `total_due` 0, status `nothing_due`. |
| Axis | `BBPS PAYMENT RECEIVED - …` → `payment` | | A paid-twice bill leaves a credit that Axis refunds to the bank account by NEFT. |

The EMI table on a card statement (instalment n of N, monthly amount, balance) goes in the
extraction's `emis` list: the debt tracker reads it.

## Bank accounts

| Bank | Opening balance | Notes |
|---|---|---|
| HDFC Bank | printed in the summary | Narrations carry full UPI IDs (the import keeps the last 4 characters and the handle). Card autopays read `CC …XXXX<last4> AUTOPAY SI-TAD` or `SI HGAMP… ICICI C` / `AXIS BA` → `payment`. A loan EMI reads `EMI <loan no> CHQ …` with no principal/interest split → `emi_principal` until the debt tracker splits it. Salary credits → `income`. |
| ICICI Bank | **not printed** | Work it out from the first line: opening = balance after line 1 − deposit, or + withdrawal. Every line shows the running balance; check it. Minimum-balance charges `MABchgs-<Mon><YY>+GST` and `SMSChgs…` → `fee`. Interest `…:Int.Pd:…` → `income`. |

Transfers between the owner's own accounts (own name on both sides, "own account", NEFT to self)
→ `transfer`, on both statements.
